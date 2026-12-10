// Source-specific substitutions run before bundling, alongside the fork's identity rewrites.
// An upstream change to any anchor fails the build and names the affected file.
const repo = "https://github.com/CoreosG/banneret-hub";
const localApp =
  '((typeof location !== "undefined" && /^https?:$/.test(location.protocol)) ? location.origin : "http://127.0.0.1:3793")';
const rules = {
  "packages/shared/src/connectAuth.ts": [['"https://app.t3.codes"', localApp]],
  "packages/shared/src/providerAuthReturnUrl.ts": [
    [' || url.origin === "https://app.t3.codes"', ""],
  ],
  "apps/server/src/cloud/publicConfig.ts": [
    ['"https://nightly.app.t3.codes"', "DEFAULT_HOSTED_APP_URL"],
  ],
  "apps/web/src/hostedPairing.ts": [
    [
      "originFromUrl(configuredHostedAppUrl())",
      'originFromUrl(import.meta.env.VITE_HOSTED_APP_URL || "")',
    ],
    [
      'new URL("/pair", configuredHostedAppUrl())',
      'new URL("/pair", import.meta.env.VITE_HOSTED_APP_URL || input.host)',
    ],
  ],
  "apps/web/src/components/onboarding/WelcomePage.tsx": [
    [
      "<TelemetryNotice environmentId={environmentId} />",
      '<p className="text-2xs">Banneret Hub does not send product analytics.</p>',
    ],
  ],
  "apps/web/src/components/settings/SettingsPanels.tsx": [
    [
      "gt`How we handle your data, including the pseudonymous product usage data T3 Code collects.`",
      '"How Banneret Hub handles your data."',
    ],
    ["gt`How we handle your data. ${{ telemetryOff }}`", '"How Banneret Hub handles your data."'],
  ],
  "apps/web/src/components/settings/MobileAppSettingsRow.tsx": [
    [
      "gt`Connect to your server from your phone or tablet.`",
      '"Pair directly with your server. T3 Connect shares account and tunnel details with its relay. Mobile push shares device tokens. Both require an opt-in build."',
    ],
  ],
  "apps/web/src/branding.ts": [
    ["https://t3.codes/mobile", repo + "/blob/main/docs/banneret/mobile.md"],
  ],
  "apps/web/src/lib/bootError.ts": [["https://t3.codes/download", repo + "/releases/latest"]],
  "apps/server/src/project/ManagedProjectFolders.ts": [["https://t3.codes", repo]],
  "packages/contracts/src/t3ProjectFile.ts": [["See https://t3.codes", "See " + repo]],
  "apps/server/src/telemetry/AnalyticsService.ts": [
    ["Option.getOrElse(telemetryConfig.enabled, () => enabledByDefault)", "false"],
  ],
  // The legacy npm service constructor is exported for upstream source tests. Delay its
  // Effect.fn registration so the bundler can remove its unused npm command and HTTP fallback.
  "apps/server/src/cloud/npmRelease.ts": [
    ['export const make = Effect.fn("NpmRelease.make")(', "export const make = () => Effect.gen("],
  ],
  // An installed app takes a mirror from managed policy alone; BANNERET_RELEASE_BASE_URL is the
  // installers' setting, so the app reads a variable nothing sets.
  "packages/shared/src/cliRelease.ts": [
    [
      'CLI_RELEASE_BASE_URL_ENV = "T3CODE_RELEASE_BASE_URL"',
      'CLI_RELEASE_BASE_URL_ENV = "BANNERET_APP_RELEASE_BASE_URL_UNUSED"',
    ],
  ],
  "packages/ssh/src/tunnel.ts": [
    ["$HOME/.t3", "$HOME/.banneret"],
    ["readlink .t3)", "readlink .banneret)"],
    ["command -v t3 ", "command -v banneret "],
    ['"t3 v$T3_ARCHIVE_VERSION"', '"banneret v$T3_ARCHIVE_VERSION"'],
    [
      "install t3 %s on it with https://t3.codes/install.sh",
      "install banneret %s on it with " + repo + "/releases/latest/download/install.sh",
    ],
  ],
  "apps/web/src/components/desktopUpdate.logic.ts": [
    ["import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY", '"CoreosG/banneret-hub"'],
  ],
  "apps/desktop/src/window/DesktopFrontendPages.ts": [
    ["https://t3.codes/docs/custom-frontends", repo + "/blob/main/docs/user/custom-frontends.md"],
    ["https://t3.codes/terms-of-service#liability", repo + "/blob/main/LICENSE"],
  ],
};

export function brandEgress(code, file) {
  const path = file.replaceAll("\\", "/");
  for (const [suffix, edits] of Object.entries(rules)) {
    if (!path.endsWith("/" + suffix)) continue;
    for (const [from, to] of edits) {
      if (!code.includes(from))
        throw new Error("Update Banneret egress rewrite for " + suffix + ": " + from);
      code = code.replaceAll(from, to);
    }
    break;
  }
  return code.replaceAll("pingdotgg/t3code", "CoreosG/banneret-hub");
}
