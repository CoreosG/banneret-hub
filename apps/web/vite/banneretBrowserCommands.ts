import { defineBrowserCommand } from "vite-plus/test/browser-playwright";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    clickAt: (x: number, y: number) => Promise<void>;
  }
}

export const banneretBrowserCommands = {
  companyChat: defineBrowserCommand(async (_, ...args: [string, unknown?]) =>
    (await import("../../../scripts/banneret/chat-browser.mjs")).command(...args),
  ),
  personas: defineBrowserCommand(async (_, ...args: [string, unknown?]) =>
    (await import("../../../scripts/banneret/personas-browser.mjs")).command(...args),
  ),
  clickAt: defineBrowserCommand(async ({ iframe, page }, x: number, y: number) => {
    const frame = await iframe.owner().boundingBox();
    if (!frame) throw new Error("The browser test frame is not visible.");
    await page.mouse.click(frame.x + x, frame.y + y);
  }),
};
