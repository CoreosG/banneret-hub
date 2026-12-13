// Banneret Hub: what a personal persona chat adds to an ordinary thread: the line saying only the
// person reads it, "Propose a memory note" beside it, and "Share to persona reports" after each
// reply.
import { isPersonaChatThread, type PersonaHubChat, type ScopedThreadRef } from "@t3tools/contracts";
import { LockIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useQuietThreadProjection } from "../../state/entities";
import type { TimelineCard } from "../timelineCards";
import { MemoryDialog, ShareDialog } from "./PersonaDialogs";
import { personaRpc, memoryProposalsChanged } from "./personasStore";

const NONE: { readonly footer: ReactNode; readonly cards: ReadonlyArray<TimelineCard> } = {
  footer: null,
  cards: [],
};

export function usePersonaChat(thread: ScopedThreadRef) {
  const isChat = isPersonaChatThread(thread.threadId);
  const projection = useQuietThreadProjection(isChat ? thread : null)?.projection;
  const [chat, setChat] = useState<PersonaHubChat | null>(null);
  const { environmentId, threadId } = thread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this chat's persona and shared replies from its server when it opens
  useEffect(() => {
    if (!isChat) return;
    let current = true;
    // The chat knows its own relay, so none is named here.
    void personaRpc
      .run({ environmentId, relayOrigin: "" }, { kind: "chat", threadId })
      .then((result) => {
        if (current && result.kind === "chat") setChat(result.chat);
      });
    return () => {
      current = false;
    };
  }, [isChat, environmentId, threadId]);
  if (!isChat) return NONE;
  const mine = chat?.threadId === threadId ? chat : null;
  // The last finished reply of each turn is the one that can be shared.
  const replies = new Map(
    (projection?.messages ?? []).flatMap((message) =>
      message.role === "assistant" && !message.streaming && message.runId
        ? [[message.runId, message.id] as const]
        : [],
    ),
  );
  return {
    footer: (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
        <p className="flex items-center gap-1.5">
          <LockIcon aria-hidden className="size-3.5 shrink-0" />
          {!mine
            ? "Persona session"
            : mine.duty
              ? `Duty run for ${mine.personaName}`
              : `Personal session with ${mine.personaName}`}{" "}
          · Only you can read this chat
        </p>
        {mine && !mine.duty && <ProposeMemory key={threadId} thread={thread} />}
      </div>
    ),
    cards:
      mine && !mine.duty
        ? [...replies].map(([turn, messageId]): TimelineCard => ({
            turn,
            content: (
              <ShareReply
                key={messageId}
                thread={thread}
                messageId={messageId}
                shared={mine.shared.includes(messageId)}
                onShared={setChat}
              />
            ),
          }))
        : [],
  };
}

function ProposeMemory(props: { readonly thread: ScopedThreadRef }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  return (
    <>
      <button
        type="button"
        className="underline underline-offset-3 hover:text-foreground"
        onClick={() => {
          setSent(false);
          setOpen(true);
        }}
      >
        Propose a memory note
      </button>
      {sent && <span role="status">Note sent for approval</span>}
      {open && (
        <MemoryDialog
          onClose={() => setOpen(false)}
          onPropose={async (text) => {
            const target = { environmentId: props.thread.environmentId, relayOrigin: "" };
            const result = await personaRpc.run(target, {
              kind: "proposeMemory",
              threadId: props.thread.threadId,
              text,
            });
            if (result.kind === "proposed") {
              memoryProposalsChanged(target);
              setOpen(false);
              setSent(true);
            }
            return result;
          }}
        />
      )}
    </>
  );
}

function ShareReply(props: {
  readonly thread: ScopedThreadRef;
  readonly messageId: string;
  readonly shared: boolean;
  readonly onShared: (chat: PersonaHubChat) => void;
}) {
  const [open, setOpen] = useState(false);
  if (props.shared)
    return <p className="text-muted-foreground text-xs">Shared to persona reports</p>;
  return (
    <>
      <button
        type="button"
        className="self-start text-muted-foreground text-xs underline underline-offset-3 hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        Share to persona reports
      </button>
      {open && (
        <ShareDialog
          onClose={() => setOpen(false)}
          onShare={async () => {
            const result = await personaRpc.run(
              { environmentId: props.thread.environmentId, relayOrigin: "" },
              { kind: "shareReply", threadId: props.thread.threadId, messageId: props.messageId },
            );
            if (result.kind === "shared") {
              setOpen(false);
              props.onShared(result.chat);
            }
            return result;
          }}
        />
      )}
    </>
  );
}
