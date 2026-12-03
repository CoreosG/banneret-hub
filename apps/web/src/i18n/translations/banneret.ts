import { msg } from "gt-react";
import { m } from "../messages";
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

const heldComposerEnglish = {
  connecting: "Waiting for the environment to connect",
  providers: "Waiting for providers…",
  access: "Checking permission to send…",
  changed: "Not sent. You changed the message or left the composer.",
  cancel: "Cancel",
  cancelled: "Send cancelled.",
  dismiss: "Dismiss send status",
  denied: "This connection cannot change threads.",
  disconnected: "Not connected: message not sent",
  providerFailure: "Couldn't load providers. Send again when providers are available.",
  noProvider: "No provider available",
  providerTimeout: "Providers took too long to load. Send again when providers are available.",
  connectionTimeout: "This environment can't be reached right now. Try again once it reconnects.",
  accessTimeout: "Couldn't check permission to send. Try again.",
  failed: "Message not sent. Try again.",
  requiredAnswer: "Answer the required question before submitting.",
};

export type HeldComposerMessage = keyof typeof heldComposerEnglish;

const heldComposerTranslations: Readonly<Record<string, typeof heldComposerEnglish>> = {
  "pt-BR": {
    connecting: "Aguardando a conexão com o ambiente",
    providers: "Aguardando provedores…",
    access: "Verificando a permissão para enviar…",
    changed: "Mensagem não enviada. Você alterou a mensagem ou saiu do editor.",
    cancel: "Cancelar",
    cancelled: "Envio cancelado.",
    dismiss: "Dispensar status do envio",
    denied: "Esta conexão não pode alterar conversas.",
    disconnected: "Sem conexão: mensagem não enviada",
    providerFailure:
      "Não foi possível carregar os provedores. Envie novamente quando estiverem disponíveis.",
    noProvider: "Nenhum provedor disponível",
    providerTimeout:
      "Os provedores demoraram demais para carregar. Envie novamente quando estiverem disponíveis.",
    connectionTimeout:
      "Não foi possível acessar este ambiente. Tente novamente quando ele se reconectar.",
    accessTimeout: "Não foi possível verificar a permissão para enviar. Tente novamente.",
    failed: "Mensagem não enviada. Tente novamente.",
    requiredAnswer: "Responda à pergunta obrigatória antes de enviar.",
  },
};

export function heldComposerCopy() {
  const { locale, translations } = getI18nSnapshot();
  const translation = translations[locale] && heldComposerTranslations[locale];
  return (
    translation ?? {
      ...heldComposerEnglish,
      connecting: m(msg("Waiting for the environment to connect")),
      cancel: m(msg("Cancel")),
      denied: m(msg("This connection cannot change threads.")),
      disconnected: m(msg("Not connected: message not sent")),
      noProvider: m(msg("No provider available")),
      connectionTimeout: m(
        msg("This environment can't be reached right now. Try again once it reconnects."),
      ),
    }
  );
}
