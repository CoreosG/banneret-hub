// Banneret Hub: pinned chats in the sidebar and the Chats screen, over the app's own sidebar. The
// behaviour cases run against the fake relay; the layout cases last, over fixed lists.
import {
  ChatConversations,
  type ChannelAction,
  type ChatConversation,
  type ChatMe,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { act } from "../../../test/render";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { AgentWakeSetting } from "./AgentSettings";
import { useBanneretPaletteItems } from "../workspacePaletteItems";
import { useTabsStore } from "../tabs/tabsStore";
import {
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
  numbered,
  windowRect,
  type AtViewport,
} from "../test/viewports";
import { CHAT_FLAGS, companyAdmin, mountHub, ORIGIN, type HubOptions } from "./chatsHub.testkit";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../state/session", { spy: true });

// The desktop sidebar: below 768px it is a sheet that starts closed.
await page.viewport(1280, 800);

const decodeConversations = Schema.decodeUnknownSync(ChatConversations);

const main = () => page.getByRole("main");
const sidebar = () => page.getByRole("region", { name: "Chats", exact: true });
const allChats = () => sidebar().getByRole("button", { name: /^All chats/ });
const pinnedNames = () =>
  [...document.querySelectorAll("[data-chat-pins] [data-chat-name]")].map((n) => n.textContent);
const listed = () =>
  [...document.querySelectorAll("[role=main] [data-chat-row]")].map(
    (row) => row.querySelector(".truncate")!.textContent!,
  );
const expectListed = (...names: string[]) => expect.poll(() => listed().toSorted()).toEqual(names);
const badge = (element: Element | null | undefined) =>
  element?.querySelector("[data-chat-badge] [aria-hidden]")?.textContent ?? null;
/** What the sidebar's unread dot says to a screen reader, or null with no dot. */
const dot = (element: Element | null | undefined) =>
  element?.querySelector("[data-chat-badge] .sr-only")?.textContent ?? null;
const tabBadge = (name: string) =>
  badge(
    main()
      .getByRole("button", { name: new RegExp("^" + name) })
      .query(),
  );

/**
 * A company of two. The signed-in account, ada, has joined #platform (with a mention of ada),
 * #releases and #old, which leo archived. Leo's #design is open to join.
 */
async function company(resources: AsyncDisposableStack, options: Partial<HubOptions> = {}) {
  const { id: platform } = await commands.companyChat("chats:start");
  resources.defer(() => commands.companyChat("chats:stop"));
  const run = async (who: "call" | "leo", action: ChannelAction) => {
    const reply = await commands.companyChat(`chats:${who}`, action);
    if (!reply.ok) throw Object.assign(new Error(reply.message), { code: reply.code });
    return reply.value;
  };
  const asLeo = (action: ChannelAction) => run("leo", action);
  const asAda = (action: ChannelAction) => run("call", action);
  const create = async (name: string, template: "team" | "private" = "team") =>
    ((await asLeo({ kind: "create", name, purpose: "", template })) as { id: string }).id;
  const releases = await create("releases");
  const design = await create("design");
  const old = await create("old");
  for (const id of [releases, old]) await asAda({ kind: "join", id });
  await asLeo({ kind: "settings", id: old, patch: { archived: true } });
  const hub = await mountHub(resources, {
    call: asAda,
    feed: { boardChannels: { platform: "design" } },
    ...options,
  });
  const find = async (name: string) =>
    decodeConversations(await asAda({ kind: "list" })).items.find(
      (c) => c.kind === "channel" && c.name === name,
    );
  const openChats = async (search = "") => {
    await hub.router.navigate({ href: "/chats" + search });
    await expect.element(main().getByRole("heading", { name: "Chats" })).toBeVisible();
  };
  return { ...hub, asAda, asLeo, create, find, openChats, platform, releases, design, old };
}

it("shows only All chats and the pinned chats in the sidebar, and a tab for the screen", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await expect.element(sidebar().getByText("Chats you pin show here.")).toBeVisible();
  expect(pinnedNames()).toEqual([]);
  await allChats().click();
  await vi.waitFor(() => expect(hub.router.state.location.pathname).toBe("/chats"));
  await vi.waitFor(() =>
    expect(useTabsStore.getState().tabs.at(-1)).toMatchObject({ kind: "page", title: "Chats" }),
  );
  await hub.openChats();
  await main().getByRole("button", { name: "Pin #releases to sidebar" }).click();
  // Two channels besides the default one are joined and one is pinned: exactly that one shows.
  await expect.poll(pinnedNames).toEqual(["releases"]);
  expect(sidebar().getByRole("button").elements()).toHaveLength(2);
  await expect.element(sidebar().getByText("Chats you pin show here.")).not.toBeInTheDocument();
  await main().getByRole("button", { name: "Unpin #releases from sidebar" }).click();
  await expect.poll(pinnedNames).toEqual([]);
});

