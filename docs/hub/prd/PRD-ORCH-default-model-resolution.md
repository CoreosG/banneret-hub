# PRD-ORCH-default-model-resolution: a new orchestrator thread uses the model the person sees

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- Built: one function, `resolveNewThreadModel`, picks the model for every thread the Hub's server launches, with
  the target project's id: main orchestrator creation and new-thread hand-offs, sandbox ones included
  [apps/web/src/banneret/newThreadModel.ts:75-99] [apps/server/src/banneret/Orchestrator.ts:91-103]. The server
  bundles it from the web app. A saved default counts only while its provider can run; otherwise the automatic
  pick applies.
- Built: with no model, the server returns `reason: "no_model"` [apps/server/src/banneret/Orchestrator.ts:104-108].
  The web shows "No model is available on this machine." with **Choose a model**
  [apps/web/src/banneret/noModel.tsx:29-41].
- Not built (the R1 web-parity gap): the web's new-thread screens do not call the shared function. They combine
  the automatic pick and the usage fallback themselves, without its rule that skips a saved default whose
  provider cannot run [apps/web/src/hooks/useHandleNewThread.ts:179-200]
  [apps/web/src/lib/seedDraftModelSelection.ts:23-37] [apps/web/src/components/ChatView.tsx:852-862].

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

Which model the onboarding card recommends ([PRD-ORCH-onboarding](PRD-ORCH-onboarding.md)); company model lists
for personas ([PRD-ORCH-personas](PRD-ORCH-personas.md)).

## Open points

None.

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "Default model for a new orchestrator thread".

## Sources

Fork files cited above.
