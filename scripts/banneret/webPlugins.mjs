import { banneretBrandPlugin, hashCatalogSource } from "./brand.mjs";

const terminalLabels = {
  en: "One terminal",
  de: "Ein Terminal",
  es: "Un terminal",
  fr: "Un terminal",
  ja: "ターミナル1つ",
  ko: "터미널 하나",
  "pt-BR": "Um terminal",
  ru: "Один терминал",
  sv: "En terminal",
  zh: "一个终端",
};

const terminalDrawer = "/apps/web/src/components/ThreadTerminalDrawer.tsx";
const webCatalog = /\/apps\/web\/src\/i18n\/translations\/([\w-]+)\.json$/;

function terminalSidebarCopy() {
  const upstreamLabel = 'gt("Single", { $context: "terminal group with one terminal" })';
  const label = `gt(${JSON.stringify(terminalLabels.en)})`;
  const key = hashCatalogSource(terminalLabels.en, "ICU");
  return {
    name: "banneret:terminal-sidebar-copy",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      if (file.endsWith(terminalDrawer)) {
        if (!code.includes(upstreamLabel)) {
          throw new Error(`Update terminal sidebar copy for ${file}: ${upstreamLabel}`);
        }
        return { code: code.replace(upstreamLabel, label), map: null };
      }
      const locale = webCatalog.exec(file)?.[1];
      if (!locale || !Object.hasOwn(terminalLabels, locale)) return null;
      return {
        code: JSON.stringify({ ...JSON.parse(code), [key]: terminalLabels[locale] }),
        map: null,
      };
    },
  };
}

const repository = "https://github.com/CoreosG/banneret-hub";
const latestRelease = repository + "/releases/latest";
const webIdentityRules = {
  "/apps/web/src/branding.ts": [
    ['?.baseName ?? "T3 Code"', '?.baseName ?? "Banneret Hub"'],
    ["https://t3.codes/download", latestRelease],
  ],
  "/apps/web/src/components/InstallT3Commands.tsx": [
    ["https://t3.codes/install.sh", latestRelease + "/download/install.sh"],
    ["https://t3.codes/install.ps1", latestRelease + "/download/install.ps1"],
  ],
  "/apps/web/src/legalLinks.ts": [
    ["https://t3.codes/privacy-policy", repository + "/blob/main/docs/banneret/privacy.md"],
  ],
  "/apps/web/src/lib/bootError.ts": [
    ["https://github.com/pingdotgg/t3code/issues/new", repository + "/issues/new"],
  ],
};

function webIdentity() {
  return {
    name: "banneret:web-identity",
    enforce: "pre",
    transformIndexHtml(html) {
      return html
        .replace('aria-label="T3 Code splash screen"', 'aria-label="Banneret Hub splash screen"')
        .replace('alt="T3 Code"', 'alt="Banneret Hub"');
    },
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      const rules = Object.entries(webIdentityRules).find(([suffix]) => file.endsWith(suffix))?.[1];
      if (!rules) return null;
      for (const [from, to] of rules) {
        if (!code.includes(from))
          throw new Error(`Update Banneret web identity for ${file}: ${from}`);
        code = code.replaceAll(from, to);
      }
      return { code, map: null };
    },
  };
}

export function banneretWebPlugins() {
  return [webIdentity(), banneretBrandPlugin({ vite: true }), terminalSidebarCopy()];
}
