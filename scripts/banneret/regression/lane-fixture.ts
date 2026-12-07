import { enrolPerson, type FakeRelay } from "./relay-people.ts";

export const OWNER_LOGIN = "person-owner";

export async function laneChannel(relay: FakeRelay, name: string) {
  const asker = await enrolPerson(relay, "person-asker");
  const owner = await enrolPerson(relay, OWNER_LOGIN);
  const { id } = (await asker.call("POST", "chat/conversations", {
    kind: "channel",
    name,
    template: "private",
  })) as { id: string };
  const members = `chat/conversations/${id}/members`;
  await asker.call("PUT", `${members}/${owner.me.id}`);
  const root = (await asker.call("POST", "chat/messages", {
    conversationId: id,
    lane: "agents",
    text: "Release checks",
    key: "lane-root",
  })) as { id: string };
  return { id, root: root.id, members, asker, owner };
}
