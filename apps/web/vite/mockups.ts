import type { Plugin } from "../../../scripts/banneret/webVite.mjs";

/**
 * Banneret Hub, dev only: `T3CODE_MOCKUPS=1 vp dev` serves design mockups at the path
 * `/__mockups/<screen>?state=<state>&theme=light|dark`. The real app boots against an in-memory
 * environment (apps/web/mockups/), so no server runs. It only sets two constants; the app's entry
 * reads them (src/banneret/mockupsEntry.ts). Nothing here applies to a build.
 */
export function mockupsPlugin(): Plugin | false {
  if (process.env.T3CODE_MOCKUPS !== "1") return false;
  return {
    name: "t3code:mockups",
    apply: "serve",
    config: () => ({
      define: {
        "import.meta.env.BANNERET_MOCKUPS": JSON.stringify("1"),
        // A release-style version: screens compare machine versions, and a dev build reads as old.
        "import.meta.env.APP_VERSION": JSON.stringify("0.1.1411"),
      },
    }),
  };
}
