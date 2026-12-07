import { defineConfig as viteConfig } from "vite-plus";

import { banneretDesktopPack } from "./brand.mjs";
import { withFixtures } from "./viteFixtures.mjs";

export { defaultInclude } from "vite-plus";

export function defineConfig(config) {
  return viteConfig({
    ...config,
    pack: banneretDesktopPack(config.pack),
    test: {
      ...config.test,
      projects: config.test?.projects?.map((project) =>
        typeof project === "object" && "test" in project && project.test?.name === "unit"
          ? { ...project, test: withFixtures(project.test) }
          : project,
      ),
    },
  });
}
