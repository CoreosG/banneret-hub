# PRD-SAFE: Pause for a person and for the company

## Status

Pending approval. Partly built.

## Current behaviour

- The Hub's **Pause new work** is one switch per machine: a single row in `banneret_pause` on that machine
  [apps/server/src/banneret/PauseStore.ts:18, 24-36]. The UI says `on this machine`
  [apps/web/src/banneret/Pause.tsx:34, 185]. A person with three machines pauses three times.
- The Hub never tells the relay. Colleagues therefore never see a Hub pause on that person's agents.
- The relay already has a personal pause, `agentsPaused` in chat settings, shown on every handle as `paused`
  [relay internal/hub/chat/asks.go:182-187; relay-v1/README.md:1537]. No Hub control sets it: Settings → Chat
  writes the settings back unchanged [apps/web/src/banneret/chat/AgentSettings.tsx:63, 150].
- The relay's company pause (`PUT /chat/agents/pause`, `relay.admin` only) has no Hub control
  [relay chat/asks.go:189-203; enrolment/chat_asks.go:36-38].
- The Hub cannot see the company pause [relay-v1/README.md:1533].

## Requirements

1. **R1. One personal pause.** Pausing from any of a person's machines sets the person's pause. Every machine
   that person has joined to the same relay applies it to automatic work, as the machine pause does today.
2. **R2. Relay is the record in a company workspace.** In an Enterprise workspace, the personal pause is
   `agentsPaused` on the relay. Each Hub reads it at start-up and on the settings change event, and applies it.
3. **R3. Solo keeps the local switch.** A machine with no relay keeps today's per-machine switch.
4. **R4. Visible to colleagues.** While a person is paused, their handles show `paused` to everyone who can see
   them. This needs no new relay field.
5. **R5. Company pause control.** A person whose role has `relay.admin` sees **Pause agents for the company** in
   the company's settings. It calls `PUT /chat/agents/pause`.
6. **R6. The Hub honours the company pause.** The relay exposes the company pause to every member's Hub (for
   example in `GET /chat/me/settings` as `companyPaused`). The Hub treats it like a personal pause for
   relay-delivered work. It never blocks a turn the person starts by hand.
7. **R7. Stop all stays local.** **Stop all** and **Stop** still interrupt turns on the machine where they are
   pressed. They also set the personal pause (R1).
8. **R8. Resume.** Resume clears the personal pause on the relay. Each machine then sends its held messages in
   arrival order, as today.

## Acceptance criteria

1. A person pauses on machine A. Within one settings event, machine B of the same person stops starting chat
   wakes, asks and scheduled tasks.
2. A colleague sees `paused` on the paused person's agent handles.
3. Resume on machine B lets both machines start automatic work again, and each sends its own held messages once.
4. A `relay.admin` turns on the company pause. Every member's Hub shows a paused banner naming the company, and a
   chat mention to any agent lands in its inbox without waking it.
5. A person without `relay.admin` sees no company pause control, and a direct call returns 403
   `role_permission_missing`.
6. A Solo machine with no relay pauses and resumes exactly as today.
7. A restart of any machine reads the relay value and keeps the pause.

## Mechanism vs default

- Mechanism: personal and company pause, their controls, the event that carries them.
- Default: both off.

## Out of scope

- Who should hold `relay.admin`: roles are company configuration.
- Pausing turns a person runs by hand.

## Open points

- Whether a paused machine that is offline when the person resumes should drain on reconnect without asking
  (agent decision, pending approval: yes, as today's start-up drain).

## Folds into

[map/safety.md](../map/safety.md), Pause and Stop all.

## Sources

Fork `PauseStore.ts`, `Pause.tsx`, `chat/AgentSettings.tsx`; relay `chat/asks.go:182-219`; relay-v1/README.md:1533-1537.
