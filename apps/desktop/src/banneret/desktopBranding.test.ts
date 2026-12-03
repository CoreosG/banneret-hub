import { expect, it } from "vite-plus/test";

import { resolveDesktopAppBranding } from "../app/DesktopEnvironment.ts";

it.each([
  { isDevelopment: false, appVersion: "1.2.3", stage: "Beta" },
  { isDevelopment: false, appVersion: "0.0.43-nightly.20260929.2428", stage: "Nightly" },
  { isDevelopment: true, appVersion: "1.2.3", stage: "Dev" },
])("uses the Banneret Hub product name for $stage", ({ stage, ...input }) => {
  const branding = resolveDesktopAppBranding(input);
  const runtimeName = `${branding.baseName} ${branding.stageLabel}`;
  expect(runtimeName).toBe(`Banneret Hub ${stage}`);
  expect(runtimeName.replaceAll(" ", "")).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
  expect(branding.displayName).toBe(`Banneret Hub (${stage})`);
});
