import type { ChatConversation, ChatMe } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  allChatsCount,
  canPin,
  chatBadges,
  chatTab,
  firstBadgedTab,
  leaveRule,
  pinnedChats,
  rowBadge,
  sidebarAllChatsCount,
  sidebarRowBadge,
  sortChats,
  suggestedChannels,
} from "./chats.logic";

type Channel = Extract<ChatConversation, { kind: "channel" }>;
type Me = Partial<Omit<ChatMe, "can">> & { readonly can?: Partial<ChatMe["can"]> };

const me = ({ can, ...rest }: Me = {}): ChatMe => ({
  member: true,
  notify: "mentions",
  muted: false,
  readSeq: 0,
  unread: 0,
  mentions: 0,
  ...rest,
  can: {
    read: true,
    post: true,
    reply: true,
    join: false,
    request: false,
    invite: false,
    manage: false,
    openToOutside: false,
    ...can,
  },
});
const base = (name: string) => ({
  id: "c_" + name,
  purpose: "",
  agents: "allowed" as const,
  memberCount: { people: 2, agents: 0 },
  archived: false,
  lastSeq: 0,
});
const channel = (
  name: string,
  mine: Me = {},
  extra: Partial<Omit<Channel, "me" | "kind">> = {},
): Channel => ({
  ...base(name),
  kind: "channel",
  name,
  access: {
    visibility: "public",
    join: "open",
    outsiders: "none",
    post: "everyone",
    replies: "everyone",
    invite: "members",
  },
  managers: [],
  me: me(mine),
  ...extra,
});
const dm = (login: string, mine: Me = {}, archived = false): ChatConversation => ({
  ...base(login),
  archived,
  kind: "dm",
  private: true,
  agentReaders: [],
  members: [
    {
      kind: "person",
      id: "p_" + login,
      login,
      role: { id: "staff", name: "Staff" },
      admission: "member",
    },
  ],
  me: me(mine),
});

/** One of every case the badges must place: on a tab, in the sidebar, or nowhere. */
const mixed: ReadonlyArray<ChatConversation> = [
  channel("pinned", { pin: 2, unread: 9, mentions: 4 }),
  channel("joined", { unread: 7, mentions: 2 }),
  channel("quiet", { unread: 3 }),
  channel("muted", { muted: true, unread: 1, mentions: 1 }),
  channel("unjoined", { member: false, unread: 5, mentions: 1 }),
  channel("old", { unread: 4, mentions: 3 }, { archived: true }),
  // Pinned and archived: hidden from the sidebar, so All chats must still count it.
  channel("old-pinned", { pin: 3, unread: 2, mentions: 2 }, { archived: true }),
  dm("ada", { unread: 6, mentions: 1 }),
  dm("bo", { pin: 1, unread: 8 }),
  dm("cy", {}, true),
];

describe("All chats badge", () => {
  it("counts mentions, and every unread message of a DM, in chats the sidebar does not show", () => {
    expect(chatBadges(mixed)).toEqual({ joined: 3, dms: 6, browse: 1, archived: 5 });
    expect(allChatsCount(mixed)).toBe(15);
  });

  it("is the sum of the tab badges, and each chat is on exactly one tab", () => {
    for (const shown of [mixed, mixed.slice(0, 4), mixed.slice(4), []]) {
      const badges = chatBadges(shown);
      expect(Object.values(badges).reduce((sum, n) => sum + n, 0)).toBe(allChatsCount(shown));
      // Adding the chats one at a time never counts one twice.
      expect(shown.reduce((sum, c) => sum + allChatsCount([c]), 0)).toBe(allChatsCount(shown));
    }
    expect(mixed.map(chatTab)).toEqual([
      "joined",
      "joined",
      "joined",
      "joined",
      "browse",
      "archived",
      "archived",
      "dms",
      "dms",
      "archived",
    ]);
  });

  it("lights no sidebar dot for a muted chat", () => {
    expect(sidebarAllChatsCount(mixed)).toBe(allChatsCount(mixed) - 1);
    expect(sidebarRowBadge(channel("a", { pin: 1, muted: true, unread: 3 }))).toBeNull();
    expect(sidebarRowBadge(channel("a", { pin: 1, unread: 3 }))).not.toBeNull();
  });

  it("opens the first tab with a badge, else Joined", () => {
    expect(firstBadgedTab(chatBadges(mixed))).toBe("joined");
    expect(firstBadgedTab({ joined: 0, dms: 1, browse: 1, archived: 1 })).toBe("dms");
    expect(firstBadgedTab({ joined: 0, dms: 0, browse: 1, archived: 1 })).toBe("browse");
    expect(firstBadgedTab({ joined: 0, dms: 0, browse: 0, archived: 1 })).toBe("archived");
    expect(firstBadgedTab({ joined: 0, dms: 0, browse: 0, archived: 0 })).toBe("joined");
  });

  it("shows one badge on a row: mentions before the unread count, DM unread in blue", () => {
    expect(rowBadge(channel("a", { unread: 7, mentions: 2 }))).toEqual({
      text: "@2",
      mention: true,
      label: "2 unread mentions",
    });
    expect(rowBadge(channel("a", { unread: 3 }))).toEqual({
      text: "3",
      mention: false,
      label: "3 unread",
    });
    expect(rowBadge(dm("ada", { unread: 1, mentions: 1 }))).toEqual({
      text: "1",
      mention: true,
      label: "1 unread",
    });
    expect(rowBadge(channel("a"))).toBeNull();
  });
});