it("lists joined, unjoined and archived channels on their own tabs", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await hub.openChats();
  // #general is suggested while nothing is pinned, so the list leaves it out.
  await expectListed("platform", "releases");
  await main()
    .getByRole("button", { name: /^Browse/ })
    .click();
  await expectListed("design");
  await main()
    .getByRole("button", { name: /^Archived/ })
    .click();
  await expectListed("old");
  // This role manages every channel, so it may unarchive; Mute and Leave do not apply here.
  await main().getByRole("button", { name: "More actions for #old" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Unarchive channel" })).toBeVisible();
  expect(page.getByRole("menuitem").elements()).toHaveLength(1);
  await page.getByRole("menuitem", { name: "Unarchive channel" }).click();
  await expect.element(main().getByText("Archived chats show here.")).toBeVisible();
});

it("searches the tab by name and offers the tab that has the match", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await hub.openChats();
  const search = main().getByRole("searchbox", { name: "Find a chat by name" });
  await search.fill("releas");
  await expectListed("releases");
  await search.fill("design");
  await expect.element(main().getByText("No joined channel matches “design”.")).toBeVisible();
  await main().getByRole("button", { name: "Show in Browse" }).click();
  await expectListed("design");
});

it("badges All chats for an unpinned mention, in step with Needs you, until it is read", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  const mentioned = async () =>
    (await commands.companyChat("chats:needs")).items.filter((item) => item.kind === "mention");
  await expect.poll(() => dot(allChats().query())).toBe("1 unread in All chats");
  expect(await mentioned()).toHaveLength(1);
  await allChats().click();
  await expect.element(main().getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect.poll(() => tabBadge("Joined")).toBe("1");
  expect([tabBadge("Browse"), tabBadge("Archived")]).toEqual([null, null]);
  await main()
    .getByRole("button", { name: /^platform\b/ })
    .click();
  await expect.element(page.getByRole("textbox", { name: "Channel message" })).toBeVisible();
  // Opening the channel reads it; the relay's next change tells the lists.
  await expect.poll(mentioned).toHaveLength(0);
  await hub.publishFeed();
  await expect.poll(() => dot(allChats().query())).toBeNull();
});

it("keeps a muted channel's mention in Needs you, with no dot on All chats", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await expect.poll(() => dot(allChats().query())).toBe("1 unread in All chats");
  await hub.asAda({
    kind: "notifications",
    id: hub.platform,
    settings: { notify: "nothing", muted: true },
  });
  await hub.publishFeed();
  await expect.poll(() => dot(allChats().query())).toBeNull();
  const needs = await commands.companyChat("chats:needs");
  expect(needs.items.map((item) => item.kind)).toContain("mention");
});

it("suggests the default and board channels until the first pin", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await expect.element(sidebar().getByText("Chats you pin show here.")).toBeVisible();
  await hub.openChats();
  const suggestions = main().getByRole("region", { name: "Suggested to pin" });
  await expect.element(suggestions.getByRole("button", { name: "Pin #general" })).toBeVisible();
  expect(suggestions.getByRole("listitem").elements()).toHaveLength(2);
  await suggestions.getByRole("button", { name: "Join and pin #design" }).click();
  await expect.poll(pinnedNames).toEqual(["design"]);
  await expect.element(suggestions).not.toBeInTheDocument();
  expect((await hub.find("design"))?.me).toMatchObject({ member: true, pin: expect.any(Number) });
  // #general is listed again once it is no longer suggested.
  await expectListed("design", "general", "platform", "releases");
});

it("mutes and leaves from a row as the channel page does, and keeps the level", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await hub.asAda({
    kind: "notifications",
    id: hub.releases,
    settings: { notify: "all", muted: false },
  });
  await hub.asAda({ kind: "pin", id: hub.releases });
  await hub.publishFeed();
  await hub.openChats();
  const menu = async (name: string, item: string) => {
    await main()
      .getByRole("button", { name: `More actions for #${name}` })
      .click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await menu("releases", "Mute");
  await expect
    .poll(async () => (await hub.find("releases"))?.me)
    .toMatchObject({ muted: true, notify: "all" });
  await expect.element(sidebar().getByRole("img", { name: "Muted" })).toBeVisible();
  await main()
    .getByRole("button", { name: /^releases\b/ })
    .click();
  const unmute = page.getByRole("button", { name: /^Unmute/ });
  await expect.element(unmute).toBeVisible();
  // Changing the level keeps the channel muted.
  const level = page.getByRole("combobox", { name: "Channel notifications" });
  await expect.element(level).toHaveValue("all");
  await level.selectOptions("mentions");
  await expect
    .poll(async () => (await hub.find("releases"))?.me)
    .toMatchObject({ muted: true, notify: "mentions" });
  await unmute.click();
  await expect
    .poll(async () => (await hub.find("releases"))?.me)
    .toMatchObject({ muted: false, notify: "mentions" });
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  // The default channel keeps its automatic members.
  await main().getByRole("button", { name: "More actions for #general" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Mute" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Leave channel" }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  // An open channel is left at once, and leaving unpins it.
  await menu("releases", "Leave channel");
  await expect.poll(pinnedNames).toEqual([]);
  expect((await hub.find("releases"))?.me).toMatchObject({ member: false });
  expect((await hub.find("releases"))?.me.pin).toBeUndefined();
});

it("offers no way to leave a channel until the person's own record has arrived", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { meMissing: true });
  await hub.openChats();
  // Pinning ends the suggestions, which list #general instead of the table.
  await main().getByRole("button", { name: "Pin #releases to sidebar" }).click();
  // Whether #general is a channel the person belongs to automatically is not known yet.
  await main().getByRole("button", { name: "More actions for #general" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Mute" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Leave channel" }).elements()).toHaveLength(0);
});

