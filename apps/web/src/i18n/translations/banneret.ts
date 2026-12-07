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
  const { locale } = getI18nSnapshot();
  return loadingSettings[locale] ?? loadingSettings.en;
}

const mcpAutoLabels: Readonly<Record<string, readonly [string, string]>> & {
  readonly en: readonly [string, string];
} = {
  de: ["Auto für diesen Server erlauben", "Unter „Deine Aufgaben“ bestätigen"],
  en: ["Allow Auto for this server", "Confirm in Needs you"],
  es: ["Permitir el modo Auto para este servidor", "Confirma en Requiere tu atención"],
  fr: ["Autoriser le mode Auto pour ce serveur", "Confirmez dans À traiter"],
  ja: ["このサーバーで自動承認を許可する", "要対応で確認してください"],
  ko: ["이 서버에 자동 승인 허용", "확인 필요에서 승인하세요"],
  pl: ["Zezwól na tryb Auto dla tego serwera", "Potwierdź w sekcji Wymaga uwagi"],
  "pt-BR": ["Permitir o modo Auto para este servidor", "Confirme em Precisa de você"],
  ru: ["Разрешить авторежим для этого сервера", "Подтвердите в разделе «Требует внимания»"],
  sv: ["Tillåt Auto för den här servern", "Bekräfta under Behöver dig"],
  zh: ["允许此服务器自动审批", "请在需要你处理的事项中确认"],
};

export const mcpAutoCopy = () => mcpAutoLabels[getI18nSnapshot().locale] ?? mcpAutoLabels.en;

const mcpAutoDescriptions: Readonly<Record<string, string | undefined>> & { readonly en: string } =
  {
    de: "Die Werkzeuge dieses Servers können ohne Nachfrage ausgeführt werden und auch in verbundenen Diensten Beiträge veröffentlichen. Bei sensiblen Hub-Aktionen wird weiterhin nachgefragt.",
    en: "Lets this server's tools run without asking, including posting to anything it connects to. Hub actions marked sensitive still ask.",
    es: "Permite que las herramientas de este servidor se ejecuten sin preguntar, incluso para publicar en los servicios a los que se conecta. Las acciones sensibles del Hub siguen pidiendo confirmación.",
    fr: "Les outils de ce serveur s’exécutent sans demander, y compris pour publier sur les services auxquels il se connecte. Les actions sensibles du Hub demandent toujours une confirmation.",
    ja: "このサーバーのツールを確認なしで実行できるようにします。接続先への投稿も含まれます。Hub で機密扱いの操作には引き続き確認が必要です。",
    ko: "연결된 서비스에 게시하는 작업을 포함해 이 서버의 도구를 확인 없이 실행합니다. Hub에서 민감한 작업으로 분류된 작업에는 계속 확인이 필요합니다.",
    pl: "Narzędzia tego serwera mogą działać bez pytania, także publikować w usługach, z którymi się łączy. Wrażliwe działania w Hubie nadal wymagają potwierdzenia.",
    "pt-BR":
      "Permite executar as ferramentas deste servidor sem perguntar, inclusive para publicar nos serviços conectados. As ações sensíveis do Hub continuam pedindo confirmação.",
    ru: "Инструменты этого сервера могут работать без запроса, в том числе публиковать записи в подключённых сервисах. Для чувствительных действий Hub по-прежнему запрашивает подтверждение.",
    sv: "Serverns verktyg får köras utan att fråga, även för att publicera till anslutna tjänster. Känsliga Hub-åtgärder kräver fortfarande godkännande.",
    zh: "允许此服务器的工具无需询问即可运行，包括向它连接的服务发布内容。标为敏感的 Hub 操作仍会要求确认。",
  };

export const mcpAutoDescription = () =>
  mcpAutoDescriptions[getI18nSnapshot().locale] ?? mcpAutoDescriptions.en;

