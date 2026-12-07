import type { ViteUserConfig } from "vite-plus";

type TestConfig = NonNullable<ViteUserConfig["test"]>;

export function withFixtures<T extends { setupFiles?: TestConfig["setupFiles"] }>(
  test: T,
): T & { setupFiles: string[] };
