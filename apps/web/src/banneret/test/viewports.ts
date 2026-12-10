// Banneret Hub: the viewport matrix for layout browser tests (docs/banneret/maintaining.md, "Layout
// tests"). A layout test runs once at every size below. With VITE_LAYOUT_SHOTS set it also saves one
// screenshot per size to <repo>/.vitest-viewports/<test>/<size>.png (gitignored, uploaded by CI).
import { expect, it, vi } from "vite-plus/test";
import { cdp, commands, page } from "vite-plus/test/browser";

export interface LayoutViewport {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: 1 | 2;
}

const size = (width: number, height: number, deviceScaleFactor: 1 | 2 = 1): LayoutViewport => ({
  id: `${width}x${height}${deviceScaleFactor === 1 ? "" : `@${deviceScaleFactor}x`}`,
  width,
  height,
  deviceScaleFactor,
});

/** Below the 768 px breakpoint. Only a screen that lays out differently there runs at it. */
export const NARROW_VIEWPORT = size(700, 700);

const LAYOUT_VIEWPORTS: readonly LayoutViewport[] = [
  size(900, 700),
  size(1920, 1080),
  // A 4K screen at 200% OS scaling.
  size(1920, 1080, 2),
  size(2560, 1080),
  size(3440, 1440),
  // A 4K screen at 100%.
  size(3840, 2160),
];

export interface AtViewport extends LayoutViewport {
  /** Marks the moment to capture and, with VITE_LAYOUT_SHOTS set, saves what the window shows. */
  readonly screenshot: (state?: string) => Promise<void>;
}

// Playwright sets a device scale factor per browser context, so one test changes it over the
// DevTools protocol. Vitest types the session as empty; these are the two calls used here.
const devtools = () =>
  cdp() as unknown as {
    send(method: string, params?: Record<string, unknown>): Promise<{ readonly data: string }>;
  };

/**
 * `pending`, or after `ms` an error that names what never answered. Calls out to the browser have no
 * limit of their own; this fails by name and lets `await using` clean up before the test times out.
 * It cannot end a frozen page, where no timer runs.
 */
export async function within<T>(pending: PromiseLike<T>, what: string, ms = 8_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([pending, late]);
  } finally {
    clearTimeout(timer);
  }
}

const resize = (width: number, height: number) =>
  within(page.viewport(width, height), `resizing the window to ${width}x${height}`);

/** Resizes the test window, and restores the previous size and scale on dispose. */
async function showViewport(viewport: LayoutViewport): Promise<AsyncDisposable> {
  const before = { width: window.innerWidth, height: window.innerHeight };
  const restore = async () => {
    await within(
      devtools().send("Emulation.clearDeviceMetricsOverride"),
      "clearing the device scale",
    );
    await resize(before.width, before.height);
  };
  try {
    await resize(viewport.width, viewport.height);
    await within(
      devtools().send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.deviceScaleFactor,
        mobile: false,
      }),
      "setting the device scale",
    );
    // A matrix that silently kept the old size would pass everything, so check what the page sees.
    await vi.waitFor(() =>
      expect([window.innerWidth, window.innerHeight, window.devicePixelRatio]).toEqual([
        viewport.width,
        viewport.height,
        viewport.deviceScaleFactor,
      ]),
    );
  } catch (error) {
    await restore();
    throw error;
  }
  return { [Symbol.asyncDispose]: restore };
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// DevTools captures device pixels; Playwright's own screenshot ignores the scale set above.
async function capture(path: string, viewport: LayoutViewport) {
  // An entrance caught half way through shows a faded page. Spinners never finish and are skipped.
  await within(
    Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity),
        )
        .map((animation) => animation.finished),
    ),
    `the animations before ${path}`,
  );
  const { data } = await within(
    devtools().send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }),
    `capturing ${path}`,
  );
  // A smaller image would make the 4K and 200% captures look like the 1080p one. A PNG's first 24
  // bytes (32 base64 characters) carry its pixel size.
  const header = new DataView(
    Uint8Array.from(atob(data.slice(0, 32)), (byte) => byte.charCodeAt(0)).buffer,
  );
  expect([header.getUint32(16), header.getUint32(20)], `${path} is saved at full size`).toEqual([
    viewport.width * viewport.deviceScaleFactor,
    viewport.height * viewport.deviceScaleFactor,
  ]);
  // Relative to apps/web. Vite refuses writes outside the repository.
  await within(
    commands.writeFile(`../../.vitest-viewports/${path}`, data, "base64"),
    `saving ${path}`,
  );
}