const heldComposerEnglish = {
  connecting: "Waiting for the environment to connect",
  providers: "Waiting for providers…",
  access: "Checking permission to send…",
  changed: "Not sent. You changed the message or left the composer.",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- Preserve the requested notice verbatim.
  targetChanged: "Not sent — the target machine changed",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- Preserve the requested notice verbatim.
  modelUnavailable: "{model} isn't available — choose a model to send",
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

const heldComposerTranslations: Readonly<Record<string, Partial<typeof heldComposerEnglish>>> = {
  de: {
    targetChanged: "Nicht gesendet – der Zielrechner hat sich geändert",
    modelUnavailable: "{model} ist nicht verfügbar – wähle ein Modell zum Senden",
    providers: "Warte auf Anbieter …",
    access: "Sendeberechtigung wird geprüft …",
    changed: "Nicht gesendet. Du hast die Nachricht geändert oder das Eingabefeld verlassen.",
    cancelled: "Senden abgebrochen.",
    dismiss: "Sendestatus ausblenden",
    providerFailure:
      "Anbieter konnten nicht geladen werden. Sende erneut, sobald sie verfügbar sind.",
    providerTimeout:
      "Das Laden der Anbieter hat zu lange gedauert. Sende erneut, sobald sie verfügbar sind.",
    accessTimeout: "Die Sendeberechtigung konnte nicht geprüft werden. Versuche es erneut.",
    failed: "Nachricht nicht gesendet. Versuche es erneut.",
    requiredAnswer: "Beantworte vor dem Senden die Pflichtfrage.",
  },
  es: {
    targetChanged: "No se envió: cambió el equipo de destino",
    modelUnavailable: "{model} no está disponible. Elige un modelo para enviar el mensaje",
    providers: "Esperando a los proveedores…",
    access: "Comprobando el permiso de envío…",
    changed: "No se envió el mensaje. Lo cambiaste o saliste del editor.",
    cancelled: "Envío cancelado.",
    dismiss: "Ocultar el estado del envío",
    providerFailure:
      "No se pudieron cargar los proveedores. Vuelve a enviar el mensaje cuando estén disponibles.",
    providerTimeout:
      "Los proveedores tardaron demasiado en cargar. Vuelve a enviar el mensaje cuando estén disponibles.",
    accessTimeout: "No se pudo comprobar el permiso de envío. Inténtalo de nuevo.",
    failed: "No se envió el mensaje. Inténtalo de nuevo.",
    requiredAnswer: "Responde a la pregunta obligatoria antes de enviar.",
  },
  fr: {
    targetChanged: "Message non envoyé : la machine de destination a changé",
    modelUnavailable: "{model} est indisponible. Choisissez un modèle pour envoyer le message",
    providers: "En attente des fournisseurs…",
    access: "Vérification de l’autorisation d’envoi…",
    changed: "Message non envoyé. Vous avez modifié le message ou quitté l’éditeur.",
    cancelled: "Envoi annulé.",
    dismiss: "Masquer le statut de l’envoi",
    providerFailure:
      "Impossible de charger les fournisseurs. Relancez l’envoi dès qu’ils seront disponibles.",
    providerTimeout:
      "Le chargement des fournisseurs a pris trop de temps. Relancez l’envoi dès qu’ils seront disponibles.",
    accessTimeout: "Impossible de vérifier l’autorisation d’envoi. Réessayez.",
    failed: "Message non envoyé. Réessayez.",
    requiredAnswer: "Répondez à la question obligatoire avant d’envoyer.",
  },
  ja: {
    targetChanged: "送信先のマシンが変わったため、送信しませんでした",
    modelUnavailable: "{model} は利用できません。送信に使うモデルを選んでください",
    providers: "プロバイダーの読み込みを待っています…",
    access: "送信権限を確認しています…",
    changed: "メッセージを変更したか、入力欄を離れたため、送信しませんでした。",
    cancelled: "送信をキャンセルしました。",
    dismiss: "送信ステータスを閉じる",
    providerFailure: "プロバイダーを読み込めませんでした。利用可能になってから再送信してください。",
    providerTimeout:
      "プロバイダーの読み込みに時間がかかりすぎました。利用可能になってから再送信してください。",
    accessTimeout: "送信権限を確認できませんでした。もう一度お試しください。",
    failed: "メッセージを送信できませんでした。もう一度お試しください。",
    requiredAnswer: "送信する前に必須の質問に回答してください。",
  },
  ko: {
    targetChanged: "대상 머신이 바뀌어 메시지를 보내지 않았습니다",
    modelUnavailable: "{model}을(를) 사용할 수 없습니다. 메시지를 보낼 모델을 선택하세요",
    providers: "공급자를 기다리는 중…",
    access: "보내기 권한을 확인하는 중…",
    changed: "메시지를 변경했거나 입력창을 벗어나 메시지를 보내지 않았습니다.",
    cancelled: "보내기를 취소했습니다.",
    dismiss: "보내기 상태 닫기",
    providerFailure: "공급자를 불러오지 못했습니다. 공급자를 사용할 수 있을 때 다시 보내세요.",
    providerTimeout:
      "공급자를 불러오는 데 시간이 너무 오래 걸렸습니다. 공급자를 사용할 수 있을 때 다시 보내세요.",
    accessTimeout: "보내기 권한을 확인하지 못했습니다. 다시 시도하세요.",
    failed: "메시지를 보내지 못했습니다. 다시 시도하세요.",
    requiredAnswer: "보내기 전에 필수 질문에 답하세요.",
  },
  "pt-BR": {
    targetChanged: "Mensagem não enviada: a máquina de destino mudou",
    modelUnavailable: "{model} não está disponível. Escolha um modelo para enviar a mensagem",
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
  ru: {
    targetChanged: "Сообщение не отправлено: целевая машина изменилась",
    modelUnavailable: "{model} недоступна. Выберите модель, чтобы отправить сообщение",
    providers: "Ожидание поставщиков…",
    access: "Проверяем право на отправку…",
    changed: "Сообщение не отправлено. Вы изменили сообщение или вышли из редактора.",
    cancelled: "Отправка отменена.",
    dismiss: "Скрыть статус отправки",
    providerFailure:
      "Не удалось загрузить поставщиков. Отправьте сообщение снова, когда они будут доступны.",
    providerTimeout:
      "Загрузка поставщиков заняла слишком много времени. Отправьте сообщение снова, когда они будут доступны.",
    accessTimeout: "Не удалось проверить право на отправку. Попробуйте ещё раз.",
    failed: "Сообщение не отправлено. Попробуйте ещё раз.",
    requiredAnswer: "Ответьте на обязательный вопрос перед отправкой.",
  },
  sv: {
    targetChanged: "Meddelandet skickades inte – måldatorn har ändrats",
    modelUnavailable: "{model} är inte tillgänglig. Välj en modell för att skicka meddelandet",
    providers: "Väntar på leverantörer…",
    access: "Kontrollerar behörigheten att skicka…",
    changed: "Meddelandet skickades inte. Du ändrade meddelandet eller lämnade skrivfältet.",
    cancelled: "Sändningen avbröts.",
    dismiss: "Dölj sändningsstatus",
    providerFailure:
      "Det gick inte att läsa in leverantörerna. Skicka igen när de är tillgängliga.",
    providerTimeout:
      "Det tog för lång tid att läsa in leverantörerna. Skicka igen när de är tillgängliga.",
    accessTimeout: "Det gick inte att kontrollera behörigheten att skicka. Försök igen.",
    failed: "Meddelandet skickades inte. Försök igen.",
    requiredAnswer: "Svara på den obligatoriska frågan innan du skickar.",
  },
  zh: {
    targetChanged: "目标机器已更改，消息未发送",
    modelUnavailable: "{model} 不可用，请选择一个模型来发送消息",
    providers: "正在等待提供商…",
    access: "正在检查发送权限…",
    changed: "消息未发送。你修改了消息或离开了编辑区。",
    cancelled: "已取消发送。",
    dismiss: "关闭发送状态提示",
    providerFailure: "无法加载提供商。请在提供商可用后重新发送。",
    providerTimeout: "加载提供商超时。请在提供商可用后重新发送。",
    accessTimeout: "无法检查发送权限。请重试。",
    failed: "消息未发送。请重试。",
    requiredAnswer: "请先回答必答问题，再提交。",
  },
};

export function heldComposerCopy() {
  const { locale } = getI18nSnapshot();
  const translation = heldComposerTranslations[locale];
  return {
    ...heldComposerEnglish,
    connecting: m(msg("Waiting for the environment to connect")),
    cancel: m(msg("Cancel")),
    denied: m(msg("This connection cannot change threads.")),
    disconnected: m(msg("Not connected: message not sent")),
    noProvider: m(msg("No provider available")),
    connectionTimeout: m(
      msg("This environment can't be reached right now. Try again once it reconnects."),
    ),
    ...translation,
  };
}
