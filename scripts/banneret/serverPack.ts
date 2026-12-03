// Banneret Hub: what the fork adds to the server's pack config.
import type { Plugin } from "vite-plus";
import type { PackUserConfig } from "vite-plus/pack";

import { banneretBrandPlugin } from "./brand.mjs";

type ServerPack = PackUserConfig & {
  readonly deps: {
    readonly alwaysBundle: (id: string) => boolean;
    readonly neverBundle: (id: string) => boolean;
  };
};

function banneretServerPack(packExecutable: boolean, pack: ServerPack): PackUserConfig {
  // SEA can't import zod from disk, so inline it there. Cursor's SDK still loads its own from disk.
  const inlined = (id: string) => packExecutable && /^zod(\/|$)/.test(id);
  const { alwaysBundle, neverBundle } = pack.deps;
  return {
    ...pack,
    plugins: [banneretBrandPlugin({ cli: true }), pack.plugins],
    deps: {
      ...pack.deps,
      alwaysBundle: (id: string) => inlined(id) || alwaysBundle(id),
      neverBundle: (id: string) => !inlined(id) && neverBundle(id),
    },
  };
}

// The shipped SSH scripts use the Banneret home. Run upstream's assertions with matching fixtures.
function sshDeviceTestHome(): Plugin {
  return {
    name: "banneret:ssh-device-test-home",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0]?.replaceAll("\\", "/");
      if (!file?.endsWith("/apps/server/src/device/sshDeviceScript.test.ts")) return null;
      return { code: code.replaceAll('".t3/device/', '".banneret/device/'), map: null };
    },
  };
}

export function banneretServerConfig(packExecutable: boolean, pack: ServerPack) {
  return { pack: banneretServerPack(packExecutable, pack), plugins: [sshDeviceTestHome()] };
}
