import {
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import {
  type RefObject,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { ComposerSubmissionIntent } from "../composer-logic";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  useComposerDraftStore,
} from "../composerDraftStore";
import { heldComposerCopy, type HeldComposerMessage } from "../i18n/translations/banneret";
import type { ChatComposerHandle, ChatComposerProps } from "../components/chat/ChatComposer";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { HiddenThreadContext } from "../components/chat/backgroundThread";
import {
  getComposerSubmissionValidationMessage,
  isComposerSubmissionBlocked,
} from "../components/chat/composerSubmission";
import {
  countPreparingComposerImages,
  watchComposerSendEdits,
} from "../components/chat/preparingComposerImages";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  useEnvironmentScopeDenied,
} from "../state/session";

import type { HeldSendTarget } from "./composerSendNotices";

const SEND_WAIT_MS = 10_000;
const SEND_SCOPE = AuthOrchestrationOperateScope;
type Access = "granted" | "pending" | "denied";
type SendContext = ReturnType<ChatComposerHandle["getSendContext"]>;
export type HeldComposerSnapshot = {
  readonly prompt: string;
  readonly sendContext: SendContext;
  readonly held: HeldSendTarget;
};
type Reason = { readonly key: HeldComposerMessage } | { readonly detail: string };
type Hold = {
  readonly fingerprint: string;
  readonly snapshot: HeldComposerSnapshot;
  readonly dispatchMode: ComposerDispatchMode;
  readonly intent: ComposerSubmissionIntent | undefined;
  readonly resume: boolean;
  readonly modelWasAvailable: boolean;
  connected: boolean;
  readonly onDispatch: () => void;
  readonly stop: () => ReturnType<ReturnType<typeof watchComposerSendEdits>>;
};

// Agent decision: idle + submit while loading → holding. Holding + valid readiness → sending.
// Edit, navigation, hiding or Cancel → cancelled. Denial, timeout or blocker → failed.
// Sending settles to idle. Dismiss or submit clears a terminal notice. Unmount drops the request.
type State =
  | { readonly kind: "idle" }
  | { readonly kind: "holding"; readonly hold: Hold }
  | { readonly kind: "sending" }
  | { readonly kind: "cancelled" | "failed"; readonly reason: Reason };

const idle: State = { kind: "idle" };
const cancelled = (key: HeldComposerMessage) => ({ kind: "cancelled", reason: { key } }) as const;

export function useComposerSendReadiness(
  props: Pick<ChatComposerProps, "environmentId" | "canOperateThread" | "environmentUnavailable">,
  catalogPending: boolean,
) {
  const denied = useEnvironmentScopeDenied(props.environmentId, SEND_SCOPE);
  const access: Access = props.canOperateThread ? "granted" : denied ? "denied" : "pending";
  return {
    access,
    canAttempt: access !== "denied",
    reason(canHold: boolean, blockedReason: string | null) {
      return access === "denied" ? heldComposerCopy().denied : canHold ? null : blockedReason;
    },
    canHold:
      access === "pending" ||
      (props.environmentUnavailable === null
        ? catalogPending
        : connectionIsLoading(props.environmentUnavailable)),
  };
}

function readAccess(environmentId: EnvironmentId): Access {
  if (readEnvironmentScope(environmentId, SEND_SCOPE)) return "granted";
  return readEnvironmentScopeDenied(environmentId, SEND_SCOPE) ? "denied" : "pending";
}

function connectionIsLoading(connection: ChatComposerProps["environmentUnavailable"]) {
  return (
    connection?.connection.error === null &&
    (connection.connection.phase === "connecting" || connection.connection.phase === "reconnecting")
  );
}

type Submission = Omit<
  Parameters<typeof isComposerSubmissionBlocked>[0],
  "environmentUnavailable"
> & {
  readonly pendingAction: {
    readonly questionIndex: number;
    readonly isLastQuestion: boolean;
    readonly isComplete: boolean;
    readonly canAdvance: boolean;
    readonly isResponding: boolean;
    readonly answers?: Readonly<Record<string, unknown>>;
  } | null;
};