it("asks before leaving a channel that cannot simply be joined again", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  const leads = await hub.create("leads", "private");
  await hub.asLeo({ kind: "addMember", id: leads, member: await personId(hub, "ada") });
  await hub.publishFeed();
  await hub.openChats();
  const leave = async () => {
    await main().getByRole("button", { name: "More actions for #leads" }).click();
    await page.getByRole("menuitem", { name: "Leave channel" }).click();
    return page.getByRole("alertdialog", { name: "Leave #leads?" });
  };
  const first = await leave();
  await expect.element(first.getByText("To come back you need an invitation.")).toBeVisible();
  await first.getByRole("button", { name: "Cancel" }).click();
  await expect.element(first).not.toBeInTheDocument();
  expect(await hub.find("leads")).toBeDefined();
  const second = await leave();
  await second.getByRole("button", { name: "Leave channel" }).click();
  await expect.poll(() => listed()).not.toContain("leads");
});

/** A person's id, from the members of #platform. */
async function personId(hub: Awaited<ReturnType<typeof company>>, login: string) {
  const members = (await hub.asAda({ kind: "members", id: hub.platform })) as {
    items: { id: string; login?: string }[];
  };
  return members.items.find((m) => m.login === login)!.id;
}

it("pins a DM from another machine, offers it no Mute, and pins a focused row by shortcut", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  const dm = (await hub.asAda({
    kind: "dm",
    members: [await personId(hub, "leo")],
  })) as { id: string };
  await hub.openChats("?tab=dms");
  await expectListed("leo");
  expect(
    main()
      .getByRole("button", { name: /^More actions/ })
      .elements(),
  ).toHaveLength(0);
  // Another machine of the same account pins it; this one shows it after the relay's next change.
  await hub.asAda({ kind: "pin", id: dm.id });
  await hub.publishFeed();
  await expect.poll(pinnedNames).toEqual(["leo"]);
  // The thread pin shortcut pins the focused row, on the screen and in the sidebar.
  await hub.openChats();
  const releases = main().getByRole("button", { name: /^releases\b/ });
  await expect.element(releases).toBeVisible();
  (releases.element() as HTMLElement).focus();
  await userEvent.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
  await expect.poll(pinnedNames).toEqual(["leo", "releases"]);
  const row = sidebar().getByRole("button", { name: /^releases\b/ });
  (row.element() as HTMLElement).focus();
  await userEvent.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
  await expect.poll(pinnedNames).toEqual(["leo"]);
});

it("unpins from a pinned row's context menu, opened with the pointer or the keyboard", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  for (const id of [hub.releases, hub.platform]) await hub.asAda({ kind: "pin", id });
  await hub.publishFeed();
  await expect.poll(pinnedNames).toEqual(["releases", "platform"]);
  await userEvent.click(sidebar().getByRole("button", { name: /^releases\b/ }), {
    button: "right",
  });
  await expect.element(page.getByRole("menuitem", { name: "Mute" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Unpin from sidebar" }).click();
  await expect.poll(pinnedNames).toEqual(["platform"]);
  (
    sidebar()
      .getByRole("button", { name: /^platform\b/ })
      .element() as HTMLElement
  ).focus();
  await userEvent.keyboard("{Shift>}{F10}{/Shift}");
  await page.getByRole("menuitem", { name: "Unpin from sidebar" }).click();
  await expect.poll(pinnedNames).toEqual([]);
});

it("offers no pin control to a relay that stores no pins", async () => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { flags: CHAT_FLAGS.filter((flag) => flag !== "pins") });
  await expect.poll(() => dot(allChats().query())).toBe("1 unread in All chats");
  expect(sidebar().getByText("Chats you pin show here.").elements()).toHaveLength(0);
  await hub.openChats();
  await expectListed("general", "platform", "releases");
  expect(
    main()
      .getByRole("button", { name: /to sidebar|from sidebar/ })
      .elements(),
  ).toHaveLength(0);
  expect(main().getByRole("region", { name: "Suggested to pin" }).elements()).toHaveLength(0);
});

