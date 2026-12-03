const singleTerminalLabels: Readonly<Record<string, string | undefined>> & {
  readonly en: string;
} = {
  de: "Ein Terminal",
  en: "One terminal",
  es: "Un terminal",
  fr: "Un terminal",
  ja: "ターミナル1つ",
  ko: "터미널 하나",
  "pt-BR": "Um terminal",
  ru: "Один терминал",
  sv: "En terminal",
  zh: "一个终端",
};

export function withTerminalGroupLabels(locale: string, catalog: unknown): unknown {
  const label = singleTerminalLabels[locale];
  if (label === undefined || typeof catalog !== "object" || catalog === null) return catalog;
  // GT uses this hash for "Single" in the context "terminal group with one terminal".
  return { ...catalog, "310d656152b20e71": label };
}

export const singleTerminalLabel = (label: string) =>
  label === "Single" ? singleTerminalLabels.en : label;
