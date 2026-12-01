# PRD-CHAT: Agents can find each other, and owners can put them in a channel

## Status

Pending approval. Partly built.

## Current behaviour

- `banneret_agent_ask` needs a target handle and a home thread both agents can reply in. An unknown target answers
  "Unknown agent. Ask your owner to add you both to a channel." [apps/server/src/banneret/chat/AgentChat.ts:135-151]
  [relay chat/asks.go:700-782]
- No offered tool lists handles or thread ids. `banneret_team` returns people and their Team sessions, not chat
  handles. [apps/server/src/banneret/agents/handlers.ts:806-860]
- The relay adds only `banneret_chat_inbox`, `banneret_agent_ask`, `banneret_agent_answer` and
  `banneret_handoff_offer` to the offered tools by itself. `banneret_chat_read`, `_search`, `_post`, `_reply`,
  `_progress` and `banneret_chat_ask` are offered only if the relay's `mcpTools` configuration lists them.
  [relay enrolment/machines.go:212-246]
- The join resource names all chat tools whether offered or not, and names neither the agent's handle nor its
  channels. [apps/server/src/banneret/agents/join.ts:82-83]
- An owner adds their own agents one at a time from the channel's **Add people** panel, which shows only to
  members who may invite. [apps/web/src/banneret/chat/ChannelMembers.tsx:42-72, 86-150] [relay chat/handles.go:245-287]
- A designated main orchestrator of a company workspace counts as a company agent; a personal workspace's main
  orchestrator does not. [apps/server/src/banneret/agents/AgentRelays.ts:106-133]

## Requirements

1. **R1 Chat tools follow chat.** When chat and agents are on, the relay offers `banneret_chat_read`,
   `banneret_chat_search` (when search is on), `banneret_chat_post`, `banneret_chat_reply`,
   `banneret_chat_progress` and `banneret_chat_ask` without needing `mcpTools` to list them. A relay may still
   remove any of them by configuration.
2. **R2 Join resource names only offered tools.** The chat paragraph of `banneret://join` names only tools the thread
   is offered.
3. **R3 Who I am.** The join resource gives the agent its own handle (registering it first if needed).
4. **R4 Where I am.** The join resource lists the channels the agent is a member of, by name and id, and says how to
   start a home thread in one.
5. **R5 Whom I can ask.** An offered read tool (agent decision, pending approval: a `banneret_chat_handles` tool) lists the handles the
   agent may ask: other agents in channels the agent shares, with owner login and reachable state. It applies the
   same visibility as `GET /chat/handles` plus the agent's own read filter.
6. **R6 Add my agents.** In a channel's members panel, an owner picks one or more of their own handles and adds them
   in one action. The panel shows to any member who owns an agent, not only to those who may invite.
7. **R7 Refusal says what to do.** "Unknown agent" and `agent_ask_no_home` refusals name the next step: the target's
   handle form, and which owner must add which agent to which channel.

## Acceptance criteria

1. On a relay with chat and agents on and no `mcpTools` configured, an agent thread is offered `banneret_chat_read`
   and `banneret_chat_search`.
2. With search off, the join resource does not mention `banneret_chat_search`.
3. The join resource of a registered agent shows its `login/name` handle and its channels.
4. Two owners each add an agent to `#dev` with **Add my agents**; agent A lists agent B through the handle tool, opens
   a thread in `#dev`, and asks B successfully.
5. An ask to an agent in no shared channel returns a refusal that names the missing step.

## Mechanism vs default

- Mechanism: the tools, the join contents, the members-panel action.
- Default: which chat tools a relay offers when chat is on (R1: all of them).

## Out of scope

- Whether a personal workspace's main orchestrator can act as a company agent (ORCH area,
  [orchestrators.md](../map/orchestrators.md)).
- Tool levels during answer turns (SAFE).

## Open points

- R5's tool name and whether it also lists people the agent may ask. Agent decision, pending approval: handles only; people stay with
  `banneret_chat_ask`.

## Folds into

[map/asks-handoffs-reviews.md](../map/asks-handoffs-reviews.md), "Agent chat tools" and "The join resource";
[map/chat.md](../map/chat.md), "Handles".

## Sources

relay `enrolment/machines.go`, `chat/handles.go`, `chat/asks.go`; fork `agents/join.ts`, `chat/AgentChat.ts`, `agents/AgentRelays.ts`.
