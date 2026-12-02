# PRD-MEM: Agent setup sync

## Status

Pending approval. Not built.

## Request

Keep the native setup of installed agent providers in step on one machine. A person can keep editing the
files their provider already reads. The app should carry each supported edit to the other providers, so the
person can retire their copy scripts. The global and project switches start off and are independent.

## Current behaviour

The app reads instruction files for display and checks. It does not write them. Its skill catalog has
separate layers and can lock company skills. Provider profiles describe native files and hook maps. The
provider integration registry and hook translation are still proposed.
[Skills and instructions](../map/skills-and-instructions.md) (lines 9–18, 38–53) and
[Providers](../map/providers.md#provider-profiles-experimental) (lines 98–128), read at fork `0a3f4c9cf1`.

## Requirements

- R1. **Independent opt-ins.** **Settings → Agent setup sync** controls user-level setup on the selected
  machine, including native files under folders such as `~/.claude` and `~/.codex`. In the project sidebar,
  right-click the project and choose **Sync agent setup** to control its own setup, including paths such as
  `.claude/`, `AGENTS.md`, `CLAUDE.md`, `.codex/` and `.mcp.json`. Both switches default to off. A project
  never inherits the global switch. Only the person can enable a scope, resolve a conflict, approve a hook
  or undo a sync. A reference-only machine refuses setup sync. Each switch affects only its own files and
  the account running the app. Turning it off stops watching and cancels pending writes in that scope.
- R2. **Native formats.** Use a neutral model and one read/write adapter per installed provider. Each adapter
  declares supported paths, item kinds and mappings by scope. Scope and item identity distinguish, for
  example, two MCP servers with the same name in different projects. Preserve unrelated destination fields,
  native-only settings and local credentials. Show each skipped item with its provider, scope and reason.
  Report an unsupported provider without guessing its files. New providers can supply a plugin adapter.
- R3. **Two-way changes.** Watch only enabled paths. Group bursts of edits with a short delay, then read the
  latest files. Compare each provider's item with its last agreed version. If one provider has a portable
  change, translate it to the other eligible providers. Equivalent edits agree. Different edits to the same
  item since the last sync, including edit versus deletion, pause that item and ask the person which version
  to use or whether to keep the versions separate. Other items can continue. On first scan, different
  existing versions count as a conflict. An unreadable file or removed adapter never counts as a deletion.
  Use content hashes of the files last written by sync to ignore its own watcher events.
- R4. **Preview, apply and undo.** Show adds, edits, removals and skips before each batch. Confirm the first
  batch in each scope and any deletion. Later unambiguous edits can apply automatically after the preview
  has been shown and the person has had time to cancel. Compare the planned inputs and destinations again
  before replacing a file. If something changed, recalculate and show a fresh preview. Save the original
  affected fields or files locally before each write. Undo restores those changes in the same scope,
  including removing a file sync created when it still matches the written version. If a later edit would
  be lost, show a conflict before undo. Undo or cancellation must not be replayed as a new sync by the watcher.
- R5. **Keep secrets local.** Exclude credential files and sign-in state. Leave environment values, tokens and
  other secret-bearing fields with their original provider. Reuse an existing destination value or write a
  provider-supported placeholder for the environment name. If the mapping cannot safely omit an embedded
  credential, skip it. The neutral model passed to plugins, previews, backups and logs contain no secret
  values. A backup may restore changed portable fields while leaving local secret fields in place.
- R6. **Keep control of execution.** A new or changed synced hook stays inactive until the person approves
  its exact destination, event, inputs and executable content. If the provider cannot keep it inactive,
  keep it out of its live config before approval. An approval stops applying when that content changes.
  Skip a hook whose behavior or executable content cannot be checked, or whose event has no equivalent.
  Adding or changing an MCP server's executable command or endpoint needs explicit confirmation before
  it can become active. Translate native permission rules only when their effect can be established and
  the change cannot widen access. Report the rest. The provider's permission prompts and the machine's
  managed limits still apply.
- R7. **Stay within the selected scope.** Read and write only the declared paths, with no writes through
  links that escape the scope. Treat Git-tracked files as read-only, and list a tracked destination as a
  skip. Exclude files and blocks managed by the canonical-instructions setup, relay bundles, or another
  Hub feature as write targets. Managed outputs are also excluded as change sources. The app owns file
  access and enforces these rules even for plugin adapters. Plugins supply translations through an
  explicitly installed local boundary without loading third-party code into the app or relay. An external
  adapter contract follows the declared-version rules in the
  [plugin contract PRD](PRD-PLUG-plugin-contract-versioning.md).

| Item                 | What can travel                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Instructions         | Shared text in native instruction formats, such as `AGENTS.md` and `CLAUDE.md`. Keep provider-only text, folder scope and order. |
| Skills               | Names, descriptions, instructions and companion files the adapter can safely carry. Leave unsupported parts visible as skips.    |
| Commands and prompts | Names and prompt text. Leave template syntax or execution features that have no equivalent in the original provider.             |
| MCP servers          | Portable server definitions, such as JSON to TOML and back, with local values omitted and safe references preserved.             |
| Hooks                | Events, inputs and handler definitions with equivalent behavior. Approval applies at the destination.                            |
| Native permissions   | Best-effort mapping of provider rules with equivalent effects, subject to the access restriction in R6.                          |

| State          | What happens next                                                                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off            | Watch nothing and cancel queued writes. Undo requires the scope to be enabled again.                                                                                                                      |
| Watching       | Group edits, then show a preview of the settled changes.                                                                                                                                                  |
| Preview        | Wait for confirmation where required. A newer edit replaces the preview. Dismissal keeps those versions separate until a new edit or an explicit retry.                                                   |
| Needs a choice | Pause the conflicted item until the person chooses a version or keeps the versions separate. Other items can proceed.                                                                                     |
| Applying       | Save backups and record completed writes. A partial failure leaves successful writes undoable, names the failures and requires a fresh preview to retry. Turning off the scope prevents remaining writes. |
| Applied        | Return to watching with the updated baseline. Record the restored versions after undo so they do not restart the same batch.                                                                              |

Keep agreed versions, last-written hashes, backups and recorded writes across restarts. On startup, compare
any interrupted batch with the files on disk and preserve its undo entries. Recheck unresolved conflicts and
previews before presenting them again. Never resume a pending write from an old preview.

## Fit with existing decisions and requirements

- **One instructions source (#203).** [MEM-04](../decisions/MEM-04-one-instructions-source.md) sets `AGENTS.md`
  as the standard and rules out tracked-file writes. [The canonical instructions PRD](PRD-MEM-canonical-instructions-and-shim.md)
  owns its shims, marked blocks and the one-time personal merge. Where that setup is active, it owns the whole
  instruction chain for those files. Native two-way instruction sync applies to eligible files outside that
  chain. A tracked project instruction may be read as a source once its project is enabled. Its own changes
  can reach an eligible local destination. The reverse direction stops at the tracked destination and reports
  why. Changing tracked files or treating shims as equal sources would require changing the earlier decision
  and PRD explicitly.
- **Default skills and relay setup (#204 and #207).** [Default skills](PRD-MEM-default-skills-as-examples.md)
  stay in the catalog with their existing replacement and trust rules.
  [Relay bundles](PRD-MEM-skills-served-with-drift-report.md) keep their own update and drift flow. They never
  enter local setup sync or gain a route back to the relay. Their managed files and locked skill names cannot
  be replaced by local sync. Turning on either sync scope grants no consent to install a relay bundle.
- **Plugins (#215).** [PLUG-02](../decisions/PLUG-02-plugins-referenced-never-hosted.md) keeps plugins outside
  the app and relay processes. Reuse the [provider integration registry and hook maps](PRD-PLUG-provider-adapters.md)
  for native support. The [plugin contract PRD](PRD-PLUG-plugin-contract-versioning.md) governs external
  contract versions. It does not give existing plugin tools access to local setup.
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
  canonical files suit one-source distribution, but links cannot express every native format and can make
  an edit visible outside the chosen scope. Use the existing shim flow only where it already owns instructions.
  [agentsync workflow](https://github.com/x0c/agentsync#readme).
- agent-rules-sync watches native files for changes in either direction. Reuse that interaction. Its
  project-to-global MCP merge would widen the scope of a project server, so keep the two scopes independent.
  [agent-rules-sync workflow](https://github.com/dhruv-anand-aintech/agent-rules-sync#readme).

## Acceptance criteria

1. On a fresh machine, editing provider setup causes zero sync writes. Turn on one project with global off.
   Only that project syncs. Turn on global and turn the project off. Only user-level setup syncs. A second
   project and another machine receive no writes in either case.
2. In an enabled scope with two supported providers, edit an eligible instruction in each provider in turn.
   Each edit reaches the other provider once. Send a portable MCP server definition across JSON and TOML in
   both directions. Check both resulting definitions and their unrelated native settings.
3. Start with two different versions of the same item, or make competing edits after a successful sync.
   The app shows both versions and writes neither until a person decides. The same applies to an edit
   competing with a deletion. A third provider's unrelated edit can still sync.
4. Save repeatedly in one burst. See one preview for the settled edit and no extra batch caused by sync's
   own writes. Change a destination after preview or turn off the scope before apply. The stale batch makes
   no write to that destination. Interrupt a batch after one write. On restart, its recorded result agrees
   with the files on disk and remaining changes require a fresh preview.
5. Apply an edit and a file creation, then undo. Portable fields return to their prior values, the untouched
   new file is removed, credentials stay in place and the watcher does not reapply the batch. If a destination
   was edited after apply, it stays intact until a person resolves the undo conflict.
6. Sync a server definition with test tokens and environment values. The target keeps its own values or
   receives placeholders. No source values appear in the target, plugin request, preview, log or backup.
7. A supported hook cannot run at the destination before approval. Approve it, fire its event and see it
   run. Change its command or script and confirm that the old approval no longer applies. An unsupported
   event, unverified permission mapping or broader permission change stays unapplied and shows a reason.
8. With a tracked project instruction, an edited personal shim and a relay-managed skill, sync leaves all
   three intact and names the reason where they would otherwise be changed. A tracked source can still
   update an eligible project target. A reference-only machine refuses sync.
9. Install a supported local adapter for another provider. Its declared items sync without a Hub core change.
   An absent or unsupported adapter produces a reason and no write. A path outside the allowed scope is refused.

## Mechanism vs default

Adapters, watching, comparison, preview, conflict choices, backups and undo are mechanisms. Global and project
enablement are separate opt-ins, both off, outside the shipped template pack. Secret exclusion, scope isolation,
tracked-file protection and approval before executable setup becomes active are fixed rules. Which providers are
installed and the contents of their personal and project files are local configuration.

## Decisions taken

- **Agent decision, pending approval.** Preserve tracked-file protection and existing instruction ownership.
  This lets local native sync coexist with MEM-04 and avoids two features rewriting the same files.
- **Agent decision, pending approval.** Confirm the first batch and deletions. Preview later clean edits before
  automatic apply. This keeps the watcher useful without treating missing or pre-existing files as consent.
- **Agent decision, pending approval.** Confirm an MCP command or endpoint before activation, keep unsafe
  permission mappings local, and give adapters no direct file access through the sync contract. Copying a
  definition can otherwise start a process, change its authority or send setup outside the selected scope.

## Open points

- Should project opt-in ever allow writing tracked setup? It would require an explicit revision of MEM-04
  and #203. This proposal keeps tracked destinations read-only.
- What coverage does each additional provider have by scope, and which can keep hooks inactive safely
  until approval? Declare support only where the adapter proves it.
- Set the debounce, automatic apply delay and local backup retention. Use the same backup controls as
  the canonical setup where practical.

## Out of scope

Sync between machines, relay distribution, Git commits or pushes, provider installation and sign-in, and
syncing learned memory or agent transcripts.

## Folds into

[Skills and instructions](../map/skills-and-instructions.md), [machines and environments](../map/machines-and-environments.md),
[providers](../map/providers.md), [plugins and capabilities](../map/plugins-and-capabilities.md), and
[safety](../map/safety.md).
