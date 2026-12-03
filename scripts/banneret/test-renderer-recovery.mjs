// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalConsole:off
// Run against the unpackaged desktop bundle made by vp run build:desktop:bundle.
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { _electron } from "playwright-core";

const desktop = new URL("../../apps/desktop/package.json", import.meta.url);
const requireDesktop = NodeModule.createRequire(desktop);
const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-renderer-recovery-"));
try {
  const home = NodePath.join(root, "hub");
  const userData = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(userData, { recursive: true });
  await NodeFSP.copyFile(
    new URL("../fixtures/desktop-launch/statev2.sqlite", import.meta.url),
    NodePath.join(userData, "statev2.sqlite"),
  );
  const electron = await _electron.launch({
    executablePath: requireDesktop("electron"),
    args: [NodePath.dirname(NodeURL.fileURLToPath(desktop)), "--no-sandbox"],
    timeout: 60_000,
    env: {
      ...process.env,
      HOME: root,
      XDG_CONFIG_HOME: NodePath.join(root, "config"),
      XDG_DATA_HOME: NodePath.join(root, "data"),
      BANNERET_HOME: home,
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DISABLE_AUTO_UPDATE: "true",
    },
  });
  try {
    const page = await electron.firstWindow();
    const title = "Release launch check";
    const thread = page.locator("li[data-thread-item]", { hasText: title });
    await thread.waitFor({ timeout: 60_000 });
    await thread.click();
    await page.getByText("The release opens and shows this thread.").waitFor();

    const recovery = await electron.evaluate(
      async ({ BrowserWindow }, { url, threadTitle }) => {
        const window = BrowserWindow.getAllWindows().find(
          (win) => win.webContents.getURL() === url,
        );
        if (!window) throw new Error("Desktop window disappeared");
        const contents = window.webContents;
        const previousPid = contents.getOSProcessId();
        const reason = new Promise((resolve) =>
          contents.once("render-process-gone", (_event, details) => resolve(details.reason)),
        );
        const reloaded = new Promise((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error("Renderer did not reload")), 15_000);
          contents.once("did-finish-load", () => {
            clearTimeout(deadline);
            resolve();
          });
        });
        contents.forcefullyCrashRenderer();
        const [exitReason] = await Promise.all([reason, reloaded]);

        // The window's service connection and sidebar must work again in the replacement renderer.
        const restored = await contents.executeJavaScript(
          `new Promise((resolve) => {
          const check = () => [...document.querySelectorAll("li[data-thread-item]")].some(
            (item) => item.textContent.includes(${JSON.stringify(threadTitle)}),
          );
          if (check()) return resolve(true);
          const observer = new MutationObserver(() => {
            if (check()) finish(true);
          });
          const deadline = setTimeout(() => finish(false), 20_000);
          function finish(found) {
            observer.disconnect();
            clearTimeout(deadline);
            resolve(found);
          }
          observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        })`,
        );
        return { exitReason, previousPid, pid: contents.getOSProcessId(), restored };
      },
      { url: page.url(), threadTitle: title },
    );
    NodeAssert.ok(["crashed", "killed"].includes(recovery.exitReason), recovery.exitReason);
    NodeAssert.ok(recovery.pid > 0);
    NodeAssert.notEqual(recovery.pid, recovery.previousPid);
    NodeAssert.equal(recovery.restored, true);
    console.log("The desktop window reloaded after a renderer exit and showed the seeded thread.");
  } finally {
    await electron.close();
  }
} finally {
  await NodeFSP.rm(root, { recursive: true, force: true });
}
