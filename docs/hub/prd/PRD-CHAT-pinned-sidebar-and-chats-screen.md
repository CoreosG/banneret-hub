# PRD-CHAT: Pinned chats in the sidebar, everything else on a Chats screen

## Status

Pending approval. Partly built.

## Current behaviour

- Partly built: mute, leave, browse, archive and mention items ship; pins and the Chats screen do not.
- The sidebar lists every channel the person can see, joined or not, with a **Browse channels** button, a create
  button and a **Show archived channels** toggle, then every DM with a start-DM button.
  [apps/web/src/banneret/chat/ChannelRows.tsx:93-296]
- The relay's conversation list includes unjoined public channels. [relay-v1/README.md:997]
- Per-person channel preferences store only notification level and mute. [relay chat/store.go:137]
- Leaving a channel, muting it and the directory of unjoined channels exist. [relay chat/conversations.go:380-462]
  [relay chat/dms.go:86-104] [relay chat/conversations.go:107-135]
- An unread mention in any channel already makes a `mention` Needs item. [relay chat/inbox.go:16-27]

## Requirements

1. **R1 Pins.** Each person can pin and unpin a channel or a DM. A pin is a per-person preference.
2. **R2 Sidebar.** The sidebar's chat section shows only the person's pinned channels and DMs, each with its unread
   and mention badges, plus one **All chats** row. It shows no Browse, create or archived rows.
3. **R3 Chats screen.** **All chats** opens a Chats screen with four tabs: **Joined**, **Browse** (channels the
   person can see but has not joined), **DMs** and **Archived**. It has a search box over names, **Create channel**
   and **Start DM**.
4. **R4 Row actions.** Each row offers **Pin to sidebar** (or Unpin), **Leave** (channels the person may leave) and
   **Mute**. The Browse tab offers **Join** or **Ask to join** as the channel allows.
5. **R5 Nothing missed.** A new mention in an unpinned conversation shows in Needs you (as today) and as a badge on
   the **All chats** row.
6. **R6 No default pins.** A new member starts with no pins: the sidebar shows only the channels and direct
   messages the person adds. The Chats screen may suggest channels to pin (each default channel, and the channel
   mapped to the person's board); nothing is pinned until the person pins it (agent decision, pending approval,
   for the suggestions).
7. **R7 Layout.** The Chats screen follows the Hub layout rules: one screen, panels scroll internally.
   See [ui-layout.md](../map/ui-layout.md).

## Acceptance criteria

1. With two channels joined and one pinned, the sidebar shows exactly the pinned one and **All chats**.
2. Pinning a DM on one machine shows it pinned on the person's other machines after a refresh.
3. The Browse tab lists a public channel the person has not joined and none they have joined.
4. An archived channel appears only on the Archived tab.
5. A mention in an unpinned channel raises a Needs-you item and a badge on **All chats**; reading it clears both.
6. A new member's sidebar shows no pinned chats. The Chats screen suggests the default channels, and their board's
   channel when the board maps one; pinning a suggestion adds it to the sidebar.
7. Leave and Mute on a row change membership and notification level exactly as the channel settings do today.

## Mechanism vs default

- Mechanism: pins per person; the Chats screen; the All-chats badge.
- Default: no channel starts pinned (R6). The shipped default template sets which channels the Chats screen
  suggests (the relay's default channels plus the person's board channel); it is enabled out of the box and a
  company may replace it or switch it off.

## Out of scope

- The Needs-you page itself.
- Changing channel access rules.

## Open points

- Where pins are stored. Agent decision, pending approval: on the relay, beside the notification preference, so they follow the
  person across machines. A pin records a choice the person made, not their activity.
- How "the board's channel" is chosen for a person on several boards. Agent decision, pending approval: every mapped channel of the
  boards they are assigned to.

## Folds into

[map/chat.md](../map/chat.md), "Read state, unread and notifications" and "Interactions".

## Sources

relay `chat/store.go`, `chat/inbox.go`, `chat/conversations.go`; fork `apps/web/src/banneret/chat/ChannelRows.tsx`; relay-v1/README.md:997, 1031-1040.
