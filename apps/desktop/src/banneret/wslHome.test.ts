import { expect, it } from "vite-plus/test";

import {
  buildWslRuntimeInstallScript,
  buildWslRuntimePruneScript,
} from "../wsl/DesktopWslEnvironment.ts";

it("installs and prunes WSL runtimes under the Banneret home by default", () => {
  const sha = "a".repeat(64);
  const runtime = `sha256-${sha}`;
  expect(buildWslRuntimeInstallScript("/tmp/runtime.tar.gz", runtime, sha, null)).toContain(
    'runtime_parent="$HOME/.banneret/wsl-runtime"',
  );
  expect(buildWslRuntimePruneScript(runtime, null)).toContain(
    'runtime_parent="$HOME/.banneret/wsl-runtime"',
  );
});