describe("pins and rows", () => {
  it("lists pins in the order pinned and leaves archived ones out", () => {
    expect(pinnedChats(mixed).map((c) => c.id)).toEqual(["c_bo", "c_pinned"]);
  });

  it("offers Pin only for a joined, live chat on a relay with pins", () => {
    expect(canPin(channel("a"), ["pins"])).toBe(true);
    expect(canPin(dm("ada"), ["pins"])).toBe(true);
    expect(canPin(channel("a", { member: false }), ["pins"])).toBe(false);
    expect(canPin(channel("a", {}, { archived: true }), ["pins"])).toBe(false);
    expect(canPin(channel("a"), [])).toBe(false);
  });

  it("puts mentions first, then the newest message; Browse and Archived go A to Z", () => {
    const rows = [
      channel("b", {}, { lastSeq: 9 }),
      channel("c", { mentions: 1 }, { lastSeq: 1 }),
      channel("a", {}, { lastSeq: 2 }),
    ];
    const names = (tab: "joined" | "browse") =>
      sortChats(rows, tab, "me").map((c) => c.id.slice(2));
    expect(names("joined")).toEqual(["c", "b", "a"]);
    expect(names("browse")).toEqual(["a", "b", "c"]);
  });
});

describe("Leave", () => {
  const who = { id: "p_me", admission: "member" as const, permissions: ["channels.seePublic"] };
  const access = channel("x").access;

  it("is hidden where the relay refuses it", () => {
    expect(leaveRule(dm("ada"), who)).toBe("hidden");
    expect(leaveRule(channel("a", { member: false }), who)).toBe("hidden");
    expect(leaveRule(channel("a", {}, { archived: true }), who)).toBe("hidden");
    expect(leaveRule(channel("general", {}, { defaultChannel: true }), who)).toBe("hidden");
    expect(leaveRule(channel("a", {}, { managers: [{ id: "p_me", login: "me" }] }), who)).toBe(
      "hidden",
    );
    expect(
      leaveRule(
        channel(
          "a",
          {},
          {
            managers: [
              { id: "p_me", login: "me" },
              { id: "p_bo", login: "bo" },
            ],
          },
        ),
        who,
      ),
    ).toBe("now");
    // The person's record has not arrived: an automatic member could look free to leave.
    expect(leaveRule(channel("general", {}, { defaultChannel: true }), undefined)).toBe("hidden");
    // A default channel keeps only its automatic members.
    expect(
      leaveRule(channel("general", {}, { defaultChannel: true }), { ...who, permissions: [] }),
    ).toBe("now");
  });

  it("asks first whenever joining again is not open", () => {
    expect(leaveRule(channel("a"), who)).toBe("now");
    for (const join of ["request", "invite"] as const)
      expect(leaveRule(channel("a", {}, { access: { ...access, join } }), who)).toBe("confirm");
    const outside = { ...who, admission: "outside" as const, permissions: [] };
    expect(leaveRule(channel("a"), outside)).toBe("confirm");
    expect(
      leaveRule(channel("a", {}, { access: { ...access, outsiders: "listed" } }), outside),
    ).toBe("now");
  });
});

describe("suggestions", () => {
  const general = channel("general", {}, { defaultChannel: true });
  const board = channel("platform", { member: false, can: { join: true } });
  const ask = channel("ops", { member: false, can: { request: true } });
  const invite = channel("secret", { member: false });
  const rows = [general, board, ask, invite, channel("random")];
  const input = {
    rows,
    boardChannels: { platform: "platform", ops: "ops", hidden: null, other: "secret" },
    configured: undefined,
    flags: ["pins"],
    pinned: false,
  };

  it("offers the default channels and the board channels the person is in or can enter", () => {
    expect(suggestedChannels(input).map((c) => c.name)).toEqual(["general", "platform", "ops"]);
  });

  it("goes once the person has a pin, and without pins on the relay", () => {
    expect(suggestedChannels({ ...input, pinned: true })).toEqual([]);
    expect(suggestedChannels({ ...input, flags: [] })).toEqual([]);
  });

  it("follows the relay's list, and an empty one turns suggestions off", () => {
    expect(
      suggestedChannels({ ...input, configured: ["random", "missing"] }).map((c) => c.name),
    ).toEqual(["random"]);
    expect(suggestedChannels({ ...input, configured: [] })).toEqual([]);
  });
});
