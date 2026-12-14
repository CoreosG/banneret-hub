// Banneret Hub regression suite: the checks a person used to click through on a Mac, run against
// the real dev stack (server, HTTP/WS, Vite, Chromium) on a fresh T3 home. It reuses the upstream
// scenario web target and its `t3` fixture, and leaves out the iOS target.
// Run from scripts/: `E2E_TELEMETRY_DISABLED=1 e2e run --config banneret/regression/e2e.config.ts`.
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { E2EConfig } from "e2e";
import * as Effect from "effect/Effect";

import upstream, { T3_HOME } from "../../e2e.config.ts";
import { HUB_HOME } from "./hub.ts";

const web = upstream.targets.find((target) => target.name === "web");
if (web === undefined || !("command" in web.app)) {
  throw new Error("The scenario config has no web target.");
}
const command = web.app.command;

export default {
  ...upstream,
  tests: "**/*.e2e.ts",
  targets: [
    {
      ...web,
      app: {
        ...web.app,
        command: {
          ...command,
          args: [
            ...(Effect.runSync(HostProcess.isWindows)
              ? ["--import", new URL("./windows-job.mjs", import.meta.url).href]
              : []),
            ...command.args.map((arg) => (arg === T3_HOME ? HUB_HOME : arg)),
          ],
          log: ".e2e/app.log",
        },
      },
    },
  ],
  // One more attempt absorbs a dev server that drops a module request under host load.
  retries: 1,
  // Failures keep their trace; passing runs stay small enough for a CI artifact.
  video: "retain-on-failure",
  trace: "retain-on-failure",
} satisfies E2EConfig;