/**
 * Runs `body` once at every layout viewport, as its own test. The window is resized before the body
 * runs, so the body mounts at that size. The body must call `at.screenshot()` while its UI is up.
 */
export function forEachViewport(
  name: string,
  body: (at: AtViewport) => Promise<void>,
  viewports: readonly LayoutViewport[] = LAYOUT_VIEWPORTS,
) {
  it.each(viewports)(`[layout] ${name} at $id`, async (viewport) => {
    await using _viewport = await showViewport(viewport);
    const captured: string[] = [];
    await body({
      ...viewport,
      screenshot: async (state) => {
        const path = `${slug(name)}/${state ? slug(state) + "/" : ""}${viewport.id}.png`;
        // A DevTools capture takes focus from test files running in other pages, so captures
        // happen only in a pass that runs one file at a time.
        if (import.meta.env.VITE_LAYOUT_SHOTS) await capture(path, viewport);
        captured.push(path);
      },
    });
    expect(captured, "a layout test captures every size").not.toEqual([]);
  });
}

// Layout assertions. Boxes are compared in CSS pixels; half a pixel of rounding is allowed.
const SLACK = 0.5;

const describeBox = (box: DOMRect) =>
  `[${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}]`;

function boxOf(element: Element, label: string) {
  const box = element.getBoundingClientRect();
  expect(box.width > 0 && box.height > 0, `${label} is laid out`).toBe(true);
  return box;
}

/** The element is laid out within `frame`, whether or not anything would cut it off there. */
export function expectInside(element: Element, frame: DOMRectReadOnly, label: string) {
  const box = boxOf(element, label);
  expect(
    box.left >= frame.left - SLACK &&
      box.top >= frame.top - SLACK &&
      box.right <= frame.right + SLACK &&
      box.bottom <= frame.bottom + SLACK,
    `${label} ${describeBox(box)} is inside ${describeBox(frame as DOMRect)}`,
  ).toBe(true);
}

export const windowRect = () => new DOMRect(0, 0, window.innerWidth, window.innerHeight);

export function expectNoPageScroll() {
  const root = document.scrollingElement!;
  expect(root.scrollWidth, "the page does not scroll sideways").toBeLessThanOrEqual(
    window.innerWidth,
  );
  expect(root.scrollHeight, "the page does not scroll").toBeLessThanOrEqual(window.innerHeight);
}

/** `elements` keyed by `label` and position, for the overlap check. */
export const numbered = (label: string, elements: Iterable<Element>) =>
  Object.fromEntries([...elements].map((element, index) => [`${label} ${index}`, element]));

/** No two of the named elements cover each other. */
export function expectNoOverlap(parts: Readonly<Record<string, Element>>) {
  const boxes = Object.entries(parts).map(
    ([label, element]) => [label, boxOf(element, label)] as const,
  );
  for (const [index, [label, box]] of boxes.entries()) {
    for (const [otherLabel, other] of boxes.slice(index + 1)) {
      const covered =
        Math.min(box.right, other.right) - Math.max(box.left, other.left) > SLACK &&
        Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > SLACK;
      expect(
        covered,
        `${label} ${describeBox(box)} overlaps ${otherLabel} ${describeBox(other)}`,
      ).toBe(false);
    }
  }
}

/**
 * The element shows in full: inside the window and inside every ancestor that cuts off or scrolls its
 * content. `axis: "x"` is for content that scrolls down the page but must never be cut sideways.
 */