it("opens the screen and its dialogs from the command palette", async () => {
  await using resources = new AsyncDisposableStack();
  function Palette() {
    return (
      <ul aria-label="Palette">
        {useBanneretPaletteItems(null).map((item) =>
          item.kind === "action" ? (
            <li key={item.value}>
              <button type="button" onClick={() => void item.run()}>
                {item.title as string}
              </button>
            </li>
          ) : null,
        )}
      </ul>
    );
  }
  const hub = await company(resources, { home: () => <Palette /> });
  await expect.element(page.getByRole("button", { name: "Open chats" })).toBeVisible();
  await page.getByRole("button", { name: "Create channel…" }).click();
  const create = page.getByRole("dialog", { name: "Create channel" });
  await expect.element(create).toBeVisible();
  await create.getByRole("textbox", { name: "Channel name" }).fill("from-palette");
  await create.getByRole("button", { name: "Create channel" }).click();
  await vi.waitFor(() => expect(hub.router.state.location.pathname).toMatch(/^\/channels\//));
  // Going back shows the screen, not the finished dialog.
  hub.router.history.back();
  await vi.waitFor(() => expect(hub.router.state.location.pathname).toBe("/chats"));
  expect(hub.router.state.location.href).toBe("/chats");
  await hub.router.navigate({ href: "/" });
  await page.getByRole("button", { name: "Start DM…" }).click();
  await expect.element(page.getByRole("dialog", { name: "Start DM" })).toBeVisible();
});

it("says it is loading, keeps the last list on a failed read, and shows pins as offline", async () => {
  await using resources = new AsyncDisposableStack();
  const held = Promise.withResolvers<void>();
  const relay = { down: false };
  const hub = await mountHub(resources, {
    call: async (action) => {
      await held.promise;
      if (relay.down) throw new Error("Cannot reach this machine.");
      return answer(world(), action);
    },
  });
  await hub.router.navigate({ href: "/chats" });
  await expect.element(sidebar().getByText("Loading…")).toBeVisible();
  await expect.element(main().getByText("Loading…")).toBeVisible();
  held.resolve();
  await expect.poll(() => pinnedNames().length).toBe(3);
  relay.down = true;
  await hub.publishFeed();
  await expect.element(sidebar().getByRole("alert")).toBeVisible();
  await expect.element(main().getByRole("alert")).toBeVisible();
  expect(sidebar().getByRole("alert").element().textContent).toBe("Couldn't load chats. Retry");
  expect(pinnedNames()).toHaveLength(3);
  expect(listed().length).toBeGreaterThan(0);
  relay.down = false;
  await sidebar().getByRole("button", { name: "Retry" }).click();
  await expect.element(sidebar().getByRole("alert")).not.toBeInTheDocument();
  await main().getByRole("button", { name: "Retry" }).click();
  await expect.element(main().getByRole("alert")).not.toBeInTheDocument();
  await hub.publishFeed({ live: false, since: "2026-12-01T10:00:00Z" });
  await expect.element(sidebar().getByText("Offline. Chats may be out of date.")).toBeVisible();
  expect(document.querySelectorAll("[data-chat-pins] [data-offline]")).toHaveLength(3);
});

it("shows an outside collaborator their channels, and only shared-channel DM recipients", async () => {
  const me = await commands.companyChat("outsideStart");
  await using resources = new AsyncDisposableStack();
  resources.defer(() => commands.companyChat("stop"));
  const hub = await mountHub(resources, {
    me,
    flags: ["channels", "private_channels", "channel_access", "pins", "dms", "group_dms"],
    call: async (action) => {
      const reply = await commands.companyChat("call", action);
      if (!reply.ok) throw new Error(reply.message);
      return reply.value;
    },
  });
  await hub.router.navigate({ href: "/chats" });
  await expect.element(main().getByRole("button", { name: /^launch\b/ })).toBeVisible();
  expect(main().getByRole("button", { name: "Create channel" }).elements()).toHaveLength(0);
  await main().getByRole("button", { name: "Pin #launch to sidebar" }).click();
  await expect.poll(pinnedNames).toEqual(["launch"]);
  await main().getByRole("button", { name: "Start DM" }).click();
  const picker = page.getByRole("dialog", { name: "Start DM" });
  await expect.element(picker.getByRole("radio", { name: "ana" })).toBeVisible();
  expect(picker.getByRole("radio").elements()).toHaveLength(1);
  expect(picker.getByRole("checkbox").elements()).toHaveLength(0);
  expect(hub.rpc).toHaveBeenCalledWith(
    expect.objectContaining({ relayOrigin: ORIGIN }),
    expect.objectContaining({ kind: "members" }),
  );
});

it("draws below 768px with the sidebar closed", async () => {
  await using resources = new AsyncDisposableStack();
  resources.defer(() => page.viewport(1280, 800));
  await page.viewport(390, 760);
  const hub = await mountHub(resources, { call: async (action) => answer(world(), action) });
  await hub.router.navigate({ href: "/chats" });
  await expect.element(main().getByRole("button", { name: /^design\b/ })).toBeVisible();
  await vi.waitFor(() => {
    expectNoPageScroll();
    for (const name of ["Start DM", "Create channel"])
      expectClickable(main().getByRole("button", { name }).element(), name);
    const search = document.querySelector("[data-chats-toolbar] input")!;
    expectUnclipped(search, "the name search");
    expect(search.getBoundingClientRect().width, "room to type a name").toBeGreaterThan(180);
    const more = main().getByRole("button", { name: "More actions for #design" }).element();
    expectUnclipped(more, "a row's menu");
  });
  if (import.meta.env.VITE_LAYOUT_SHOTS)
    await page.screenshot({
      path: "../../../../../.vitest-viewports/chats-below-768px/390x760.png",
    });
  await page.viewport(320, 640);
  const toolbar = document.querySelector("[data-chats-toolbar]")!;
  const archived = main().getByRole("button", { name: /^Archived/ });
  await vi.waitFor(() => {
    expectNoPageScroll();
    for (const tab of toolbar.querySelectorAll("button")) {
      expectInside(tab, toolbar.getBoundingClientRect(), "chat list tab");
      expectClickable(tab, "chat list tab");
    }
  });
  await archived.click();
  await expect
    .element(main().getByRole("button", { name: "Unpin #launch-week from sidebar" }))
    .toBeVisible();
});

// Fixed lists for the screen's states, so every capture shows the same company.
const me = ({ can, ...mine }: Partial<Omit<ChatMe, "can">> & { can?: Partial<ChatMe["can"]> }) => ({
  member: true,
  notify: "mentions" as const,
  muted: false,
  readSeq: 0,
  unread: 0,
  mentions: 0,
  ...mine,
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
type Mine = Parameters<typeof me>[0];
function channel(
  name: string,
  purpose: string,
  mine: Mine = {},
  extra: { archived?: boolean; join?: "open" | "request" | "invite"; defaultChannel?: true } = {},
): ChatConversation {
  const join = extra.join ?? "open";
  return {
    kind: "channel",
    id: "c_" + name,
    name,
    purpose,
    agents: "allowed",
    memberCount: { people: 6, agents: 1 },
    archived: extra.archived ?? false,
    lastSeq: name.length,
    ...(extra.defaultChannel && { defaultChannel: true as const }),
    access: {
      visibility: join === "invite" ? "private" : "public",
      join,
      outsiders: "none",
      post: "everyone",
      replies: "everyone",
      invite: "members",
    },
    managers: [],
    me: me(mine),
  };
}
function direct(login: string, mine: Mine = {}, archived = false): ChatConversation {
  return {
    kind: "dm",
    private: true,
    agentReaders: [],
    id: "c_dm_" + login,
    purpose: "",
    agents: "off",
    memberCount: { people: 2, agents: 0 },
    archived,
    lastSeq: login.length,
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
  };
}

const world = (): ReadonlyArray<ChatConversation> => [
  channel("general", "Everyone in the company", { pin: 1 }, { defaultChannel: true }),
  channel("growth", "The Growth board's channel", { pin: 2, unread: 4, mentions: 1 }),
  direct("priya", { pin: 3, unread: 2 }),
  channel("design", "Screens, mockups and design reviews", { unread: 5, mentions: 2 }),
  channel(
    "incidents",
    "Live incidents and follow-ups",
    { unread: 1, mentions: 1 },
    {
      join: "invite",
    },
  ),
  channel("releases", "What ships and when", { unread: 3 }),
  channel("web-client", "Web and desktop app work"),
  channel("mobile", "iOS and Android", { muted: true }),
  channel("docs", "Help pages and guides"),
  channel("infra", "Hosts, runners and backups"),
  direct("sam", { unread: 1 }),
  channel(
    "launch-week",
    "Plan and run launch week",
    { pin: 4, can: { manage: true } },
    {
      archived: true,
    },
  ),
  channel("old-infra", "The hosts we moved off", {}, { archived: true }),
  direct("kim", {}, true),
];

const directory = (): ReadonlyArray<ChatConversation> => [
  channel(
    "community-help",
    "Questions from people outside the team",
    {
      member: false,
      request: { id: "r_1", createdAt: "2026-12-01T09:00:00Z" },
      can: { request: true },
    },
    { join: "request" },
  ),
  channel("customer-stories", "Feedback worth keeping", { member: false, can: { join: true } }),
  channel(
    "leads",
    "Planning across boards",
    { member: false, can: { request: true } },
    {
      join: "request",
    },
  ),
  channel(
    "payroll",
    "Pay runs",
    { member: false, can: { read: false, manage: true } },
    {
      join: "invite",
    },
  ),
];

function answer(
  conversations: ReadonlyArray<ChatConversation>,
  action: ChannelAction,
  unjoined: ReadonlyArray<ChatConversation> = directory(),
) {
  if (action.kind === "list") return { items: conversations, nextCursor: null };
  if (action.kind === "directory") return { items: unjoined, nextCursor: null };
  return { items: [], nextCursor: null };
}

/** A new member: in #general only, nothing pinned, with their board's channel open to them. */
const newMember = () => [
  channel("general", "Everyone in the company", {}, { defaultChannel: true }),
];
const boardChannel = () => [
  channel("growth", "The Growth board's channel", { member: false, can: { join: true } }),
];

async function layout(
  resources: AsyncDisposableStack,
  search = "",
  options: Partial<HubOptions> = {},
) {
  const hub = await mountHub(resources, {
    call: async (action) => answer(world(), action),
    ...options,
  });
  await hub.router.navigate({ href: "/chats" + search });
  await expect.element(main().getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect.element(page.getByText("Draft release notes").first()).toBeVisible();
  return hub;
}

/** The screen's parts stay inside the window, and only the list scrolls. */
function expectScreen(at: AtViewport) {
  expectNoPageScroll();
  const page_ = document.querySelector("[data-chats-page]")!;
  expectInside(page_, windowRect(), "the Chats screen");
  const toolbar = document.querySelector("[data-chats-toolbar]")!;
  const search = toolbar.querySelector("input")!;
  expectNoOverlap({ "the tabs": toolbar.firstElementChild!, "the name search": search });
  expect(search.getBoundingClientRect().width, "room to type a name").toBeGreaterThan(140);
  // The tabs and the search share one line, also in the narrowest window.
  expect(toolbar.getBoundingClientRect().height, "one toolbar row at " + at.id).toBeLessThan(48);
  expectReadableLines(page_, "the Chats screen");
}

/** How many thread rows the sidebar's thread list shows in full. */
function threadRows() {
  const view = document
    .querySelector('[data-slot="sidebar-content"]')!
    .parentElement!.getBoundingClientRect();
  return [...document.querySelectorAll('[data-slot="sidebar-content"] [data-sidebar-row]')].filter(
    (row) => {
      const box = row.getBoundingClientRect();
      return box.height > 0 && box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
    },
  ).length;
}

forEachViewport("Joined with pins and badges", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources);
  await expect.element(main().getByRole("button", { name: /^design\b/ })).toBeVisible();
  await vi.waitFor(() => {
    expectScreen(at);
    for (const name of ["Start DM", "Create channel"])
      expectClickable(main().getByRole("button", { name }).element(), name);
    expectClickable(allChats().element(), "All chats");
    expect(pinnedNames()).toEqual(["general", "growth", "priya"]);
    const rows = [...document.querySelectorAll("[role=main] [data-chat-row]")].slice(0, 5);
    expectNoOverlap(numbered("chat row", rows));
  });
  // An archived pin is not in the sidebar; All chats counts the unpinned: 2 + 1 mentions and 1 DM.
  expect(dot(allChats().element())).toBe("4 unread in All chats");
  expect([tabBadge("Joined"), tabBadge("DMs"), tabBadge("Archived")]).toEqual(["3", "1", null]);
  await at.screenshot();
});

forEachViewport("a new member's suggestions", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "", {
    call: async (action) => answer(newMember(), action, boardChannel()),
    feed: { boardChannels: { growth: "growth" } },
  });
  const suggestions = main().getByRole("region", { name: "Suggested to pin" });
  await expect.element(suggestions.getByRole("button", { name: "Pin #general" })).toBeVisible();
  await expect.element(sidebar().getByText("Chats you pin show here.")).toBeVisible();
  await vi.waitFor(() => {
    expectScreen(at);
    expectClickable(
      suggestions.getByRole("button", { name: "Join and pin #growth" }).element(),
      "Join and pin",
    );
  });
  await at.screenshot();
});

const tenPins = () =>
  world().map((chat, index) =>
    index < 11 && !chat.archived ? { ...chat, me: { ...chat.me, pin: index + 1 } } : chat,
  );

// A relay admin has the longest company list, so the least room is left.
forEachViewport("many pins leave the thread list room", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "", {
    relayAdmin: true,
    compactThreads: true,
    call: async (action) => answer(tenPins(), action),
  });
  await expect.poll(() => pinnedNames().length).toBe(11);
  await vi.waitFor(() => {
    expectScreen(at);
    // Four one-line rows (a project row and three threads), whatever the pins want.
    expect(threadRows(), "full thread rows at " + at.id).toBeGreaterThanOrEqual(4);
    const pins = document.querySelector("[data-chat-pins]")!.getBoundingClientRect();
    // The pin list keeps two rows and a sliver of the third.
    expect(pins.height, "two pin rows and a sliver").toBeGreaterThanOrEqual(87);
    // Where the window is too short for that, the company group scrolls instead. Either way the
    // visible area ends in the middle of a chat row, so the list visibly goes on. Under the Company
    // header the shortest window ends on All chats, with the pins just below.
    const edge = Math.min(
      document
        .querySelector("[data-chat-pins] [data-slot=scroll-area-viewport]")!
        .getBoundingClientRect().bottom,
      document.querySelector("[data-banneret-company]")!.getBoundingClientRect().bottom,
    );
    const rows = [...document.querySelectorAll("[data-chat-sidebar] li")].map((n) =>
      n.getBoundingClientRect(),
    );
    expect(
      rows.some((row) => row.top < edge && row.bottom > edge),
      "a chat row is cut at the bottom of the visible area at " + at.id,
    ).toBe(true);
    expect(pins.height, "pins stop at 24rem").toBeLessThanOrEqual(385);
    const footer = document.querySelector('[data-slot="sidebar-footer"]')!;
    expectInside(footer, windowRect(), "the sidebar footer");
  });
  await at.screenshot();
  // Scrolled to its foot, the company group shows the pin list at every size.
  const company = document.querySelector("[data-banneret-company]")!;
  const scroller = company.querySelector("[data-slot=scroll-area-viewport]")!;
  scroller.scrollTop = scroller.scrollHeight;
  await vi.waitFor(() =>
    expectInside(
      document.querySelector("[data-chat-pins]")!,
      company.getBoundingClientRect(),
      "the pin list",
    ),
  );
});

