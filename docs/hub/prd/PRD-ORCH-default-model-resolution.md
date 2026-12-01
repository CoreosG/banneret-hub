# PRD-ORCH-default-model-resolution: a new orchestrator thread uses the model the person sees

## Status

Approved PRD · 2026-12-01. Not built.

## Current behaviour

- Creating a main orchestrator (`ensure`) and a "new thread" hand-off call `launchThread`, which passes only the
  saved `defaultModelSelection` and `fallbackModelSelection` to `resolveNewThreadModelSelection`
  [apps/server/src/banneret/Orchestrator.ts:92-100].
- That function returns no model when no default is saved [packages/shared/src/usageLimits.ts:76-78].
- The server then fails with `TaskLeaseError` "Choose a default provider and model on this machine."
  [Orchestrator.ts:101-102].
- The web shows a toast "Could not select the orchestrator" whose description is the raw error text, including
  the class name [apps/web/src/banneret/orchestratorStore.ts:69-74].
- Meanwhile Settings → Threads → Model shows "Default model for new threads, selected automatically" when nothing
  is saved [apps/web/src/components/settings/ProjectDefaultsSettings.tsx:96-98, 147-151]. The web's new-thread
  path picks that automatic model with `resolveProjectDefaultProviderModelSelection`: the first provider group,
  its first selectable instance, and that instance's default model
  [apps/web/src/hooks/useHandleNewThread.ts:179-190] [apps/web/src/providerInstances.ts:282-297]. The server
  cannot call it; it lives in the web app.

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