function isComposerObscured(form: HTMLFormElement | null) {
  return (
    !form?.isConnected ||
    form.closest("[inert], [hidden], [aria-hidden=true]") !== null ||
    !form.checkVisibility({ checkVisibilityCSS: true })
  );
}

function watchComposerVisibility(form: HTMLFormElement, cancel: () => void) {
  const observer = new MutationObserver(() => {
    if (isComposerObscured(form)) cancel();
  });
  for (let element: HTMLElement | null = form; element; element = element.parentElement) {
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["inert", "hidden", "aria-hidden", "class", "style"],
    });
  }
  return () => observer.disconnect();
}

type HeldComposerProps = Pick<
  ChatComposerProps,
  | "composerDraftTarget"
  | "routeThreadRef"
  | "routeKind"
  | "environmentId"
  | "environmentUnavailable"
  | "providerCatalogKnown"
  | "multipleModelSelections"
  | "activeThreadModelSelection"
  | "activeProjectDefaultModelSelection"
  | "activeProjectId"
  | "runtimeMode"
  | "gitCwd"
  | "settings"
  | "keepFullHistory"
  | "phase"
  | "canSteer"
  | "canResume"
  | "editingQueuedAttachments"
  | "onSend"
  | "onResume"
> & {
  readonly composerRef: RefObject<Pick<ChatComposerHandle, "getSendContext"> | null>;
};