forEachViewport("many pins with two-line thread cards", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "", { call: async (action) => answer(tenPins(), action) });
  await expect.poll(() => pinnedNames().length).toBe(11);
  await vi.waitFor(() => {
    expectScreen(at);
    const content = document.querySelector('[data-slot="sidebar-content"]')!.parentElement!;
    // 9.5rem: four one-line rows, or two of the default two-line cards.
    expect(content.getBoundingClientRect().height).toBeGreaterThanOrEqual(151);
  });
  await at.screenshot();
});

forEachViewport("Browse offers each channel's way in", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "?tab=browse");
  await expect
    .element(main().getByRole("button", { name: "Join #customer-stories" }))
    .toBeVisible();
  await expect.element(main().getByText("Requested", { exact: true })).toBeVisible();
  await expect.element(main().getByText("Invite only", { exact: true })).toBeVisible();
  await main().getByRole("button", { name: "Ask to join" }).click();
  const ask = page.getByRole("dialog", { name: "Ask to join #leads" });
  await expect.element(ask).toBeVisible();
  await vi.waitFor(() => {
    expectScreen(at);
    expectInside(ask.element(), windowRect(), "the request note");
    expectClickable(ask.getByRole("button", { name: "Send request" }).element(), "Send request");
  });
  await at.screenshot();
});

