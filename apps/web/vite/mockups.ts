// @effect-diagnostics nodeBuiltinImport:off -- a Vite plugin, which runs outside the Effect runtime.
import * as NodePath from "node:path";

import type { Plugin } from "../../../scripts/banneret/webVite.mjs";

const DRIVER_IMPORTER = "/client-runtime/src/connection/layer.ts";

/**
 * Banneret Hub, dev only: `T3CODE_MOCKUPS=1 vp dev` serves design mockups at the path
 * `/__mockups/<screen>?state=<state>&theme=light|dark`. The real app boots against an in-memory
 * environment (apps/web/mockups/), so no server runs. Nothing here applies to a build.
 */
export function mockupsPlugin(): Plugin | false {
  if (process.env.T3CODE_MOCKUPS !== "1") return false;
  const driver = NodePath.resolve(import.meta.dirname, "../mockups/driver.ts");
  return {
    name: "t3code:mockups",
    apply: "serve",
    enforce: "pre",
    // A release-style version: screens compare machine versions, and a dev build reads as outdated.
    config: () => ({ define: { "import.meta.env.APP_VERSION": JSON.stringify("0.1.1411") } }),
    // The app connects through the fake driver, as the browser tests' `vi.mock` does.
    resolveId(source, importer) {
      if (source === "./driver.ts" && importer?.replaceAll("\\", "/").endsWith(DRIVER_IMPORTER))
        return driver;
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, context) {
        if (!context.originalUrl?.startsWith("/__mockups/")) return html;
        return html.replace('src="/src/bootstrap.ts"', 'src="/mockups/boot.ts"');
      },
    },
  };
}
