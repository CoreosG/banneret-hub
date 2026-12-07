// Banneret Hub: what the fork adds to the server's pack config.
import type { PackUserConfig } from "vite-plus/pack";
import {
  defineConfig as defineViteConfig,
  mergeConfig as mergeViteConfig,
  type ViteUserConfig,
} from "vite-plus";

import { banneretBrandPlugin } from "./brand.mjs";
import { withFixtures } from "./viteFixtures.mjs";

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

type ServerConfig = ViteUserConfig & { readonly pack: ServerPack };

export function defineConfig(config: ServerConfig): ServerConfig {
  return { ...defineViteConfig(config), pack: config.pack };
}

export function mergeConfig(base: ViteUserConfig, config: ServerConfig, packExecutable: boolean) {
  return mergeViteConfig(base, {
    ...config,
    pack: banneretServerPack(packExecutable, config.pack),
    test: withFixtures(config.test ?? {}),
  });
}