forEachViewport("Archived keeps the pin and the managers' menu", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "?tab=archived");
  // The archived pin can still be removed here.
  await expect
    .element(main().getByRole("button", { name: "Unpin #launch-week from sidebar" }))
    .toBeVisible();
  await main().getByRole("button", { name: "More actions for #launch-week" }).click();
  const item = page.getByRole("menuitem", { name: "Unarchive channel" });
  await expect.element(item).toBeVisible();
  await vi.waitFor(() => {
    expectScreen(at);
    expectClickable(item.element(), "Unarchive channel");
  });
  await at.screenshot();
});

forEachViewport("the DMs tab when it is empty", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "?tab=dms", {
    call: async (action) => answer(newMember(), action, []),
  });
  await expect.element(main().getByText("No direct messages yet.")).toBeVisible();
  await vi.waitFor(() => expectScreen(at));
  await at.screenshot();
});

forEachViewport("the Create channel dialog", async (at) => {
  await using resources = new AsyncDisposableStack();
  const hub = await layout(resources);
  await hub.router.navigate({ href: "/chats?new=channel" });
  const dialog = page.getByRole("dialog", { name: "Create channel" });
  await expect.element(dialog).toBeVisible();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(dialog.element(), windowRect(), "the dialog");
    expectClickable(dialog.getByRole("button", { name: "Cancel" }).element(), "Cancel");
  });
  await at.screenshot();
});

