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

export function banneretWebPlugins() {
  return [banneretBrandPlugin({ vite: true }), terminalSidebarCopy()];
}
