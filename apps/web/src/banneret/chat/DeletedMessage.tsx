import { ChatDeletion } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import type { RelayTarget } from "../enrolmentStore";
import { chatRpc, useChatRead } from "./client";

const decode = Schema.decodeUnknownSync(ChatDeletion);

export function DeletedMessage({
  id,
  target,
  showDetails,
}: {
  id: string;
  target: RelayTarget;
  showDetails: boolean;
}) {
  const [open, setOpen] = useState(false);
  const audit = useChatRead(
    async () =>
      showDetails && open ? decode(await chatRpc.run(target, { kind: "deletion", id })) : null,
    `${id}:${showDetails}:${open}`,
  );
  return (
    <>
      <i>Message deleted</i>
      {showDetails && (
        <button className="ms-2 text-sm underline" onClick={() => setOpen(!open)}>
          {open ? "Hide details" : "Deletion details"}
        </button>
      )}
      {showDetails && open && (
        <p role="status" className="text-sm">
          {audit.value ? (
            <>
              Deleted by {audit.value.deletedBy.login} ·{" "}
              {new Date(audit.value.deletedAt).toLocaleString()}
            </>
          ) : audit.error ? (
            "No deletion details are available for this message."
          ) : (
            "Loading deletion details…"
          )}
        </p>
      )}
    </>
  );
}