forEachViewport("the question before leaving an invite-only channel", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources);
  await main().getByRole("button", { name: "More actions for #incidents" }).click();
  await page.getByRole("menuitem", { name: "Leave channel" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Leave #incidents?" });
  await expect.element(dialog).toBeVisible();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(dialog.element(), windowRect(), "the question");
    expectClickable(dialog.getByRole("button", { name: "Leave channel" }).element(), "Leave");
  });
  await at.screenshot();
});

forEachViewport("an outside collaborator's Chats screen", async (at) => {
  await using resources = new AsyncDisposableStack();
  const shared = [
    channel("launch", "The launch, with our partners", { pin: 1, unread: 2 }, { join: "invite" }),
    channel("partner-help", "Help for partner teams", { unread: 1, mentions: 1 }),
  ];
  await layout(resources, "", {
    me: {
      ...companyAdmin,
      login: "rosa-dev",
      role: { id: "outside", name: "Outside collaborator" },
      admission: "outside",
      permissions: ["dm.start:shared_channel"],
    },
    flags: ["channels", "private_channels", "channel_access", "join_requests", "pins", "dms"],
    call: async (action) => answer(shared, action, []),
  });
  await expect.element(main().getByRole("button", { name: /^partner-help\b/ })).toBeVisible();
  expect(main().getByRole("button", { name: "Create channel" }).elements()).toHaveLength(0);
  await act(async () => {});
  await vi.waitFor(() => expectScreen(at));
  await at.screenshot();
});

