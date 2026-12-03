import { msg } from "gt-react";

import { approvalRedirectNotice } from "../components/chat/composerSend.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { loadingSettingsMessage } from "../i18n/translations/banneret";

export function composerSendNotices(annotation: boolean) {
  const notify = (reason: string | null) => {
    if (reason === null) return;
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: annotation ? m(msg("Annotation attached to draft")) : m(msg("Message not sent")),
        description: reason,
      }),
    );
  };

  return {
    cannotOperate: () => notify(m(msg("This connection cannot change threads."))),
    noProvider: () => notify(m(msg("No provider available"))),
    preflight(input: SendPreflight, canOperate: boolean, settingsHydrated: boolean) {
      notify(composerSendBlockReason(input, canOperate, settingsHydrated));
    },
    feedback(onCurrentThread: boolean, draftChanged: boolean, approvalResponding: boolean) {
      if (!onCurrentThread) return;
      notify(
        approvalRedirectNotice({
          draftChanged,
          declined: false,
          approvalResponding,
          approvalArrived: false,
        }),
      );
    },
  };
}

type SendPreflight = {
  readonly activeThread: object | undefined;
  readonly threadDetailLoading: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly feedbackUploadsInFlightRef: { readonly current: ReadonlySet<string> };
  readonly routeThreadKey: string;
};

function composerSendBlockReason(
  input: SendPreflight,
  canOperate: boolean,
  settingsHydrated: boolean,
) {
  if (!canOperate) return m(msg("This connection cannot change threads."));
  if (!input.activeThread || input.threadDetailLoading) return m(msg("Messages loading"));
  if (!settingsHydrated) return loadingSettingsMessage();
  if (input.isRevertingCheckpoint) return m(msg("Rewinding conversation"));
  if (input.feedbackUploadsInFlightRef.current.has(input.routeThreadKey)) {
    return m(msg("Sending feedback"));
  }
  return m(msg("Preparing machine"));
}
