import { getI18nSnapshot } from "../runtime";

const loadingSettings: Readonly<Record<string, string | undefined>> & { readonly en: string } = {
  de: "Einstellungen werden geladen …",
  en: "Loading settings…",
  es: "Cargando ajustes…",
  fr: "Chargement des paramètres…",
  ja: "設定を読み込み中…",
  ko: "설정을 불러오는 중…",
  "pt-BR": "Carregando configurações…",
  ru: "Загрузка настроек…",
  sv: "Läser in inställningar…",
  zh: "正在加载设置…",
};

export function loadingSettingsMessage() {
  const { locale, translations } = getI18nSnapshot();
  return (translations[locale] && loadingSettings[locale]) ?? loadingSettings.en;
}
