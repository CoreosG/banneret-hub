import { defineConfig as viteConfig } from "vite-plus";

import { banneretBrandPlugin } from "./brand.mjs";
import { withFixtures } from "./viteFixtures.mjs";
import { banneretBrowserCommands } from "../../apps/web/vite/banneretBrowserCommands.ts";

export function defineConfig(makeConfig) {
  return viteConfig((env) => {
    const config = makeConfig(env);
    return {
      ...config,
      plugins: [banneretBrandPlugin({ vite: true }), ...(config.plugins ?? [])],
      // Vite builds each worker in a separate plugin pipeline, including its lazy preview chunks.
      worker: {
        ...config.worker,
        plugins: () => [banneretBrandPlugin({ vite: true }), ...(config.worker?.plugins?.() ?? [])],
      },
      test: {
        ...config.test,
        projects: config.test?.projects?.map((project) => {
          if (typeof project !== "object" || !("test" in project) || !project.test) return project;
          if (project.test.name === "unit") {
            return { ...project, test: withFixtures(project.test) };
          }
          const { browser } = project.test;
          if (project.test.name !== "browser" || !browser) return project;
          return {
            ...project,
            test: {
              ...project.test,
              browser: {
                ...browser,
                commands: { ...banneretBrowserCommands, ...browser.commands },
              },
            },
          };
        }),
      },
    };
  });
}
