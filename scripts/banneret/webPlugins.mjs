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
const chatComposer = "/apps/web/src/components/chat/ChatComposer.tsx";
const webCatalog = /\/apps\/web\/src\/i18n\/translations\/([\w-]+)\.json$/;

function replaceAnchor(code, file, from, to) {
  if (!code.includes(from)) throw new Error(`Update Banneret web hook for ${file}: ${from}`);
  return code.replace(from, to);
}

function terminalSidebar() {
  const upstreamLabel = 'gt("Single", { $context: "terminal group with one terminal" })';
  const label = `gt(${JSON.stringify(terminalLabels.en)})`;
  const key = hashCatalogSource(terminalLabels.en, "ICU");
  return {
    name: "banneret:terminal-sidebar",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      if (file.endsWith(terminalDrawer)) {
        const withLabel = replaceAnchor(code, file, upstreamLabel, label);
        return {
          code: replaceAnchor(
            withLabel,
            file,
            `const showGroupHeaders =
    resolvedTerminalGroups.length > 1 ||
    resolvedTerminalGroups.some((terminalGroup) => terminalGroup.terminalIds.length > 1);`,
            "const showGroupHeaders = resolvedTerminalGroups.length > 1;",
          ),
          map: null,
        };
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

function heldProviderSend() {
  const hook =
    "const heldProviderSend = useHeldProviderSend(environmentId, attachmentTargetKey, prompt, promptRef, submissionTarget === 'provider-turn', providerCatalogPending, noProviderAvailable, environmentUnavailable?.connection);";
  const blocked =
    "if (submissionBlocked || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {";
  return {
    name: "banneret:held-provider-send",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      if (!file.endsWith(chatComposer)) return null;
      code = replaceAnchor(
        code,
        file,
        "const submitComposer = (",
        `${hook}\n  const submitComposer = (`,
      );
      code = replaceAnchor(
        code,
        file,
        blocked,
        `${blocked}\n      heldProviderSend.offer(Boolean(submissionIntent && hasMessageToSend && canOperateThread), () => submitComposerRef.current(dispatchMode, submissionIntent));`,
      );
      code = replaceAnchor(
        code,
        file,
        "    if (composerSendHeld) {",
        "    heldProviderSend.acceptDirectSend();\n    if (composerSendHeld) {",
      );
      code = replaceAnchor(
        code,
        file,
        "<ComposerBannerStack items={shelfItems} />",
        "<ComposerBannerStack items={heldProviderSend.banners(shelfItems)} />",
      );
      return {
        code: 'import { useHeldProviderSend } from "../../banneret/useHeldProviderSend";\n' + code,
        map: null,
      };
    },
  };
}

export function banneretWebPlugins() {
  return [banneretBrandPlugin({ vite: true }), terminalSidebar(), heldProviderSend()];
}
