import {
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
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
type CapturedSnapshot = Omit<HeldComposerSnapshot, "held" | "prompt"> & {
  readonly held: Omit<HeldSendTarget, "enterSend">;
};
type Reason = { readonly key: HeldComposerMessage } | { readonly detail: string };
type Hold = {
  readonly fingerprint: string;
  readonly snapshot: CapturedSnapshot;
  readonly dispatchMode: ComposerDispatchMode;
  readonly intent: ComposerSubmissionIntent | undefined;
  readonly resume: boolean;
  readonly waitForDraftImages: boolean;
  readonly trackResolvedModel: boolean;
  readonly chosenModel: ModelSelection | null;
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

const idle = { kind: "idle" } as const;
const cancelled = (key: HeldComposerMessage) => ({ kind: "cancelled", reason: { key } }) as const;

export function useComposerSendReadiness(
  props: Pick<
    ChatComposerProps,
    "environmentId" | "canOperateThread" | "environmentUnavailable" | "providerCatalogKnown"
  >,
  noProviderAvailable: boolean,
) {
  const { environmentUnavailable } = props;
  const denied = useEnvironmentScopeDenied(props.environmentId, SEND_SCOPE);
  const access: Access = props.canOperateThread ? "granted" : denied ? "denied" : "pending";
  const canHold =
    access === "pending" ||
    (environmentUnavailable === null
      ? noProviderAvailable && !props.providerCatalogKnown
      : connectionIsLoading(environmentUnavailable));
  return {
    access,
    canAttempt: access !== "denied",
    visibility(canSubmit: boolean, blockedReason: string | null) {
      const offerHold = canSubmit && canHold;
      const visibleReason =
        access === "denied" ? heldComposerCopy().denied : offerHold ? null : blockedReason;
      return {
        visibleReason,
        isSendDisabled: visibleReason !== null,
        showNoProvider: !offerHold && noProviderAvailable,
        showEnvironmentUnavailable: !offerHold && environmentUnavailable !== null,
      };
    },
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
  readonly inlineBlockReason?: string | undefined;
  readonly attachmentDraftTarget: ChatComposerProps["composerDraftTarget"];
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
    if (next.kind === "cancelled" && "key" in next.reason && next.reason.key === "targetChanged") {
      toastManager.add(stackedThreadToast({ type: "info", title: copy.targetChanged }));
    }
  };
  // The live account warning clears when the binding is restored. A second, frozen
  // copy in the banner stack would keep telling the user that sending is blocked.
  const failure = (reason: Reason) =>
    "detail" in reason && reason.detail === submission.inlineBlockReason
      ? idle
      : { kind: "failed" as const, reason };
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

  const readContext = () => {
    const context = props.composerRef.current?.getSendContext();
    if (!context) return;
    // The submit handler can reconcile chips before React commits the updated draft.
    const { getComposerDraft } = useComposerDraftStore.getState();
    const draft = getComposerDraft(target);
    const attachments = getComposerDraft(submission.attachmentDraftTarget);
    return {
      ...context,
      images: attachments?.images ?? [],
      files: attachments?.files ?? [],
      terminalContexts: draft?.terminalContexts ?? [],
      previewAnnotations: draft?.previewAnnotations ?? [],
      reviewComments: draft?.reviewComments ?? [],
      threadContexts: attachments?.threadContexts ?? [],
      environmentContexts: draft?.environmentContexts ?? [],
    };
  };
  const fingerprint = (
    context: SendContext,
    trackResolvedModel: boolean,
    waitForDraftImages: boolean,
  ) => {
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(target);
    const draftThread = store.getDraftThread(target);
    // Older hosts resolve prompt suggestions from true to false on first config.
    // That display preference changes neither the draft nor how it is sent.
    const { promptSuggestionsEnabled: _, ...sendSettings } = props.settings;
    return JSON.stringify([
      props.routeKind,
      props.routeThreadRef,
      targetKey,
      submission.submissionTarget,
      // The draft watcher guards edits to these fields while prepared images and their chips join.
      waitForDraftImages ? null : [context.prompt, context.images.map(({ id }) => id)],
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
      trackResolvedModel ? context.selectedModelSelection : null,
      draft?.activeProvider ?? null,
      draft?.modelSelectionByProvider ?? {},
      draft?.modelSelectionExplicit ?? false,
      props.activeThreadModelSelection,
      props.activeProjectDefaultModelSelection,
      props.runtimeMode,
      draft?.interactionMode ?? null,
      sendSettings,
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
      const reason = previous.hold.snapshot.held.draftMoved() ? "targetChanged" : "changed";
      toastManager.add(stackedThreadToast({ type: "info", title: heldComposerCopy()[reason] }));
    },
    [],
  );

  const advance = useEffectEvent(() => {
    const current = state.current;
    if (current.kind !== "holding") return;
    const { hold } = current;
    const context = readContext();
    if (
      hold.snapshot.held.draftMoved() ||
      targetKey !== hold.snapshot.held.draftKey ||
      scopedThreadKey(props.routeThreadRef) !== hold.snapshot.held.routeKey
    ) {
      finish(hold, cancelled("targetChanged"));
      return;
    }
    if (
      hidden ||
      isComposerObscured(formRef.current) ||
      !context ||
      fingerprint(context, hold.trackResolvedModel, hold.waitForDraftImages) !== hold.fingerprint
    ) {
      finish(hold, cancelled("changed"));
      return;
    }
    const access = readAccess(props.environmentId);
    if (!connection) hold.connected = true;
    const chosenModel = hold.chosenModel;
    const modelUnavailable =
      chosenModel !== null &&
      !hold.resume &&
      access === "granted" &&
      connection === null &&
      props.providerCatalogKnown &&
      (context.selectedModelSelection.instanceId !== chosenModel.instanceId ||
        !context.selectedProviderModels.some(
          ({ slug, aliases }) =>
            (slug === chosenModel.model || aliases?.includes(chosenModel.model)) &&
            slug === context.selectedModelSelection.model,
        ));
    const reason =
      connection && hold.connected
        ? { key: catalogPending ? ("providerFailure" as const) : ("disconnected" as const) }
        : modelUnavailable
          ? { detail: copy.modelUnavailable.replace("{model}", () => chosenModel.model) }
          : blockReason(access);
    if (reason) {
      finish(hold, failure(reason));
      return;
    }
    if (
      waitingFor(access) !== null ||
      (chosenModel !== null && !hold.resume && !props.providerCatalogKnown) ||
      countPreparingComposerImages(targetKey) > 0
    )
      return;
    const sending = { kind: "sending" } as const;
    if (!finish(hold, sending)) return;
    const { snapshot } = hold;
    const original = hold.waitForDraftImages
      ? { ...snapshot.sendContext, prompt: context.prompt, images: context.images }
      : snapshot.sendContext;
    const resolved = context.selectedModelSelection;
    const useResolvedModel =
      !original.providerAvailable ||
      (chosenModel !== null &&
        (original.selectedModelSelection.instanceId !== resolved.instanceId ||
          original.selectedModelSelection.model !== resolved.model));
    const sendContext = useResolvedModel
      ? {
          ...original,
          selectedModelSelection: resolved,
          selectedProvider: context.selectedProvider,
          selectedModel: context.selectedModel,
          selectedPromptEffort: context.selectedPromptEffort,
          selectedProviderModels: context.selectedProviderModels,
          providerAvailable: context.providerAvailable,
        }
      : original;
    const cancelReplay = (reason: "changed" | "targetChanged") => {
      if (state.current === sending) transition(cancelled(reason));
      else toastManager.add(stackedThreadToast({ type: "info", title: copy[reason] }));
    };
    let enteredSend = false;
    let moved = false;
    const stopWatchingTarget = useComposerDraftStore.subscribe(() => {
      if (moved || !snapshot.held.draftMoved()) return;
      moved = true;
      cancelReplay("targetChanged");
    });
    void (async () => {
      if (hold.resume) return props.onResume();
      hold.onDispatch();
      return props.onSend(undefined, hold.dispatchMode, hold.intent, undefined, {
        ...snapshot,
        prompt: sendContext.prompt,
        sendContext,
        held: {
          ...snapshot.held,
          draftMoved: () => moved || snapshot.held.draftMoved(),
          enterSend: (reason) => {
            enteredSend = true;
            stopWatchingTarget();
            if (reason && !moved) cancelReplay(reason);
          },
        },
      });
    })()
      .finally(stopWatchingTarget)
      .then(
        () => {
          if (!hold.resume && !enteredSend && !moved) cancelReplay("changed");
          else if (state.current === sending) transition(idle);
        },
        () => {
          if (state.current === sending) {
            transition({ kind: "failed", reason: { key: "failed" } });
          }
        },
      );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile readiness and the committed composer with the pending external send
  useEffect(() => advance());

  const wait = waitingFor(access);
  const banner: ComposerBannerStackItem | null =
    view.kind === "idle" ||
    view.kind === "sending" ||
    (view.kind === "cancelled" && "key" in view.reason && view.reason.key === "targetChanged")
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
        transition(failure(reason));
        return true;
      }
      const wait = waitingFor(access);
      if (wait === null) {
        if (state.current.kind !== "idle") transition(idle);
        return false;
      }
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
      const store = useComposerDraftStore.getState();
      const draftThread = store.getDraftThread(target);
      const draftMoved = () => {
        if (!draftThread) return false;
        const latest = useComposerDraftStore.getState().getDraftThread(target);
        return (
          latest !== null &&
          (latest.environmentId !== draftThread.environmentId ||
            latest.projectId !== draftThread.projectId ||
            latest.threadId !== draftThread.threadId)
        );
      };
      const explicitDraftModel =
        draft?.modelSelectionExplicit === true && draft.activeProvider
          ? draft.modelSelectionByProvider[draft.activeProvider]
          : undefined;
      const chosenModel =
        providerTurn && sendContext.multipleModelSelections === null
          ? (explicitDraftModel ??
            (props.routeKind === "server" ? props.activeThreadModelSelection : null) ??
            null)
          : null;
      const trackResolvedModel = chosenModel === null && sendContext.providerAvailable;
      const snapshot: CapturedSnapshot = {
        sendContext,
        held: {
          draftKey: targetKey,
          routeKey: scopedThreadKey(props.routeThreadRef),
          runtimeMode: props.runtimeMode,
          replyTo: draft?.replyTo ?? null,
          isVisible: () => !isComposerObscured(form),
          draftMoved,
        },
      };
      const settle = (next: ReturnType<typeof cancelled> | { kind: "failed"; reason: Reason }) => {
        const current = state.current;
        if (current.kind === "holding" && current.hold.snapshot === snapshot) {
          finish(current.hold, next);
        }
      };
      const waitForDraftImages = providerTurn && preparingImages;
      const finishWatching = watchComposerSendEdits(
        target,
        waitForDraftImages
          ? () => settle(cancelled(draftMoved() ? "targetChanged" : "changed"))
          : undefined,
      );
      const submittedFingerprint = fingerprint(sendContext, trackResolvedModel, waitForDraftImages);
      const stopWatchingVisibility = watchComposerVisibility(form, () =>
        settle(cancelled("changed")),
      );
      const stopWatchingDraft = useComposerDraftStore.subscribe(() => {
        if (draftMoved()) {
          settle(cancelled("targetChanged"));
        } else if (
          fingerprint(sendContext, trackResolvedModel, waitForDraftImages) !== submittedFingerprint
        ) {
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
        waitForDraftImages,
        trackResolvedModel,
        chosenModel,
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
          ? gt`Preparing voice input`
          : gt`Sending is unavailable right now. Finish the current action, then send.`,
      });
      return true;
    },
    banners(items: readonly ComposerBannerStackItem[]) {
      return banner ? [...items, banner] : items;
    },
  };
}

export { usePromptSync } from "./composerSubmitPrompt";
