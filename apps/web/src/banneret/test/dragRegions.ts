import { expect } from "vite-plus/test";

export const appRegion = (element: Element) =>
  getComputedStyle(element).getPropertyValue("-webkit-app-region");

export function expectNoDragControls(root: Element) {
  const selector = [
    "button",
    "input",
    "textarea",
    "select",
    "a[href]",
    "summary",
    '[contenteditable]:not([contenteditable="false"])',
    "[tabindex]",
    '[role="button"]',
    '[role="switch"]',
    '[role^="menuitem"]',
    '[role="tab"]',
    '[role="separator"]',
  ].join(", ");
  const controls = [root, ...root.querySelectorAll(selector)].filter(
    (control) =>
      control.matches(selector) &&
      control.checkVisibility({ visibilityProperty: true }) &&
      !control.closest("[inert]"),
  );
  for (const control of controls) {
    expect(appRegion(control), control.outerHTML.slice(0, 200)).toBe("no-drag");
  }
}

export function expectVisibleDragRegionsHaveNoDragControls(container: ParentNode) {
  for (const bar of container.querySelectorAll(".drag-region")) {
    if (bar.checkVisibility({ visibilityProperty: true }) && appRegion(bar) === "drag")
      expectNoDragControls(bar);
  }
}