export function expectUnclipped(element: Element, label: string, axis: "x" | "both" = "both") {
  const box = boxOf(element, label);
  const inside = (frame: DOMRect | Pick<DOMRect, "left" | "right" | "top" | "bottom">) => ({
    x: box.left >= frame.left - SLACK && box.right <= frame.right + SLACK,
    y: axis === "x" || (box.top >= frame.top - SLACK && box.bottom <= frame.bottom + SLACK),
  });
  const view = inside({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  expect(view.x && view.y, `${label} ${describeBox(box)} is inside the window`).toBe(true);
  // A fixed element is cut off only by the window.
  for (
    let node: Element | null = element;
    node && getComputedStyle(node).position !== "fixed";
    node = node.parentElement
  ) {
    const parent: Element | null = node.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) break;
    const style = getComputedStyle(parent);
    const cutsX = style.overflowX !== "visible";
    const cutsY = style.overflowY !== "visible";
    if (!cutsX && !cutsY) continue;
    const frame = parent.getBoundingClientRect();
    const within = inside(frame);
    expect(
      (!cutsX || within.x) && (!cutsY || within.y),
      `${label} ${describeBox(box)} is clipped by ${parent.tagName.toLowerCase()}.${parent.classList[0] ?? ""} ${describeBox(frame)}`,
    ).toBe(true);
  }
}

/** The control shows in full and a pointer at its centre lands on it, not on something above it. */
export function expectClickable(control: Element, label: string) {
  expectUnclipped(control, label);
  const style = getComputedStyle(control);
  expect(style.visibility, `${label} is visible`).toBe("visible");
  expect(style.pointerEvents, `${label} takes the pointer`).not.toBe("none");
  const box = control.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  expect(
    hit !== null && control.contains(hit),
    `${label} ${describeBox(box)} is covered by ${hit?.outerHTML.slice(0, 120)}`,
  ).toBe(true);
}

function lineBlockOf(element: Element) {
  let node = element;
  while (node.parentElement && ["inline", "contents"].includes(getComputedStyle(node).display)) {
    node = node.parentElement;
  }
  return node;
}

/**
 * No line of prose under `container` is wider than `maxCh` characters (the width of "0" in its own
 * font). Code and tables scroll or wrap by their own rules and are left out.
 */
export function expectReadableLines(container: Element, label: string, maxCh = 90) {
  const lines = new Map<Element, { left: number; right: number; middle: number; text: string }[]>();
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !node.textContent?.trim()) continue;
    if (parent.closest("pre, code, table, svg, .sr-only") || !parent.checkVisibility()) continue;
    const block = lineBlockOf(parent);
    const rows = lines.get(block) ?? [];
    lines.set(block, rows);
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width < 1) continue;
      const middle = rect.top + rect.height / 2;
      const row = rows.find((other) => Math.abs(other.middle - middle) < rect.height / 2);
      if (row) {
        row.left = Math.min(row.left, rect.left);
        row.right = Math.max(row.right, rect.right);
        row.text += node.textContent;
      } else {
        rows.push({ left: rect.left, right: rect.right, middle, text: node.textContent });
      }
    }
  }
  const context = document.createElement("canvas").getContext("2d")!;
  let measured = 0;
  for (const [block, rows] of lines) {
    const style = getComputedStyle(block);
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const ch = context.measureText("0").width;
    const frame = block.getBoundingClientRect();
    for (const row of rows) {
      // A truncated line ends where its block does.
      const width = Math.min(row.right, frame.right) - Math.max(row.left, frame.left);
      expect(
        width / ch,
        `${label}: "${row.text.trim().slice(0, 60)}" is ${Math.round(width / ch)}ch wide`,
      ).toBeLessThanOrEqual(maxCh);
      measured += 1;
    }
  }
  expect(measured, `${label} has text to measure`).toBeGreaterThan(0);
}

/**
 * `content` sits in the middle of `frame`: the empty space left and right of it differs by no more
 * than `tolerance` pixels, so a wide window never leaves one large empty side.
 */
export function expectCentred(content: Element, frame: Element, label: string, tolerance = 16) {
  const inner = boxOf(content, `${label} content`);
  const outer = boxOf(frame, `${label} frame`);
  const left = inner.left - outer.left;
  const right = outer.right - inner.right;
  expect(
    Math.abs(left - right),
    `${label} is centred (${Math.round(left)}px left, ${Math.round(right)}px right)`,
  ).toBeLessThanOrEqual(tolerance);
}