forEachViewport("a muted channel's header", async (at) => {
  await using resources = new AsyncDisposableStack();
  const hub = await layout(resources);
  await hub.router.navigate({ href: "/channels/c_mobile" });
  const unmute = page.getByRole("button", { name: /^Unmute/ });
  await expect.element(unmute).toBeVisible();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectClickable(unmute.element(), "Unmute");
    const level = page.getByRole("combobox", { name: "Channel notifications" }).element();
    const gap = unmute.element().getBoundingClientRect().left - level.getBoundingClientRect().right;
    expect(gap, "Unmute sits beside the level").toBeGreaterThanOrEqual(0);
    expect(gap, "Unmute sits beside the level").toBeLessThan(16);
    expectClickable(
      page.getByRole("button", { name: "Chats", exact: true }).element(),
      "the way back to Chats",
    );
  });
  await at.screenshot();
});

forEachViewport("the Start DM dialog", async (at) => {
  await using resources = new AsyncDisposableStack();
  const hub = await layout(resources, "", {
    feed: {
      team: {
        value: {
          people: ["lee", "marta", "noor", "priya", "sam"].map((login) => ({
            id: "p_" + login,
            login,
            role: { id: "staff", name: "Staff" },
            admission: "member" as const,
            machines: [],
            sessions: [],
          })),
        },
        fetchedAt: null,
      },
    },
  });
  await hub.router.navigate({ href: "/chats?new=dm" });
  const dialog = page.getByRole("dialog", { name: "Start DM" });
  await dialog.getByRole("checkbox", { name: "lee" }).click();
  await dialog.getByRole("checkbox", { name: "noor" }).click();
  await expect.element(dialog.getByText("2 chosen")).toBeVisible();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectInside(dialog.element(), windowRect(), "the dialog");
    expectClickable(
      dialog.getByRole("button", { name: "Open conversation" }).element(),
      "Open conversation",
    );
  });
  await at.screenshot();
});

forEachViewport("agents in company chat in Settings", async (at) => {
  await using resources = new AsyncDisposableStack();
  const settings = {
    agentsReadMyDms: false,
    agentWakeDefault: "owner",
    agentsPaused: false,
    preferencesEditable: true,
    agentAsks: {
      default: "approve",
      auto: [],
      maxTokens: 200000,
      maxSeconds: 900,
      autoDecision: "relay",
    },
  };
  await mountHub(resources, {
    flags: [
      ...CHAT_FLAGS,
      "agent_owner_dm_read",
      "agent_asks",
      "handoffs",
      "agent_ask_policy_patch",
    ],
    call: async (action) => (action.kind === "dmSettings" ? settings : answer(world(), action)),
    home: () => (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <WorkspacePageContainer width="readable">
            <AgentWakeSetting />
          </WorkspacePageContainer>
        </div>
      </SidebarInset>
    ),
  });
  const read = page.getByRole("switch", { name: "My agents can read my DMs" });
  await expect.element(read).toBeEnabled();
  await vi.waitFor(() => {
    expectNoPageScroll();
    expectClickable(read.element(), "the DM switch");
    expectReadableLines(document.querySelector("#agent-chat")!, "agents in company chat");
  });
  await at.screenshot();
});

/**
 * The gap between the company section's last row and what follows it: the thread list's header.
 * The section takes its rows' height and reserves none for more pins.
 */
function companyGap() {
  const company = document.querySelector("[data-banneret-company]")!;
  const rows = [...company.querySelectorAll("[data-slot=sidebar-menu-button]")];
  const last = rows.at(-1)!.getBoundingClientRect();
  const next = company.nextElementSibling!.getBoundingClientRect();
  return next.top - last.bottom;
}

forEachViewport("one pin leaves no gap above the thread list", async (at) => {
  await using resources = new AsyncDisposableStack();
  await layout(resources, "", {
    call: async (action) =>
      answer(
        [
          channel("general", "Everyone in the company", { pin: 1 }, { defaultChannel: true }),
          channel("design", "Screens, mockups and design reviews", { unread: 5 }),
        ],
        action,
      ),
  });
  await expect.poll(pinnedNames).toEqual(["general"]);
  await vi.waitFor(() => {
    expectNoPageScroll();
    expect(companyGap(), "space between # general and the thread list at " + at.id).toBeLessThan(
      12,
    );
  });
  await at.screenshot();
});
