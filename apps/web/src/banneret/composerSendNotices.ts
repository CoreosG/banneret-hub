export { scratchOwnedStart as scratchStart } from "./scratchOwnership";
import { msg } from "gt-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
  type ComposerThreadDraftState,
} from "../composerDraftStore";

import { approvalRedirectNotice } from "../components/chat/composerSend.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { loadingSettingsMessage } from "../i18n/translations/banneret";
import { readEnvironmentScope } from "../state/session";

type HeldSendCancellation = "changed" | "targetChanged";

export type HeldSendTarget = {
  readonly draftKey: string;
  readonly routeKey: string;
  readonly runtimeMode: RuntimeMode;
  readonly replyTo: ComposerThreadDraftState["replyTo"];
  readonly isVisible: () => boolean;
  readonly draftMoved: () => boolean;
  readonly enterSend: (cancellation: HeldSendCancellation | null) => void;
};

export function heldSendStale(
  input: {
    readonly composerDraftTarget: ComposerThreadTarget;
    readonly currentRouteThreadKeyRef: { readonly current: string | null };
    readonly runtimeMode: RuntimeMode;
  },
  held: HeldSendTarget | undefined,
) {
  if (!held) return false;
  const targetChanged =
    held.draftMoved() ||
    input.currentRouteThreadKeyRef.current !== held.routeKey ||
    composerTargetKey(input.composerDraftTarget) !== held.draftKey;
  const cancellation = targetChanged
    ? "targetChanged"
    : input.runtimeMode !== held.runtimeMode || !held.isVisible()
      ? "changed"
      : null;
  held.enterSend(cancellation);
  return cancellation !== null;
}

export function readSendReplyTo(target: ComposerThreadTarget, held: HeldSendTarget | undefined) {
  return held
    ? held.replyTo
    : (useComposerDraftStore.getState().getComposerDraft(target)?.replyTo ?? null);
}

function notify(reason: string | null, annotation: boolean) {
  if (reason === null) return;
  toastManager.add(
    stackedThreadToast({
      type: "info",
      title: annotation ? m(msg("Annotation attached to draft")) : m(msg("Message not sent")),
      description: reason,
    }),
  );
}

export function cannotOperate() {
  notify(m(msg("This connection cannot change threads.")), false);
}

export function noProvider(annotation: boolean) {
  notify(m(msg("No provider available")), annotation);
}

export function preflight(input: SendPreflight, settingsHydrated: boolean, annotation: boolean) {
  notify(composerSendBlockReason(input, settingsHydrated), annotation);
}

export function feedback(
  onCurrentThread: boolean,
  draftChanged: boolean,
  approvalResponding: boolean,
) {
  if (!onCurrentThread) return;
  notify(
    approvalRedirectNotice({
      draftChanged,
      declined: false,
      approvalResponding,
      approvalArrived: false,
    }),
    false,
  );
}

type SendPreflight = {
  readonly environmentId: EnvironmentId;
  readonly activeThread: object | undefined;
  readonly threadDetailLoading: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly feedbackUploadsInFlightRef: { readonly current: ReadonlySet<string> };
  readonly routeThreadKey: string;
};

function composerSendBlockReason(input: SendPreflight, settingsHydrated: boolean) {
  if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
    return m(msg("This connection cannot change threads."));
  }
  if (!input.activeThread || input.threadDetailLoading) return m(msg("Messages loading"));
  if (!settingsHydrated) return loadingSettingsMessage();
  if (input.isRevertingCheckpoint) return m(msg("Rewinding conversation"));
  if (input.feedbackUploadsInFlightRef.current.has(input.routeThreadKey)) {
    return m(msg("Sending feedback"));
  }
  return m(msg("Preparing machine"));
}
