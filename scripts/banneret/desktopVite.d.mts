import type { ViteUserConfig } from "vite-plus";
import type { PackUserConfig } from "vite-plus/pack";

export { defaultInclude } from "vite-plus";

export function defineConfig(
  config: ViteUserConfig & { readonly pack: PackUserConfig[] },
): ViteUserConfig;
