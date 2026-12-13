// oxlint-disable effecttsgo/node-builtin-import -- a plain Node script that writes image files.
// Screenshots every mockup state into <output>, with a review page. With the mockup server running
// (`T3CODE_MOCKUPS=1 vp dev --port 5791 --strictPort` in apps/web):
//   node mockups/capture.ts <output folder> [screen id …]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { chromium, type Browser } from "playwright";

import { MOCKUP_SCREENS } from "./manifest.ts";
import { writeReviewPage } from "./reviewPage.ts";

const [output, ...only] = process.argv.slice(2);
if (!output) throw new Error("Usage: node mockups/capture.ts <output folder> [screen id …]");
const base = process.env.MOCKUPS_URL ?? "http://127.0.0.1:5791";
// The fixtures' own date, so ages in the sidebar read like today.
const NOW = new Date("2026-03-17T19:40:00.000Z");

interface Shot {
  readonly screen: string;
  readonly state: string;
  readonly theme: "light" | "dark";
  readonly width: number;
  readonly height: number;
  readonly file: string;
}

const shots: Shot[] = MOCKUP_SCREENS.filter(
  (screen) => only.length === 0 || only.includes(screen.id),
).flatMap((screen) =>
  screen.states.flatMap(([state]) =>
    (["light", "dark"] as const).flatMap((theme) => [
      {
        screen: screen.id,
        state,
        theme,
        width: 1440,
        height: 900,
        file: `${screen.id}/${state}-${theme}.webp`,
      },
      ...(screen.narrow?.includes(state)
        ? [
            {
              screen: screen.id,
              state,
              theme,
              width: 900,
              height: 700,
              file: `${screen.id}/${state}-${theme}-900.webp`,
            },
          ]
        : []),
    ]),
  ),
);

async function capture(browser: Browser, shot: Shot) {
  const context = await browser.newContext({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: 2,
    colorScheme: shot.theme,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
  });
  const errors: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.setFixedTime(NOW);
    await page.goto(`${base}/__mockups/${shot.screen}?state=${shot.state}&theme=${shot.theme}`);
    // The app has drawn its shell and every injected piece has found its place.
    await page.waitForFunction(
      () =>
        document.querySelector("[data-mockup-mounted]") !== null &&
        document.querySelector("[data-mockup-pending]") === null,
      undefined,
      { timeout: 60_000 },
    );
    // Pages and dialogs load their own chunks after the shell is up.
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(4000);
    await page.mouse.move(-1, -1);
    const cdp = await context.newCDPSession(page);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "webp", quality: 86 });
    const target = NodePath.join(output!, shot.file);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, Buffer.from(data, "base64"));
    console.log(
      `ok   ${shot.file}${errors.length ? `  (page errors: ${errors.join(" | ")})` : ""}`,
    );
    return true;
  } catch (error) {
    console.log(`FAIL ${shot.file}: ${String(error).split("\n")[0]} ${errors.join(" | ")}`);
    return false;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
let failed = 0;
const queue = [...shots];
await Promise.all(
  Array.from({ length: Number(process.env.MOCKUPS_WORKERS ?? 3) }, async () => {
    for (let shot = queue.shift(); shot; shot = queue.shift())
      if (!(await capture(browser, shot))) failed++;
  }),
);
await browser.close();
writeReviewPage(output);
console.log(`${shots.length - failed}/${shots.length} captured`);
process.exitCode = failed ? 1 : 0;
