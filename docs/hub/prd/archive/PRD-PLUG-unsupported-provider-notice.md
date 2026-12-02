# PRD-PLUG: Notice and integration prompt for an unsupported agent provider

## Status

Approved PRD · 2026-12-01. Implemented.

Folded into: [Providers](../../map/providers.md#unsupported-provider-notice).

## Current behaviour

- A thread on a provider without a built-in profile shows, only on a provider switch, "`<name>` isn't fully
  integrated: the Hub does not know which files it reads." [apps/web/src/banneret/ProviderSwitchNotice.tsx:72-73].
- An ask or review sent to such an agent ends with `provider_supervision_unavailable`; the asker reads "Only
  Codex and Claude agents can take this `<noun>`, and this agent runs on neither."
  [apps/server/src/banneret/chat/Deliveries.ts:148-150; apps/web/src/banneret/chat/askEnding.ts:35-36].
- Nothing tells the person, when the thread starts, which Hub features the provider lacks, and nothing
  helps them add support.

## Requirements

R1. **Who gets it.** Any thread whose driver is not one of the supported providers in [PRD-PLUG-provider-adapters](../PRD-PLUG-provider-adapters.md) R1.

R2. **The notice.** Once per thread, before the first turn, the thread shows a card: the provider is not
integrated with Banneret Hub, and the list of what does not work for it (company servers, own-copy guard,
answer turns, reporting to the team view, guards). Dismissing it hides it for that thread; it returns when the
thread moves to another unsupported provider.

R3. **The suggested prompt.** The card offers **Copy integration prompt**. The prompt asks the person's own agent
to write a provider profile for this driver and a hook translation, following the provider-profile docs and the
profile checker, and to open a pull request to the person's own fork or to the public fork. It names the driver
id, the docs pages and the checker commands. It contains no secret, path or thread content.

R4. **Refusals unchanged.** Asks and reviews to such an agent still end with `provider_supervision_unavailable`.
The notice never turns a guard or approval off.

## Acceptance criteria

1. Starting a Kiro thread in a company workspace shows the card once, listing the missing features.
2. **Copy integration prompt** puts a prompt on the clipboard that names `kiro`, `docs/banneret/provider-profiles.md`
   and `node packages/banneret-plugin-kit/checker/cli.mjs --print-profile kiro`.
3. A Codex thread shows no card.
4. An ask to the Kiro agent still ends with `provider_supervision_unavailable`.

## Mechanism vs default

Mechanism: the card and prompt. No setting; it shows for every unsupported provider.

## Out of scope

Building the integration for the person; sending anything to the project.

## Open points

None.

## Sources

apps/web/src/banneret/ProviderSwitchNotice.tsx:72-73; apps/server/src/banneret/chat/Deliveries.ts:148-150.
