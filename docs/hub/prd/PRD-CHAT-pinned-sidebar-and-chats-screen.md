# PRD-CHAT: Pinned chats in the sidebar, everything else on a Chats screen

## Status

Approved PRD · 2026-12-01. Built in the Hub; the relay does not store pins yet (R9).

## Current behaviour

- Built in the Hub: pins, the sidebar's **All chats** row and pinned rows, the Chats screen, mute, leave, browse,
  archive and the badges. [map/chat.md](../map/chat.md) describes them.
- The Hub offers no pin control to a relay that does not send the chat flag `pins`, and the sidebar then holds
  **All chats** alone.
- Not built: the relay stores no pins. Its per-person channel preferences hold only the notification level and mute,
  and it refuses notification settings for a DM. [relay chat/store.go:137] [relay chat/dms.go:86-104]
- An unread mention in any channel, muted or not, makes a `mention` Needs item. Muting stops only the live alert.
  [relay chat/inbox.go:16-27, 176-181]

## Requirements

1. **R1 Pins.** Each person can pin and unpin a channel or a DM. A pin is a per-person preference.
2. **R2 Sidebar.** The sidebar's chat section shows only the person's pinned channels and DMs, each with its unread
   and mention badges, plus one **All chats** row. It shows no Browse, create or archived rows.
3. **R3 Chats screen.** **All chats** opens a Chats screen with four tabs: **Joined**, **Browse** (channels the
   person can see but has not joined), **DMs** and **Archived**. It has a search box over names, **Create channel**
   and **Start DM**.
4. **R4 Row actions.** Each row offers **Pin to sidebar** (or Unpin), **Leave** (channels the person may leave) and
   **Mute** (joined channels only: a DM always notifies). The Browse tab offers **Join** or **Ask to join** as the
   channel allows.
5. **R5 Nothing missed.** A new mention in an unpinned conversation shows in Needs you (as today) and as a badge on
   the **All chats** row.
6. **R6 No default pins.** A new member starts with no pins: the sidebar shows only the channels and direct
   messages the person adds. The Chats screen may suggest channels to pin (each default channel, and the channel
   mapped to the person's board); nothing is pinned until the person pins it.
7. **R7 Layout.** The Chats screen follows the Hub layout rules: one screen, panels scroll internally.
   See [ui-layout.md](../map/ui-layout.md).
8. **R8 Settings.** The DM and agent settings that sat at the foot of the sidebar are in Settings → Chat. The
   sidebar holds no settings.
9. **R9 Relay.** The relay stores each person's pins beside their notification preference and sends them as
   `me.pin`, with the chat flag `pins` and the calls in [relay-v1/README.md](../../banneret/relay-v1/README.md),
   "Pinned conversations". It may send `chat.pinSuggestions`. Until it does, R1 and R6 are not live.

## Acceptance criteria

1. With two channels joined and one pinned, the sidebar shows exactly the pinned one and **All chats**.
2. Pinning a DM on one machine shows it pinned on the person's other machines after a refresh.
3. The Browse tab lists a public channel the person has not joined and none they have joined.
4. An archived channel appears only on the Archived tab.
5. A mention in an unpinned channel raises a Needs-you item and a badge on **All chats**; reading it clears both.
6. A new member's sidebar shows no pinned chats. The Chats screen suggests the default channels, and their board's
   channel when the board maps one; pinning a suggestion adds it to the sidebar.
7. Leave and Mute on a row change membership and the `muted` flag exactly as the channel page does. Mute keeps the
   notification level, and a level change on the channel page keeps `muted`.
8. The sidebar holds no settings, and Settings → Chat holds the DM and agent settings.

## Mechanism vs default

- Mechanism: pins per person; the Chats screen; the All-chats badge.
- Default: no channel starts pinned (R6). The shipped default template sets which channels the Chats screen
  suggests (the relay's default channels plus the person's board channel); it is enabled out of the box and a
  company may replace it or switch it off.

## Out of scope

- The Needs-you page itself.
- Changing channel access rules.

## Settled points

- Pins are stored on the relay, beside the notification preference, so they follow the person across machines.
  A pin records a choice the person made, not their activity.
- For a person on several boards, "the board's channel" means every mapped channel of the boards they are
  assigned to. The Hub reads "assigned to" as the boards the relay shows the person's role, which is what the
  relay's `chat.boards` already lists for them.
- A pin holds an order (the order pinned) and no time. Pins keep that order; there is no drag to reorder.
- A pin needs membership. Leaving, removal and a lost admission end it, and joining again does not bring it back.
  An archived chat keeps its pin and leaves the sidebar; it cannot be newly pinned, and its pin can be removed.
- Mute is for joined channels. It sets `muted` and keeps the notification level. A mention in a muted channel still
  raises a Needs item and still counts on the badges; the relay's inbox query does not read `muted`.
- Leave is hidden where the relay refuses it (DMs, archived channels, a default channel for its automatic members,
  the last channel manager) and asks first when the person could not simply join again.
- The **All chats** badge adds the unread mentions of channels, and every unread message of DMs, that the sidebar
  does not show. Each tab shows its share, so the tabs add up to it. A mention in a reply thread is not in the
  relay's counts, so it raises a Needs item but not the badge.
- Suggestions show only while the person has no pin, only for channels they are in, may join or may ask to join,
  and the screen has no way to dismiss them. The company's default template may replace the list or turn it off
  through `chat.pinSuggestions`.
- One badge per row: `@n` for mentions, else the unread count. An unread DM's count is blue.
- At 900 × 700 the thread list keeps four one-line rows, and the pinned list takes the height left, up to 24 rem.

## Open points

None.

## Folds into

[map/chat.md](../map/chat.md), "Read state, unread and notifications" and "Interactions". The map holds the Hub's
behaviour now; this PRD stays until the relay stores pins (R9).

## Sources

relay `chat/store.go`, `chat/inbox.go`, `chat/conversations.go`; fork `apps/web/src/banneret/chat/ChannelRows.tsx`, `ChatsPage.tsx`, `chats.logic.ts`; relay-v1/README.md:1014, 1048-1057, 1128-1157.
