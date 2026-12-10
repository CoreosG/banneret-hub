# PRD-ORCH-default-model-resolution: a new orchestrator thread uses the model the person sees

## Status

Approved PRD · 2026-12-01. Built.

Folded into: [map/orchestrators.md](../../map/orchestrators.md), "Default model for a new orchestrator thread".

## Requirements

- **R1.** One shared function resolves the model for a new thread when no explicit model is given. The web and
  the server both call it. It applies, in order: the saved default for the project or machine; else the
  automatic pick (first provider group, first selectable instance, its default model); then the usage-window
  fallback that exists today.
- **R2.** Every server path that launches a thread for the Hub (main orchestrator creation, "new thread"
  hand-offs, sandbox hand-offs) uses R1 with the target project's id.
- **R3.** When R1 finds no model at all, the server returns a typed error (`reason: "no_model"`) rather than a
  free-text message.
- **R4.** For `no_model`, the web shows "No model is available on this machine." with one button, **Choose a
  model**, which opens Settings → Threads → Model. No error class name appears in any user-facing text.

## Acceptance criteria

1. With no saved default and one signed-in provider, clicking **Main orchestrator** opens a new thread whose model
   equals the model Settings → Threads → Model shows as "selected automatically".
2. With a saved default, the new thread uses the saved default.
3. With the saved default's usage window exhausted and a fallback saved, the new thread uses the fallback.
4. With no usable provider, the toast reads "No model is available on this machine." and its button opens
   Settings → Threads → Model.
5. A project with its own model default gives a "new thread" hand-off into that project that project's model.

## Mechanism vs default

Mechanism: one resolution function. Default: the automatic pick is T3's existing rule. No new setting.

## Out of scope

Which model the onboarding card recommends ([PRD-ORCH-onboarding](../PRD-ORCH-onboarding.md)); company model lists
for personas ([PRD-ORCH-personas](../PRD-ORCH-personas.md)).

## Open points

None.

## Agent decisions (pending approval)

- Agent decision, pending review: on the web's new-thread screens, with no saved default, the model carried from
  the open thread or last picked by the person still wins over the automatic pick.

## Sources

Fork files cited above.
