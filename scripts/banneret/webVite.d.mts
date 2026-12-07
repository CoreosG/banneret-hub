import type { ViteUserConfigFnObject } from "vite-plus";

export type { Connect, Plugin } from "vite-plus";

export function defineConfig(makeConfig: ViteUserConfigFnObject): ViteUserConfigFnObject;
