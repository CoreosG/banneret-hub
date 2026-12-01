import type { ChatConversation } from "@t3tools/contracts";
import type { ReactNode } from "react";

import type { RelayTarget } from "../enrolmentStore";
import { members, useChatRead } from "./client";

/** An outside collaborator's recipients: the people in the channels they have joined. */
export function OutsideRecipients({
  target,
  channels,
  personId,
  includeOutside,
  children,
}: {
  target: RelayTarget;
  channels: readonly ChatConversation[];
  personId: string;
  includeOutside: boolean;
  children: (people: ReadonlyArray<{ id: string; login: string }>) => ReactNode;
}) {
  const list = useChatRead(async () => {
    const people = new Map<string, string>();
    for (const channel of channels) {
      if (channel.kind !== "channel" || channel.archived || !channel.me.member) continue;
      for (const person of await members(target, channel.id)) {
        if (person.id !== personId && (includeOutside || person.admission !== "outside"))
          people.set(person.id, person.login);
      }
    }
    return [...people]
      .map(([id, login]) => ({ id, login }))
      .sort((a, b) => a.login.localeCompare(b.login));
  }, 0);
  if (list.error)
    return (
      <p role="alert" className="text-sm">
        {list.error}
      </p>
    );
  if (!list.value)
    return (
      <p role="status" className="text-muted-foreground text-sm">
        Checking shared channels…
      </p>
    );
  if (!list.value.length)
    return (
      <p className="text-muted-foreground text-sm">No eligible recipients in your channels.</p>
    );
  return children(list.value);
}
