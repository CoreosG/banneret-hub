import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { InfoIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";

const PROVIDER_WAIT_MS = 10_000;
const titles = {
  waiting: "Waiting for providers…",
  cancelled: "Send cancelled.",
  failed: "Couldn't load providers. Send again when providers are available.",
  timedOut: "Providers took too long to load. Send again when providers are available.",
};
type Status = keyof typeof titles;
type HeldSend = {
  readonly owner: string;
  readonly submit: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
  connected: boolean;
};

function takeRequest(request: RefObject<HeldSend | null>) {
  const held = request.current;
  request.current = null;
  if (held) clearTimeout(held.timer);
  return held;
}

export function useHeldProviderSend(
  environmentId: EnvironmentId,
  draftKey: string,
  prompt: string,
  promptRef: RefObject<string>,
  providerTurn: boolean,
  catalogPending: boolean,
  noProviderAvailable: boolean,
  connection: EnvironmentConnectionPresentation | undefined,
) {
  const request = useRef<HeldSend | null>(null);
  const [notice, setNotice] = useState<{ owner: string; status: Status } | null>(null);
  const owner = providerTurn ? JSON.stringify([environmentId, draftKey, prompt]) : null;
  const connectionFailed =
    connection !== undefined &&
    (connection.phase === "offline" || (connection.error !== null && !connection.awaitingApproval));

  if (notice && notice.owner !== owner) setNotice(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard the timer and send when its draft or composer goes away
  useLayoutEffect(
    () => () => {
      if (request.current?.owner === owner) takeRequest(request);
    },
    [owner],
  );

  const release = useEffectEvent((reason: "failed" | "ready") => {
    const held = takeRequest(request);
    if (!held || held.owner !== owner || promptRef.current !== prompt) {
      setNotice(null);
      return;
    }
    setNotice(reason === "failed" ? { owner: held.owner, status: "failed" } : null);
    if (reason === "ready") held.submit();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release or replay a pending send when the provider catalog resolves
  useEffect(() => {
    const held = request.current;
    if (!held || held.owner !== owner) return;
    if (connectionFailed || (held.connected && connection !== undefined)) {
      release("failed");
    } else if (!catalogPending) {
      release(noProviderAvailable ? "failed" : "ready");
    } else if (connection === undefined) {
      held.connected = true;
    }
  }, [catalogPending, connection, connectionFailed, noProviderAvailable, owner]);

  const status = notice?.status;
  const banner: ComposerBannerStackItem | null =
    notice && status
      ? {
          id: "held-provider-send",
          variant: status === "failed" || status === "timedOut" ? "warning" : "info",
          icon: status === "waiting" ? <Spinner size="xs" aria-hidden="true" /> : <InfoIcon />,
          title: <span role="status">{titles[status]}</span>,
          ...(status === "waiting"
            ? {
                actions: (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      if (takeRequest(request))
                        setNotice({ owner: notice.owner, status: "cancelled" });
                    }}
                  >
                    Cancel
                  </Button>
                ),
              }
            : { dismissLabel: "Dismiss send status", onDismiss: () => setNotice(null) }),
        }
      : null;

  return {
    offer(eligible: boolean, submit: () => void) {
      if (owner === null || !catalogPending || !eligible || request.current) return;
      if (connectionFailed) {
        setNotice({ owner, status: "failed" });
        return;
      }
      const timer = setTimeout(() => {
        if (takeRequest(request)) setNotice({ owner, status: "timedOut" });
      }, PROVIDER_WAIT_MS);
      request.current = { owner, submit, connected: connection === undefined, timer };
      setNotice({ owner, status: "waiting" });
    },
    acceptDirectSend() {
      if (takeRequest(request)) setNotice(null);
    },
    banners(items: readonly ComposerBannerStackItem[]) {
      return banner ? [...items, banner] : items;
    },
  };
}
