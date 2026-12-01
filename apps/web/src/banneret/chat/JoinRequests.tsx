import { useState } from "react";
import * as Schema from "effect/Schema";
import {
  ChatPerson,
  type BanneretFeedNeedsItem,
  type ChannelAction,
  type ChatConversation,
} from "@t3tools/contracts";
import type { RelayTarget } from "../enrolmentStore";
import { chatRpc, pageItems, useChatRead } from "./client";

const decodeRequests = Schema.decodeUnknownSync(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        requester: ChatPerson,
        note: Schema.optionalKey(Schema.String),
      }),
    ),
    nextCursor: Schema.NullOr(Schema.String),
  }),
);

function useChange(target: RelayTarget) {
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(action: ChannelAction) {
    setBusy(true);
    try {
      await chatRpc.run(target, action);
      setError("");
    } catch (e) {
      setError(String(e));
    }
    refresh((n) => n + 1);
    setBusy(false);
  }
  return { revision, busy, error, change };
}

export function RequestControl({
  channel,
  busy,
  change,
}: {
  channel: Extract<ChatConversation, { kind: "channel" }>;
  busy: boolean;
  change: (action: ChannelAction) => void;
}) {
  const pending = channel.me.request;
  if (pending)
    return (
      <button disabled={busy} onClick={() => change({ kind: "cancelRequest", id: pending.id })}>
        Cancel request
      </button>
    );
  if (!channel.me.can.request) return null;
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const note = String(new FormData(e.currentTarget).get("note") ?? "").trim();
        change({ kind: "request", id: channel.id, ...(note ? { note } : {}) });
      }}
    >
      <input aria-label="Request note" name="note" placeholder="Optional note" maxLength={200} />
      <button disabled={busy}>Request</button>
    </form>
  );
}

export function JoinRequests({
  item,
  target,
  people,
  revision,
}: {
  item: BanneretFeedNeedsItem;
  target: RelayTarget;
  people?: readonly { id: string; role: { name: string } }[] | undefined;
  revision?: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const action = useChange(target);
  const id = item.conversationId;
  const rows = useChatRead(
    () =>
      open && id
        ? pageItems(async (cursor) =>
            decodeRequests(
              await chatRpc.run(target, { kind: "requests", id, ...(cursor ? { cursor } : {}) }),
            ),
          )
        : Promise.resolve([]),
    [id, open, action.revision, revision, item.count].join(":"),
  );
  return (
    <li className="grid gap-2 rounded-md border p-3">
      <button
        aria-expanded={open}
        className="text-left font-semibold"
        onClick={() => setOpen(!open)}
      >
        {item.count} {item.count === 1 ? "person" : "people"} asked to join{" "}
        {item.title.replace(/^Requests to join /, "")}
      </button>
      {open && (
        <>
          <small>Approving adds them immediately and shares the channel history.</small>
          {rows.value?.map((r) => (
            <div key={r.id} className="flex items-center gap-2 border-t py-2">
              <div className="grow">
                <strong>{r.requester.login}</strong>{" "}
                {people?.find((p) => p.id === r.requester.id)?.role.name}
                <p>{r.note || "No note"}</p>
              </div>
              <button
                disabled={action.busy}
                onClick={() => void action.change({ kind: "decline", id: r.id })}
              >
                Decline
              </button>
              <button
                disabled={action.busy}
                onClick={() => void action.change({ kind: "approve", id: r.id })}
              >
                Approve
              </button>
            </div>
          ))}
        </>
      )}
      {(action.error || rows.error) && <p role="alert">{action.error || rows.error}</p>}
    </li>
  );
}
