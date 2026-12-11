import { useNavigate } from "@tanstack/react-router";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_WS_METHODS,
  type EnvironmentId,
  type OutsideChatAction,
  type OutsideChatState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { useScratchProject } from "../hooks/useScratchProject";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { RelayTarget } from "./enrolmentStore";

const rpc = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: BANNERET_RELAY_WS_METHODS.sandboxChat,
  label: "Outside sandbox chat",
});
async function request(environmentId: EnvironmentId, input: OutsideChatAction) {
  const result = await runAtomCommand(appAtomRegistry, rpc, { environmentId, input });
  return result._tag === "Success" ? result.value : undefined;
}

export function OutsideChatBooking({
  target,
  bookingId,
}: {
  target: RelayTarget;
  bookingId: string;
}) {
  const [available, setAvailable] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the server's live chat gate
  useEffect(() => {
    let live = true;
    void request(target.environmentId, { kind: "available" }).then(
      (reply) => {
        if (live) setAvailable(reply?.state === "available");
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [target.environmentId]);
  return available ? <OpenOutsideChat target={target} bookingId={bookingId} /> : null;
}

function OpenOutsideChat({ target, bookingId }: { target: RelayTarget; bookingId: string }) {
  const navigate = useNavigate();
  const scratch = useScratchProject();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const open = async () => {
    setPending(true);
    setError(false);
    try {
      const project = await scratch.openScratchProject(target.environmentId);
      if (project) {
        const result = await request(target.environmentId, {
          kind: "start",
          relayOrigin: target.relayOrigin,
          bookingId,
          projectId: project.id,
        });
        if (result?.state === "connected") {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: target.environmentId, threadId: result.threadId },
          });
        } else {
          setError(true);
        }
      }
    } catch {
      setError(true);
    }
    setPending(false);
  };
  return (
    <div>
      <Button disabled={pending} onClick={() => void open()}>
        Open outside chat
      </Button>
      {error && (
        <p role="alert">
          Could not open the outside chat. Check that Claude and the sandbox are available.
        </p>
      )}
    </div>
  );
}

type Status = Extract<OutsideChatState, { readonly threadId: ScopedThreadRef["threadId"] }>;
const isStatus = (value: OutsideChatState | undefined): value is Status =>
  value?.state === "connected" || value?.state === "disconnected";

export function OutsideChatHeader({ thread }: { thread: ScopedThreadRef }) {
  const { environmentId, threadId } = thread;
  const [status, setStatus] = useState<Status>();
  const [reconnecting, setReconnecting] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reflect the connection on the server that runs this chat
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const result = await request(environmentId, { kind: "status", threadId }).catch(
        () => undefined,
      );
      if (!live) return;
      setStatus((previous) =>
        isStatus(result) ? result : previous && { ...previous, state: "disconnected" },
      );
      timer = setTimeout(() => void poll(), 10_000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [environmentId, threadId]);
  const reconnect = async () => {
    setReconnecting(true);
    try {
      const result = await request(environmentId, { kind: "reconnect", threadId });
      if (isStatus(result)) setStatus(result);
    } catch {
      // Keep the disconnected state so the same chat can be retried.
    }
    setReconnecting(false);
  };
  if (!status) return null;
  const connected = status.state === "connected";
  return (
    <div className="min-w-0 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <p role="status" className="flex min-w-0 items-center gap-1">
          <span
            aria-label={connected ? "Connected" : "Disconnected"}
            role="img"
            className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-success" : "bg-muted-foreground"}`}
          />
          <span className="truncate">
            Agent on {status.machine} · working in {status.sandbox}
          </span>
        </p>
        {!connected && (
          <Button
            size="sm"
            variant="outline"
            disabled={reconnecting}
            onClick={() => void reconnect()}
          >
            Reconnect
          </Button>
        )}
      </div>
      {/* One line: the thread header has no room for a third. */}
      <p className="truncate">
        <span>Your machine runs the agent. Keep it connected.</span>{" "}
        <span>
          {connected
            ? "Built-in shell and edit are off · sandbox tools in use"
            : "The sandbox keeps running until its idle limit. Your chat and saved work are kept."}
        </span>
      </p>
    </div>
  );
}
