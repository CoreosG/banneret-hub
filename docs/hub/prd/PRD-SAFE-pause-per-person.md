# PRD-SAFE: Pause for a person and for the company

## Status

Approved PRD · 2026-12-01. Partly built. The Hub service and relay-v1 contract cover pause admission and
resume, and the company UI (R5, and the member's banner) is built. Deployment of the relay contract is pending.

## Current behaviour

The [safety map](../map/safety.md#pause-and-stop-all) describes the Hub service and which controls use it.

## Requirements

1. **R1. One personal pause.** Pausing from any of a person's machines sets the person's pause. Every machine
   that person has joined to the same relay applies it to automatic work, as the machine pause does today.
2. **R2. Relay is the record in a company workspace.** In an Enterprise workspace, the relay stores the
   personal pause. Each Hub reads it before admitting automatic work and on pause invalidation.
3. **R3. Personal and Solo keep the local switch.** These workspaces use the machine switch whether or
   not the machine has links or is enrolled in a company.
4. **R4. Visible to colleagues.** While a person is paused, their handles show `paused` to everyone who can see
   them. This needs no new relay field.
5. **R5. Company pause control.** A person whose role has `relay.admin` sees **Pause agents for the company** in
   the company's settings and can change the company pause.
6. **R6. The Hub honours the company pause.** The relay exposes the company pause to every member's Hub.
   The Hub treats it like a personal pause for relay-delivered work. It never blocks a turn the person
   starts by hand.
7. **R7. Stop all stays local.** **Stop all** and **Stop** still interrupt turns on the machine where they are
   pressed. They also set the personal pause (R1).
8. **R8. Resume.** Resume clears the personal pause on the relay. Each machine then sends its held messages in
   arrival order, as today.
9. **R9. A run that ignores Stop is force stopped.** After **Stop** or **Stop all**, a run still going when the
   grace period ends is force stopped, and the Hub reports which runs were. Resume during the grace period
   cancels it. Threads get no force-stop tool. Built. Owner decision, 2026-12-10.

## Acceptance criteria

1. A person pauses on machine A. Within one settings event, machine B of the same person stops starting chat
   wakes, asks and scheduled tasks in the company workspace.
2. A colleague sees `paused` on the paused person's agent handles.
3. Resume on machine B lets both machines start automatic work again, and each sends its own held messages once.
4. A `relay.admin` turns on the company pause. Every member's Hub shows a paused banner naming the company, and a
   chat mention to any agent lands in its inbox without waking it.
5. A person without `relay.admin` sees no company pause control, and a direct call returns 403
   `role_permission_missing`.
6. In Personal and Solo, Pause and Resume work through the machine switch. Joining a company or linking a
   machine keeps these controls local. Personal automatic work can start while an enrolled company is
   paused or unreachable. The unsupported-relay message appears only in the affected company.
7. A restart of any machine reads the relay value and keeps the pause.
8. A run that ends on Stop is left alone. A run that ignores Stop is force stopped 30 seconds later and appears
   in the pause status. Resume within those 30 seconds leaves it running.

## Mechanism vs default

- Mechanism: personal and company pause, their controls, the event that carries them.
- Default: both off.

## Out of scope

- Who should hold `relay.admin`: roles are company configuration.
- Pausing turns a person runs by hand.

## Settled points

- A paused machine that is offline when the person resumes drains on reconnect without asking, as today's start-up
  drain does.

## Agent decision

Signed capabilities advertise the optional pause resource with `pauseResource: true`. The Hub uses
`GET /chat/pause` and separate atomic writes at `PUT /chat/pause/personal` and
`PUT /chat/pause/company`. The published ChatSettings GET/PUT shape remains fixed. Pause actions
in a company workspace require advertised support. The company controls explain when it is absent. This prevents a pause action
from overwriting a concurrent change to chat permissions.

**Pause all my agents** in the thread title menu uses the same personal switch as Settings so one
setting covers the person's automatic work across machines joined to the company. In Personal and Solo
it uses the machine switch. **Your agents are paused** identifies that scope in the chip and notice.

An unreadable saved join or a failed pause read holds automatic company work until recovery.
Personal and Solo starts depend on the machine switch. The Hub
shows where it is waiting and offers local interruption. An inbox read leaves asks on the relay
until admission is known. Each held delivery records its originating relay. It can dispatch only
to that relay, waits when the destination is unresolved and is discarded with a visible reason
when the destination changes.

Agent decision, pending review: the grace period is one fixed 30 seconds, twice the 15 seconds the Hub waits
for a provider to confirm an interrupt, with no setting.

Agent decision, pending review: any Resume on this machine cancels every pending force stop. A company resume
does not, because the person's own pause from Stop is still on.

Agent decision, pending review: force-stopped runs are reported in the pause status and the server log, with no
new UI.

Agent decision, pending review: the paused-company banner shows to admins too, since their automatic work
waits as well.

## Folds into

[map/safety.md](../map/safety.md), Pause and Stop all.

## Sources

Fork `PauseStore.ts`, `Pause.tsx`, `chat/AgentSettings.tsx`; relay `chat/asks.go:182-219`; relay-v1/README.md:1550-1554.
