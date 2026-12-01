// Banneret Hub: the packaged desktop app's identity. build-desktop-artifact.ts keeps upstream's
// values and passes the staged package.json through here before writing it. The app id and product
// name stay edits there, because signing and the Windows artifact check read them.
import { BRAND_NAME, OFFICIAL_NAME } from "./brand.mjs";

const desktopProtocol = () => ({ name: BRAND_NAME, schemes: ["banneret", "banneret-dev"] });

/** Throws when upstream's text changes, so a sync cannot ship an unbranded value unnoticed. */
function replace(value: unknown, upstream: string, ours: string): string {
  if (typeof value !== "string" || !value.includes(upstream)) {
    throw new Error(
      `Banneret brand: expected "${upstream}" in ${JSON.stringify(value)}; ` +
        "update scripts/banneret/desktopIdentity.ts.",
    );
  }
  return value.replace(upstream, ours);
}

const brandUsageDescriptions = (info: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(info).map(([key, value]) => [
      key,
      key.endsWith("UsageDescription") && typeof value === "string"
        ? value.replaceAll(OFFICIAL_NAME, BRAND_NAME)
        : value,
    ]),
  );

interface BuildConfig {
  artifactName: string;
  publish: Array<Record<string, unknown>> | null;
  mac?: { extendInfo: Record<string, unknown>; protocols: unknown[] };
  linux?: {
    executableName: string;
    maintainer: string;
    protocols: unknown[];
    desktop: { entry: { StartupWMClass: string } };
  };
  appImage?: { artifactName: string };
  deb?: { fpm: string[] };
}

export function brandStagePackage(stagePackage: object): void {
  const pkg = stagePackage as {
    name: string;
    description: string;
    homepage: string;
    author: string;
    build: object;
  };
  pkg.name = replace(pkg.name, "t3code", "banneret-hub");
  pkg.description =
    "Banneret Hub is an unofficial fork of the T3 Code source code (not affiliated with T3 Tools, Inc.): a desktop app for coding agents.";
  pkg.homepage = replace(
    pkg.homepage,
    "https://t3.codes",
    "https://github.com/CoreosG/banneret-hub",
  );
  pkg.author = replace(pkg.author, "T3 Tools", "CoreosG");

  const build = pkg.build as BuildConfig;
  build.artifactName = replace(build.artifactName, "T3-Code-", "Banneret-Hub-");
  // Our releases, whichever repository the build runs in. The mock update server stays as it is.
  build.publish =
    build.publish?.map((entry) =>
      entry.provider === "github" ? { ...entry, owner: "CoreosG", repo: "banneret-hub" } : entry,
    ) ?? null;
  if (build.mac) {
    build.mac.extendInfo = brandUsageDescriptions(build.mac.extendInfo);
    build.mac.protocols = [desktopProtocol(), ...build.mac.protocols.slice(1)];
  }
  if (build.linux) {
    const { entry } = build.linux.desktop;
    build.linux.executableName = replace(build.linux.executableName, "t3code", "banneret-hub");
    build.linux.maintainer = replace(
      build.linux.maintainer,
      "T3 Tools <hello@t3.codes>",
      "Banneret Hub <noreply@github.com>",
    );
    build.linux.protocols = [desktopProtocol()];
    entry.StartupWMClass = replace(
      entry.StartupWMClass,
      "com.t3tools.T3Code",
      "com.coreosg.BanneretHub",
    );
  }
  if (build.appImage) {
    build.appImage.artifactName = replace(build.appImage.artifactName, "T3-Code-", "Banneret-Hub-");
  }
  if (build.deb) {
    // Only the file names: the checkout path in front of the source may contain anything.
    const [metainfo = "", copyright = ""] = build.deb.fpm;
    const metainfoPair = (id: string) =>
      `apps/desktop/resources/linux/${id}.metainfo.xml=/usr/share/metainfo/${id}.metainfo.xml`;
    build.deb.fpm = [
      replace(
        metainfo,
        metainfoPair("com.t3tools.t3code"),
        metainfoPair("com.coreosg.banneret-hub"),
      ),
      replace(copyright, "/usr/share/doc/t3code/", "/usr/share/doc/banneret-hub/"),
      ...build.deb.fpm.slice(2),
    ];
  }
}
