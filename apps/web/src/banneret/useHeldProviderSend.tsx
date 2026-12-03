import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { ComposerSubmissionIntent } from "../composer-logic";
import { composerTargetKey } from "../composerDraftStore";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { isComposerSubmissionBlocked } from "../components/chat/composerSubmission";
import { watchComposerSendEdits } from "../components/chat/preparingComposerImages";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { readEnvironmentScope } from "../state/session";

const SEND_WAIT_MS = 10_000;
type Notice = { readonly owner: string } & (
  | { readonly kind: "waiting" | "cancelled" }
  | { readonly kind: "blocked"; readonly message: string }
);
type HeldSend = {
  readonly owner: string;
  readonly submit: () => void;
  readonly finishWatching: ReturnType<typeof watchComposerSendEdits>;
  readonly timer: ReturnType<typeof setTimeout>;
  connected: boolean;
};

function takeRequest(request: RefObject<HeldSend | null>) {
  const held = request.current;
  request.current = null;
  if (held) clearTimeout(held.timer);
  return held;
}

function connectionIsLoading(connection: ChatComposerProps["environmentUnavailable"]) {
  return (
    connection?.connection.error === null &&
    (connection.connection.phase === "connecting" || connection.connection.phase === "reconnecting")
  );
}

export function canHoldProviderSend(
  connection: ChatComposerProps["environmentUnavailable"],
  catalogPending: boolean,
) {
  return connection === null ? catalogPending : connectionIsLoading(connection);
}

export function useHeldProviderSend(
  {
    canOperateThread,
    composerDraftTarget,
    environmentId,
    environmentUnavailable,
    pendingApprovals,
    promptRef,
    providerCatalogKnown,
  }: Pick<
    ChatComposerProps,
    | "canOperateThread"
    | "composerDraftTarget"
    | "environmentId"
    | "environmentUnavailable"
    | "pendingApprovals"
    | "promptRef"
    | "providerCatalogKnown"
  >,
  prompt: string,
  submission: Omit<Parameters<typeof isComposerSubmissionBlocked>[0], "environmentUnavailable"> & {
    readonly hasContentOrResume: boolean;
  },
) {
  const gt = useGT();
  const { submissionTarget, noProviderAvailable, hasContentOrResume } = submission;
  const submissionBlocked = isComposerSubmissionBlocked({
    ...submission,
    environmentUnavailable: environmentUnavailable !== null,
  });
  const request = useRef<HeldSend | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const owner = JSON.stringify([
    environmentId,
    composerTargetKey(composerDraftTarget),
    submissionTarget,
    prompt,
    pendingApprovals.map(({ requestId }) => requestId),
  ]);
  const providerTurn = submissionTarget === "provider-turn";
  const catalogPending = providerTurn && noProviderAvailable && !providerCatalogKnown;
  const connection = environmentUnavailable?.connection;
  const connectionPending = connectionIsLoading(environmentUnavailable);
  const waitingFor = connectionPending
    ? gt("Waiting for the environment to connect")
    : "Waiting for providers…";
  const providerFailure = "Couldn't load providers. Send again when providers are available.";
  const disconnected = gt("Not connected: message not sent");

  if (notice && notice.owner !== owner) setNotice(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard the timer and send when its draft or composer goes away
  useLayoutEffect(
    () => () => {
      if (request.current?.owner === owner) takeRequest(request)?.finishWatching();
    },
    [owner],
  );

  const release = useEffectEvent((reason: string | null) => {
    const held = takeRequest(request);
    if (!held) return;
    const draftReady = held.finishWatching() === "ready";
    if (held.owner !== owner || promptRef.current !== prompt) {
      setNotice(null);
      return;
    }
    const message = draftReady
      ? reason
      : gt("Draft changed while preparing this message. Review it and send again.");
    setNotice(message === null ? null : { owner, kind: "blocked", message });
    if (message === null) held.submit();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resume the pending send once its connection and catalog resolve
  useEffect(() => {
    const held = request.current;
    if (!held || held.owner !== owner) return;
    if (connection !== undefined) {
      if (held.connected) release(catalogPending ? providerFailure : disconnected);
      else if (!connectionPending) release(disconnected);
    } else {
      held.connected = true;
      if (!catalogPending) {
        release(
          !canOperateThread
            ? gt("This connection cannot change threads.")
            : noProviderAvailable
              ? providerFailure
              : null,
        );
      }
    }
  }, [
    canOperateThread,
    catalogPending,
    connection,
    connectionPending,
    disconnected,
    gt,
    noProviderAvailable,
    owner,
    providerFailure,
  ]);

  const banner: ComposerBannerStackItem | null =
    notice?.owner === owner
      ? {
          id: "held-provider-send",
          variant: notice.kind === "blocked" ? "warning" : "info",
          icon: notice.kind === "waiting" ? <Spinner size="xs" aria-hidden="true" /> : <InfoIcon />,
          title: (
            <span role="status">
              {notice.kind === "blocked"
                ? notice.message
                : notice.kind === "waiting"
                  ? waitingFor
                  : "Send cancelled."}
            </span>
          ),
          ...(notice.kind === "waiting"
            ? {
                actions: (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      const held = takeRequest(request);
                      if (held) {
                        held.finishWatching();
                        setNotice({ owner, kind: "cancelled" });
                      }
                    }}
                  >
                    {gt("Cancel")}
                  </Button>
                ),
              }
            : { dismissLabel: "Dismiss send status", onDismiss: () => setNotice(null) }),
        }
      : null;

  return {
    submissionBlocked,
    offerIfBlocked(
      intent: ComposerSubmissionIntent | undefined,
      dispatchMode: ComposerDispatchMode | undefined,
      submitRef: RefObject<
        (mode?: ComposerDispatchMode, intent?: ComposerSubmissionIntent) => void
      >,
    ) {
      const canSubmit = readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
      if (!submissionBlocked && environmentUnavailable === null && canSubmit) return false;
      if ((!hasContentOrResume && providerTurn) || request.current) return true;
      if (!providerTurn || !canHoldProviderSend(environmentUnavailable, catalogPending)) {
        const blockedReason = !canSubmit
          ? gt("This connection cannot change threads.")
          : providerTurn
            ? submission.sendDisabledReason
            : submission.attachmentBlockReason;
        const message =
          connection !== undefined ? disconnected : (blockedReason ?? gt("No provider available"));
        setNotice({ owner, kind: "blocked", message });
        return true;
      }
      const timer = setTimeout(() => {
        const held = takeRequest(request);
        if (!held) return;
        held.finishWatching();
        const message = held.connected
          ? "Providers took too long to load. Send again when providers are available."
          : gt("This environment can't be reached right now. Try again once it reconnects.");
        setNotice({ owner, kind: "blocked", message });
      }, SEND_WAIT_MS);
      request.current = {
        owner,
        submit: () => submitRef.current(dispatchMode, intent),
        finishWatching: watchComposerSendEdits(composerDraftTarget),
        connected: connection === undefined,
        timer,
      };
      setNotice({ owner, kind: "waiting" });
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
      takeRequest(request)?.finishWatching();
      if (notice) setNotice(null);
    },
    banners(items: readonly ComposerBannerStackItem[]) {
      return banner ? [...items, banner] : items;
    },
  };
}