export function useHeldProviderSend(
  props: HeldComposerProps,
  access: Access,
  formRef: RefObject<HTMLFormElement | null>,
  submission: Submission,
) {
  const gt = useGT();
  const copy = heldComposerCopy();
  const hidden = use(HiddenThreadContext);
  const state = useRef<State>(idle);
  const [view, setView] = useState<State>(idle);
  const transition = (next: State) => {
    state.current = next;
    setView(next);
  };
  const finish = (hold: Hold, next: Exclude<State, { kind: "holding" }>) => {
    if (state.current.kind !== "holding" || state.current.hold !== hold) return false;
    const edited = hold.stop() !== "ready";
    transition(edited && next.kind !== "cancelled" ? cancelled("changed") : next);
    return !edited;
  };
  const target = props.composerDraftTarget;
  const targetKey = composerTargetKey(target);
  const providerTurn = submission.submissionTarget === "provider-turn";
  const connection = props.environmentUnavailable;
  const connectionPending = connectionIsLoading(connection);
  const catalogPending =
    providerTurn && submission.noProviderAvailable && !props.providerCatalogKnown;
  const submissionBlocked = isComposerSubmissionBlocked({
    ...submission,
    environmentUnavailable: connection !== null,
  });
  const waitingFor = (access: Access) =>
    connectionPending
      ? "connecting"
      : catalogPending
        ? "providers"
        : access === "pending"
          ? "access"
          : null;

  const blockReason = (access: Access): Reason | null => {
    if (access === "denied") return { key: "denied" };
    if (connection && !connectionPending) {
      return { key: catalogPending ? "providerFailure" : "disconnected" };
    }
    const detail = providerTurn ? submission.sendDisabledReason : submission.attachmentBlockReason;
    if (waitingFor(access) !== null) return null;
    if (detail) return { detail };
    if (providerTurn && submission.noProviderAvailable) {
      return { key: "noProvider" };
    }
    return null;
  };

  const readContext = () => props.composerRef.current?.getSendContext();
  const fingerprint = (context: SendContext, modelWasAvailable: boolean) => {
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(target);
    const draftThread = store.getDraftThread(target);
    return JSON.stringify([
      props.routeKind,
      props.routeThreadRef,
      targetKey,
      submission.submissionTarget,
      context.prompt,
      context.images.map(({ id }) => id),
      context.files.map(({ id }) => id),
      context.terminalContexts,
      context.previewAnnotations,
      context.reviewComments,
      context.threadContexts,
      context.environmentContexts,
      draft?.replyTo ?? null,
      context.shownPendingApprovalIds,
      submission.pendingAction,
      props.multipleModelSelections,
      modelWasAvailable ? context.selectedModelSelection : null,
      draft?.activeProvider ?? null,
      draft?.modelSelectionByProvider ?? null,
      props.activeThreadModelSelection,
      props.activeProjectDefaultModelSelection,
      props.runtimeMode,
      draft?.interactionMode ?? null,
      props.settings,
      props.keepFullHistory,
      props.activeProjectId,
      props.gitCwd,
      draftThread,
    ]);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tear down the pending timer and observers when the composer unmounts
  useLayoutEffect(
    () => () => {
      const previous = state.current;
      state.current = idle;
      if (previous.kind !== "holding") return;
      previous.hold.stop();
      toastManager.add(stackedThreadToast({ type: "info", title: heldComposerCopy().changed }));
    },
    [],
  );

  const advance = useEffectEvent(() => {
    const current = state.current;
    if (current.kind !== "holding") return;
    const { hold } = current;
    const context = readContext();
    if (
      hidden ||
      isComposerObscured(formRef.current) ||
      !context ||
      fingerprint(context, hold.modelWasAvailable) !== hold.fingerprint
    ) {
      finish(hold, cancelled("changed"));
      return;
    }
    const access = readAccess(props.environmentId);
    if (!connection) hold.connected = true;
    const reason =
      connection && hold.connected
        ? { key: catalogPending ? ("providerFailure" as const) : ("disconnected" as const) }
        : blockReason(access);
    if (reason) {
      finish(hold, { kind: "failed", reason });
      return;
    }
    if (waitingFor(access) !== null || countPreparingComposerImages(targetKey) > 0) return;
    if (!finish(hold, { kind: "sending" })) return;
    // The catalog can resolve the model when there was no usable provider at submission.
    const snapshot = hold.modelWasAvailable
      ? hold.snapshot
      : {
          ...hold.snapshot,
          sendContext: {
            ...hold.snapshot.sendContext,
            selectedModelSelection: context.selectedModelSelection,
            selectedProvider: context.selectedProvider,
            selectedModel: context.selectedModel,
            selectedPromptEffort: context.selectedPromptEffort,
            selectedProviderModels: context.selectedProviderModels,
            providerAvailable: context.providerAvailable,
          },
        };
    const dispatch = async () => {
      if (hold.resume) return props.onResume();
      hold.onDispatch();
      return props.onSend(undefined, hold.dispatchMode, hold.intent, undefined, snapshot);
    };
    void dispatch().then(
      () => {
        if (state.current.kind === "sending") transition(idle);
      },
      () => {
        if (state.current.kind === "sending") {
          transition({ kind: "failed", reason: { key: "failed" } });
        }
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile readiness and the committed composer with the pending external send
  useEffect(() => advance());

  const wait = waitingFor(access);
  const banner: ComposerBannerStackItem | null =
    view.kind === "idle" || view.kind === "sending"
      ? null
      : {
          id: "held-provider-send",
          variant: view.kind === "failed" ? "warning" : "info",
          icon: view.kind === "holding" ? <Spinner size="xs" aria-hidden="true" /> : <InfoIcon />,
          title: (
            <span role="status">
              {view.kind === "holding"
                ? copy[wait ?? "providers"]
                : "key" in view.reason
                  ? copy[view.reason.key]
                  : view.reason.detail}
            </span>
          ),
          ...(view.kind === "holding"
            ? {
                actions: (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => finish(view.hold, cancelled("cancelled"))}
                  >
                    {copy.cancel}
                  </Button>
                ),
              }
            : {
                dismissLabel: copy.dismiss,
                onDismiss: () => {
                  if (state.current.kind === "failed" || state.current.kind === "cancelled")
                    transition(idle);
                },
              }),
        };

  return {
    submissionBlocked,
    offerIfBlocked(
      intent: ComposerSubmissionIntent | undefined,
      dispatchMode: ComposerDispatchMode | undefined,
      onDispatch: () => void,
    ) {
      if (state.current.kind === "holding" || state.current.kind === "sending") return true;
      const form = formRef.current;
      if (!form || hidden || isComposerObscured(form)) return true;

      const access = readAccess(props.environmentId);
      const pending = submission.pendingAction;
      const incomplete =
        pending &&
        !pending.isResponding &&
        !(pending.isLastQuestion ? pending.isComplete : pending.canAdvance) &&
        !submission.attachmentBlockReason;
      const reason = incomplete ? { key: "requiredAnswer" as const } : blockReason(access);
      if (reason) {
        transition({ kind: "failed", reason });
        return true;
      }
      const wait = waitingFor(access);
      if (wait === null) return false;
      const sendContext = readContext();
      if (!sendContext) return true;
      const prompt = sendContext.prompt;
      const draft = useComposerDraftStore.getState().getComposerDraft(target);
      const hasDraftContent = composerDraftHasUserContent(draft);
      const preparingImages = countPreparingComposerImages(targetKey) > 0;
      const resume =
        props.canResume &&
        providerTurn &&
        props.editingQueuedAttachments === null &&
        !preparingImages &&
        !hasDraftContent &&
        prompt.trim().length === 0;
      if (providerTurn && !hasDraftContent && !preparingImages && !resume && !prompt.trim())
        return true;
      const validation = getComposerSubmissionValidationMessage({
        prompt,
        submissionTarget: submission.submissionTarget,
      });
      if (validation) {
        transition({ kind: "failed", reason: { detail: validation } });
        return true;
      }
      const snapshot: HeldComposerSnapshot = {
        prompt,
        sendContext,
        held: {
          draftKey: targetKey,
          routeKey: scopedThreadKey(props.routeThreadRef),
          runtimeMode: props.runtimeMode,
          replyTo: draft?.replyTo ?? null,
          isVisible: () => !isComposerObscured(form),
        },
      };
      const settle = (next: ReturnType<typeof cancelled> | { kind: "failed"; reason: Reason }) => {
        const current = state.current;
        if (current.kind === "holding" && current.hold.snapshot === snapshot) {
          finish(current.hold, next);
        }
      };
      const finishWatching = watchComposerSendEdits(target);
      const submittedFingerprint = fingerprint(sendContext, sendContext.providerAvailable);
      const stopWatchingVisibility = watchComposerVisibility(form, () =>
        settle(cancelled("changed")),
      );
      const stopWatchingDraft = useComposerDraftStore.subscribe(() => {
        if (fingerprint(sendContext, sendContext.providerAvailable) !== submittedFingerprint) {
          settle(cancelled("changed"));
        }
      });
      const timeoutReason = {
        connecting: "connectionTimeout",
        access: "accessTimeout",
        providers: "providerTimeout",
      } as const;
      const timeout = setTimeout(() => {
        settle({ kind: "failed", reason: { key: timeoutReason[wait] } });
      }, SEND_WAIT_MS);
      const hold: Hold = {
        fingerprint: submittedFingerprint,
        snapshot,
        dispatchMode:
          dispatchMode ??
          resolveComposerDispatchMode({
            running: props.phase === "running" || props.phase === "connecting",
            alternateModifier: false,
            activeTurnDefault:
              sendContext.shownPendingApprovalIds.length > 0
                ? "steer"
                : props.settings.followUpBehavior,
            canSteer: props.canSteer,
          }),
        intent,
        resume,
        modelWasAvailable: sendContext.providerAvailable,
        connected: connection === null,
        onDispatch,
        stop: () => {
          clearTimeout(timeout);
          stopWatchingVisibility();
          stopWatchingDraft();
          return finishWatching();
        },
      };
      transition({ kind: "holding", hold });
      return true;
    },
    blockedByDictation(preparing: boolean, disabled: boolean) {
      if (!preparing && !disabled) return false;
      toastManager.add({
        type: "info",
        title: preparing
          ? gt("Preparing voice input")
          : gt("Sending is unavailable right now. Finish the current action, then send."),
      });
      return true;
    },
    acceptDirectSend() {
      if (state.current.kind !== "idle") transition(idle);
    },
    banners(items: readonly ComposerBannerStackItem[]) {
      return banner ? [...items, banner] : items;
    },
  };
}
