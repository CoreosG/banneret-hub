# PRD-MEM: Agent setup sync

## Status

Approved PRD · 2026-12-03. Partially built.

- Reference-only machines (R1) are built: the server enforces the mark, and **Settings → Memory** has a
  **Reference only** switch (#694).
- R8 and R12 are built. A local adapter translates for the built-in providers, and can add another provider by
  declaring its setup folders (acceptance criterion 11). An added provider takes skills and commands only.

- **Folds into:** [Skills and instructions](../map/skills-and-instructions.md),
  [machines and environments](../map/machines-and-environments.md), [providers](../map/providers.md),
  [plugins and capabilities](../map/plugins-and-capabilities.md), and [safety](../map/safety.md).

## Request

Keep the native setup of installed agent providers in step on one machine. A person can keep editing the
files their provider already reads. The app should carry each supported edit to the other providers, so the
person can retire their copy scripts. The global and project switches start off and are independent.
Shared instructions follow the canonical `AGENTS.md` flow in both switch states.

## Current behaviour

The app reads instruction files for display and checks. It does not write them. Its skill catalog has
separate layers and can lock company skills. Provider profiles describe native files and hook maps. The
provider integration registry and hook translation are still proposed.
[Skills and instructions](../map/skills-and-instructions.md) (lines 9–18, 38–53) and
[Providers](../map/providers.md#provider-profiles-experimental) (lines 98–128), read at fork `0a3f4c9cf1`.

## Requirements

- R1. **Independent opt-ins.** **Settings → Agent setup sync** controls user-level setup on the selected
  machine. In the project sidebar, right-click the project and choose **Sync agent setup** to control its own
  setup. Both switches default to off. A project never inherits the global switch. Each switch applies only
  to its scope and the account running the app. Before enabling either one, show the selected machine, exact
  destination paths, redacted before-and-after diffs, and which later changes can apply automatically.
  Confirm enables the scope and authorizes the reviewed first batch. Cancel leaves the switch and files
  untouched. A reference-only machine refuses **Preview** and **Apply**. Only the person can enable a scope,
  resolve a conflict, approve a hook or start undo. Turning off a scope stops its watcher and cancels its
  remaining writes.
- R2. **Native formats and coverage.** Translate through a shared setup format and an adapter for each
  supported provider. Each adapter declares its provider and supported versions, allowed directories,
  individually named setup files, item kinds and mappings by scope. Scope and item identity distinguish,
  for example, two MCP servers with the same name in different projects. Preserve unrelated destination
  fields and native-only settings. Name the provider, scope and reason for each skip. Report unsupported
  providers without guessing which files they use.
- R3. **Two-way changes.** Watch only enabled setup paths. At the end of the batch window, read the latest
  versions and compare each provider's item with its last agreed version. Translate a portable edit to
  the other eligible providers. Equivalent edits agree. Different edits to the same item, including edit
  versus deletion, pause that item until the person chooses a version or keeps the versions separate. Other
  items can continue. Different versions on the first scan also count as a conflict. An unreadable file or
  removed adapter never counts as a deletion. Use hashes of files last written by sync to ignore its own
  watcher events. Shared instructions follow R11.
- R4. **Preview, apply and undo.** Show additions, edits, removals and skips before each batch. Confirm the
  first batch and every deletion. A later unambiguous addition or edit can apply automatically after its
  preview has been available to cancel for 30 seconds, subject to R6. Apply and undo must update each
  destination atomically, including conditional creation or removal. Each operation must check and change
  the destination's content hash and modification time immediately before rename or unlink. If either
  differs from the preview, leave the file untouched, show **Changed since preview**, and continue the
  remaining files. A changed destination needs a fresh preview. The check and the final filesystem
  operation have the small race window of a normal editor save. Setup sync supports Linux, macOS and
  Windows.

  Before apply or undo replaces a file, save the operation, destination, before-and-after version
  hashes and sanitized recovery data to disk so they survive a crash. Keep undo data locally for 30 days.
  On restart, compare any interrupted replacement with the versions recorded for it. This is the only
  background provider read while sync is off, and it preserves undo for writes the person already started.
  A clean off-state startup reads no provider files. Keep an undo entry for a completed apply and mark a
  completed undo as restored. Treat an absent file as a version for creation and removal. If the file matches
  neither recorded version, leave it alone and report the conflict.
  Any unfinished write requires a fresh preview. Undo previews the restoration against the version
  written by sync, including removal of a file it created. If that version has changed, show a conflict
  and leave the file alone. The watcher leaves restored or cancelled changes in place until a new edit
  or an explicit retry.

- R5. **Keep secrets local.** Exclude credential files and sign-in state. Leave environment values, tokens
  and secret-bearing fields with their original provider. Reuse an existing destination value or use a
  provider-supported reference to a local environment variable. Allow only known portable fields, including
  within nested values. Check URLs, command arguments and free text for embedded credentials. Skip any field
  or companion file that cannot be carried safely, and skip the whole item if leaving out a part changes its
  meaning or makes it unusable. Saved versions and recovery records may contain only sanitized portable
  values or version hashes, with the metadata needed to locate the change. Restore portable values without
  copying local secret fields. If safe undo is impossible, skip the write. Use sanitized data for conflict
  diffs, previews, adapter requests, fallback prompts, errors, logs and every other output. Skip a file
  if its exact destination path cannot safely be shown.
- R6. **Keep control of execution.** A new or changed synced hook stays inactive until the person approves
  its exact destination, event, inputs and executable content. This includes scripts and other executable
  content an active hook uses, even if the hook's own definition is unchanged. Approval stops applying
  when any of that content changes. Undo that restores executable content requires the same approval before
  it can run. If a provider cannot keep the changed hook inactive, wait for approval before writing the
  live change. Skip a hook whose behavior or executable content cannot be checked, or whose event has no
  equivalent. Markdown files in provider setup directories follow the same approval rule for executable
  or permission frontmatter, including sync, proposals and undo.
  Adding or changing an MCP server's executable command or endpoint needs explicit confirmation before
  it can become active. Translate native permission rules only when their effect can be established and
  the change cannot widen access. Report the rest. The provider's permission prompts and the machine's
  managed limits still apply.
- R7. **Stay within the selected scope.** Before reading, applying or undoing, check every path component
  against the selected scope and the adapter's allowed provider directories and individually named setup
  files. Include the provider root and its parent directories in the check. Validate the requested and
  resolved paths before opening the file. Skip any link to an undeclared target, including a link in a
  parent folder. Treat Git-tracked files as read-only, including through aliases. At the guarded
  replacement in R4, recheck every component and confirm that the real destination is still the one
  previewed and is still untracked and unmanaged. Skip the operation and explain why if any check fails
  or cannot be enforced. Exclude files and blocks managed by canonical instructions, relay bundles or
  another app feature from sync writes. Managed outputs are also excluded as change sources. The app
  owns file access and enforces these rules for built-in and external adapters.
- R8. **Batch window.** Wait five minutes after the latest eligible change by default. Allow the person to
  change the wait. Every new change in the same scope restarts its window. **Sync now** ends the wait in
  that scope and starts the batch immediately. Preview, cancellation and approval rules still apply. A
  short internal delay may group file events without changing the configured sync window.
- R9. **Sync status.** Put a small sync icon on each enabled project's sidebar row and next to the global
  sync setting. Show **Pending** during the batch window, with the remaining time in the tooltip. Show
  **Syncing** while the batch is being prepared or applied, **Synced** when the scope is up to date, and
  **Needs attention** when a choice, approval, translation skip or failure remains. Clicking the icon opens
  the changes and their outcomes by provider for that scope.
- R10. **Fix with agent.** When items could not be translated, show how many need manual adaptation and
  offer **Fix with agent** for the selected item. Open a draft thread on the target provider in that project,
  or in **No project** for global sync. Show a prefilled prompt with the sanitized source item, target
  provider and reason for the skip. Ask the agent to propose the closest working equivalent. The person
  sees the prompt before selecting **Run**. The thread has no write access to live setup. Show the
  agent's proposal as a redacted diff for review. The person confirms the proposed change before the
  app applies it through the same file and execution checks. Any new hook still requires its own
  one-time approval before it can run.
- R11. **One source for shared instructions.** Whether setup sync is on or off, a provider-side edit to
  shared instructions raises a proposed change to the applicable `AGENTS.md` through the canonical flow
  (MEM-04, #203). For differing instruction files inside a repository, show the proposal as a read-only
  notice. The person resolves the difference by editing the files themselves. The canonical flow owns
  personal proposals, shims and marked blocks. `AGENTS.md` remains the sole source of shared instructions.
- R12. **Local plugin adapters.** Extend the [external plugin contract](PRD-PLUG-plugin-contract-versioning.md)
  (#215) with a local setup translation capability. The adapter declares this capability and its
  `contractVersion` in its manifest, along with the provider versions it supports. Send only sanitized
  inputs. The adapter returns proposed changes to declared items or a refusal with a reason. The app
  checks and applies proposals under R4–R7. If the contract version is incompatible, report the declared
  version and the accepted range before sending any inputs. Missing mappings or unsupported provider
  versions return a skip reason without any write. Installing the adapter grants translation
  only. It grants no local file access, and full provider integration still follows PLUG-03. Run external
  adapters locally, outside the app and relay processes.

| Item                 | What can travel                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Shared instructions  | Changes go through the canonical `AGENTS.md` flow in R11. Provider-only text stays with its provider.                                 |
| Skills               | Names, descriptions, instructions and companion files the adapter can safely carry. Leave unsupported parts visible as skips.         |
| Commands and prompts | Names and prompt text. A template or execution feature with no equivalent stays with its original provider and is reported as a skip. |
| MCP servers          | Portable server definitions, such as JSON to TOML and back, with local values omitted and safe references preserved.                  |
| Hooks                | Equivalent events, inputs and handler definitions. Approval applies at the destination.                                               |
| Native permissions   | Rules with equivalent effects under the access restriction in R6.                                                                     |

| State           | What happens next                                                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off             | Wait for opt-in. Clear pending timers and cancel remaining writes. Undo requires the scope to be enabled again.                                                                                                                                   |
| Watching        | Wait for an eligible edit. Show **Synced** once the scope is up to date and has no unresolved items.                                                                                                                                              |
| Pending         | Start or restart the timer on an eligible edit. On expiry or **Sync now**, prepare a fresh preview.                                                                                                                                               |
| Preview         | Show **Syncing** during preparation and the automatic apply cancellation window. Show **Needs attention** when a confirmation is due. New edits invalidate the preview and start a new window. Cancel leaves files alone and returns to watching. |
| Applying        | Show **Syncing**. Finish each guarded replacement before starting another. Keep completed writes undoable after a failure or interruption. Queue new edits for a later batch.                                                                     |
| Needs attention | Show unresolved items and their reasons. Unaffected items can continue. A choice, approval or retry goes through a fresh preview if the destination has changed. Return to watching when unresolved items have been cleared.                      |

Keep agreed versions, last-written hashes and undo data across restarts under R5. Reconcile interrupted writes
under R4 on startup. In an enabled scope, detect unsynced edits and start a fresh batch window for them.
Recheck unresolved conflicts and previews before showing them again. Never resume a write from an old preview.

## Fit with existing decisions and requirements

- **One instructions source (#203).** [MEM-04](../decisions/MEM-04-one-instructions-source.md) sets
  `AGENTS.md` as the standard. [The canonical instructions PRD](PRD-MEM-canonical-instructions-and-shim.md)
  owns shared instructions and their review flow. Use its 30-day undo retention for setup sync.
- **Default skills and relay setup (#204 and #207).** [Default skills](PRD-MEM-default-skills-as-examples.md)
  stay in the catalog with their existing replacement and trust rules.
  [Relay bundles](PRD-MEM-skills-served-with-drift-report.md) keep their own update and drift flow. They never
  enter local setup sync or gain a route back to the relay. Their managed files and locked skill names cannot
  be replaced by local sync. Turning on either sync scope grants no consent to install a relay bundle.
- **Plugins (#215).** [PLUG-02](../decisions/PLUG-02-plugins-referenced-never-hosted.md) keeps plugins outside
  the app and relay processes. Reuse the [provider integration registry and hook maps](PRD-PLUG-provider-adapters.md)
  for native support. The [plugin contract PRD](PRD-PLUG-plugin-contract-versioning.md) governs external
  contract versions. R12 extends it with local setup translation under the same version rules.
  [PLUG-03](../decisions/PLUG-03-agent-provider-support-levels.md) still governs full integration.
- **Safety.** [SAFE-01](../decisions/SAFE-01-no-hub-side-permission-gate.md) leaves CLI prompts with the
  provider. Approval of a synced hook controls installing runnable setup. It adds no prompt to ordinary CLI
  tool use. The [existing push-hook approval](../../internals/04_environment-auth.md#non-standard-principals)
  is a precedent for checking exact content. A push-hook approval never approves an agent hook.

## Existing tools

- Rulesync imports from and generates for several providers, with support listed by item kind and scope.
  Reuse that capability breakdown so people can see what travels. Its dedicated source folder would add
  another place to edit, so keep the provider-native files as the editing surfaces.
  [Rulesync supported tools](https://rulesync.dyoshikawa.com/reference/supported-tools.html)
  and [generation and import](https://github.com/dyoshikawa/rulesync/blob/main/README.md).
- agentsync previews local changes and saves backups for rollback. Reuse those two actions. Its linked
  canonical files suit one-source distribution. Links can make an edit visible outside the chosen
  scope. Use the canonical instructions flow for shared instructions.
  [agentsync workflow](https://github.com/x0c/agentsync#readme).
- agent-rules-sync watches native files for changes in either direction. Reuse that interaction. Its
  project-to-global MCP merge would widen the scope of a project server, so keep the two scopes independent.
  [agent-rules-sync workflow](https://github.com/dhruv-anand-aintech/agent-rules-sync#readme).

## Acceptance criteria

1. On a fresh machine, editing provider setup causes zero sync writes. Turn on one project with global off.
   Only that project syncs. Turn on global and turn the project off. Only user-level setup syncs. A second
   project and another machine receive no writes in either case.
2. With each scope's sync switch off and again with it on, edit shared text in a personal provider
   instruction file and in a repository's provider instruction file. For personal setup, see a proposal
   to update the personal `AGENTS.md` through the canonical flow. In the repository, see a read-only
   notice identifying the proposed change to the repository's `AGENTS.md`. Check that detection leaves
   all instruction files untouched and that the provider file never supplies shared text to another provider.
3. In an enabled scope with two supported providers, send an MCP server definition across JSON and TOML
   and back. Translate a skill with a companion file, a named prompt and an equivalent native permission
   rule from the first provider to the second, then back into the first provider's native format. Check
   that the round trip preserves the names, portable text, companion contents and unrelated settings.
   Verify that the permission rule allows and denies the same operations in both providers. Include a
   prompt feature with no target equivalent and check that its skip names the provider, scope and reason.
4. Start with two different versions of the same item, or make competing edits after a successful sync.
   The app shows redacted versions and writes neither until a person decides. The same applies to an edit
   competing with a deletion. A third provider's unrelated edit can still sync.
5. Put a different portable item in each provider's setup. Preview a first batch touching files under
   both `~/.claude` and `~/.codex`. Check the selected machine, exact paths, redacted before-and-after
   diffs and explanation of later automatic changes. Cancel and verify that both directories and the
   switch are unchanged. Preview again, confirm and verify that the reviewed changes reach both folders.
   Undo and verify that the previous portable values return,
   untouched files created by sync are removed and local credentials stay in place. The watcher does not
   replay the batch. Repeat the opt-in preview for a project and check that it names only project
   destinations. Preview a later eligible edit and cancel once within 30 seconds. Repeat and let the
   30 seconds elapse to see it apply automatically. A reference-only machine refuses both **Preview**
   and **Apply**.
6. Interrupt apply and undo during a replacement. The destination ends as one complete version. On restart,
   completed writes remain undoable, and incomplete writes require a fresh preview. Save from an editor
   after preview and before the final version check during apply and again during undo. The editor's full
   version survives and the app reports the conflict. Where a guarded replacement is unavailable,
   the app leaves the file untouched and explains why. Turning the scope off before apply cancels the write.
   After 30 days the undo data has expired.
7. Use distinct test credentials in a URL, a command argument and an unfamiliar nested field. Exercise
   translation, conflict display, apply and recovery. Each unsafe value is omitted or its item is skipped.
   None of the values appears in another provider's files, conflict diffs, saved versions, recovery
   records, adapter requests, previews, fallback prompts, errors, logs or other outputs. Check that destination
   credentials stay in place and an unsafe companion file is skipped.
8. A supported hook cannot run at the destination before approval. Approve it, fire its event and see it
   run. Change its command and verify that the old approval no longer applies. An unsupported event,
   unverified permission mapping or broader permission change stays unapplied and shows a reason.
9. Sync a change to a script used by an active approved hook while leaving the hook definition unchanged.
   Fire the event and verify the changed script cannot run before a fresh approval. Undo to restore
   earlier executable content and verify the restored version
   also cannot run before approval.
10. Exercise read, apply and undo with a linked parent folder leading to an undeclared target. Check
    that the app never opens the target file. Try an alias to a tracked file and verify that it stays
    read-only. Preview an allowed destination, then change its link before apply and repeat before undo.
    Verify the app skips the replacement, explains why and leaves both targets untouched. Check that
    a file newly tracked or managed after preview also stays untouched. A relay-managed skill remains intact.
11. Install a supported local adapter for another provider. Its declared items translate without a core
    change or full provider integration. Check that it receives only sanitized values and returns a
    proposal without writing files. Install an adapter with an incompatible contract version. The app
    reports its version and the accepted range, refuses translation and writes nothing. A missing adapter
    or unsupported mapping shows a reason and writes nothing.
12. **Batch window.** Save a setup edit and see five minutes pending. Save again before expiry and verify
    that the count starts over. Check that the final edit produces one batch after the full window and
    sync's own writes produce no new batch. Change the configured duration and verify it takes effect.
    With a batch pending, select **Sync now** and see it start immediately with the usual preview and
    approvals.
13. **Sync status.** In the project row and global settings, observe **Pending** with the remaining time in
    its tooltip, then **Syncing**, then **Synced**. Cause a translation skip and see **Needs attention**.
    Click each icon and verify that the details show changes and outcomes by provider for that scope.
14. **Fix with agent.** Use an untranslated item in a project and another in global sync. Check the
    count and open **Fix with agent** for each. Verify the target provider, project or **No project**, and
    the visible prompt contents. Confirm opening the draft starts no turn. Select **Run**, review the
    redacted diff, and verify that files stay untouched until confirmation and any new hook stays
    inactive until separately approved.

## Mechanism vs default

Adapters, watching, comparison, preview, conflict choices and undo are mechanisms. Global and project
enablement are separate opt-ins, both off, outside the shipped template pack. The batch window defaults to
five minutes and can be changed. Undo data expires after 30 days, following #203. Secret exclusion, scope
isolation, tracked-file protection and approval before executable setup becomes active are fixed rules.
Which providers are installed and the contents of their personal and project files are local configuration.

## Approved interaction

- The workspace feature row links to the selected machine's dedicated settings page. The global and project
  switches are independent and start off. Each project has a sidebar action, and every sync icon opens details
  for its own scope.
- The first preview shows each changed item and exact destination file under its provider. The default conflict
  choice keeps both native versions separate and writes neither version.
- Subsequent additions and edits have a 30-second cancellation window. Deletions and additions or changes to
  server commands or addresses require confirmation. Hooks require separate approval before installation.
- The batch window defaults to five minutes after the last edit. Sync now ends that wait. Status details show
  the remaining time or the outcome for each provider. Untranslated items can open a draft for manual
  adaptation on the target provider.
- Claude Code, Codex and Cursor are built-in adapters. Cursor rules stay in their provider scope and
  eligible instruction changes appear in the canonical `AGENTS.md` review.

## Agent decisions

- Require hook approval for every undo of a skill or its companions, a command, an agent, or a hook
  file. A local hook can start using a file after sync writes it.
- Resolve each MCP permission selector against the server names in both inventories. A restriction
  covers every candidate. Activate a candidate only if its restriction can be preserved exactly.
- Skip files with mixed line endings and report **Mixed line endings — not changed**. Leave the file
  bytes intact because a single line-ending style cannot represent the existing file.
- Start a fresh window for unsynced edits on restart. The app cannot
  know when an edit happened while it was off. Rebuild the preview from the current files.
- Keep unsafe permission mappings local and give translation adapters
  no direct file access. This keeps the person in control of which setup can run and which files it can affect.

- Stage replacements beside their destination and sync the contents before the final check. This uses
  the same small check-to-rename window as an editor save while keeping each replacement atomic.
- Use the personal home directory's `AGENTS.md` and the registered checkout root's `AGENTS.md` as the
  comparison targets. Until the canonical instruction workflow can classify shared and provider-only
  text, show the differences for review and leave the editing to the person.

- Read instruction files when the setup sync settings page opens or the person selects **Refresh
  instructions**. This detects R11 differences with both scopes off without background polling.
- The [native phone apps](../map/desktop-service-cli.md#phones) get no setup sync: they are out of scope.
- Agent decision, pending review: reference only is one mark per machine, kept as a marker file and set
  through the settings-write RPC; an unreadable marker counts as marked.
- Agent decision, pending review: changing the batch wait counts the new length from the latest edit.
- Agent decision, pending review: a setup adapter's manifest is its own plugin-kit shape with the single
  capability `setupTranslation`, so it is never installed as a tool source.
- Agent decision, pending review: a provider an adapter adds takes skills and commands only, in folders inside
  its own dot folder, because the app has no format to check a server or hook file for it.
- Agent decision, pending review: an added provider is never a source. An item is offered while it has no file
  by that name, so later edits are not carried over.
- Agent decision, pending review: the app cannot read the version of a provider it does not run, so it sends
  none and the adapter checks it. The screens show that provider by its id.

## Out of scope

Sync between machines, relay distribution, Git commits or pushes, provider installation and sign-in, and
syncing learned memory or agent transcripts.
