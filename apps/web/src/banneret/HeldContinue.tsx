// Banneret Hub: the message a hand-off held back. A hand-off that lands unassigned keeps the continuation
// prompt its sending machine wrote; nothing sends it until a person has assigned the thread, read it here in
// full, and chosen Continue. It is shown as quoted text from another machine. What Continue sends is
// the digest of the text shown, and the Hub sends the text as that machine's own, never as the person's.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useChatRead } from "./chat/client";

const continueCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:scratch-owners:continue",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwnersContinue,
});
const heldCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:scratch-owners:held",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwnersHeld,
});

export interface HeldMessage {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly prompt: string;
}
type Failure = { readonly message: string };

const failure = (cause: Cause.Cause<unknown>, fallback: string): Failure => {
  const error = Cause.squash(cause);
  return {
    message:
      typeof error === "object" && error !== null && "message" in error
        ? String(error.message)
        : fallback,
  };
};

/** SHA-256 in hex of the text's UTF-8: what the Hub compares with the message it holds. */
export async function messageDigest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function continueThread(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  digest: string,
): Promise<{ readonly sent: boolean } | Failure> {
  try {
    const outcome = await runAtomCommand(appAtomRegistry, continueCommand, {
      environmentId,
      input: { threadId, digest },
    });
    return outcome._tag === "Success"
      ? outcome.value
      : failure(outcome.cause, "The message could not be sent.");
  } catch {
    return { message: "This machine could not be reached." };
  }
}

async function readHeld(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<HeldMessage | null> {
  try {
    const outcome = await runAtomCommand(appAtomRegistry, heldCommand, {
      environmentId,
      input: { threadId },
    });
    return outcome._tag === "Success" ? outcome.value.held : null;
  } catch {
    return null;
  }
}

/** Every call the Hub makes for a held message; tests replace these. */
export const heldContinueRpc = { continueThread, read: readHeld };

/** The held message, quoted in full, and the Continue that releases it. */
export function HeldMessageCard(props: {
  readonly environmentId: EnvironmentId;
  readonly held: HeldMessage;
  readonly onSent?: () => void;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | Failure>("idle");
  const { environmentId, held } = props;
  const send = async () => {
    setState("sending");
    // What goes back is the digest of the very text on this screen.
    const answer = await heldContinueRpc.continueThread(
      environmentId,
      held.threadId,
      await messageDigest(held.prompt),
    );
    if ("message" in answer) return setState(answer);
    setState("sent");
    props.onSent?.();
  };
  return (
    <section
      aria-label="Message from the other machine"
      className="my-2 grid gap-2 rounded-lg border bg-card p-3 text-sm"
    >
      <p className="font-medium">{held.title || "This thread"} is waiting for its first message</p>
      <p className="text-muted-foreground text-xs">
        The machine this thread came from wrote the message below to start it. Nothing has sent it.
        Continue sends it as that machine's text: the agent asks before it uses tools, as for any
        message from another machine.
      </p>
      <blockquote
        tabIndex={0}
        aria-label="The held message"
        className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded border-l-2 bg-muted/50 px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {held.prompt}
      </blockquote>
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={state === "sending" || state === "sent"}
          onClick={() => void send()}
        >
          {state === "sent" ? "Sent" : "Continue"}
        </Button>
        {typeof state === "object" && (
          <p role="alert" className="text-destructive-foreground text-xs">
            {state.message}
          </p>
        )}
      </div>
    </section>
  );
}

/** In an assigned thread: the message its hand-off held back, until it is sent. Nothing when there is none. */
export function ThreadHeldContinue(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const [sent, setSent] = useState(false);
  const held = useChatRead(
    () => heldContinueRpc.read(props.environmentId, props.threadId),
    `${props.environmentId}\u0000${props.threadId}`,
  );
  if (sent || !held.value) return null;
  return (
    <HeldMessageCard
      environmentId={props.environmentId}
      held={held.value}
      onSent={() => setSent(true)}
    />
  );
}
