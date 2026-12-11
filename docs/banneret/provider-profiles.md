# Provider profiles (experimental)

A provider profile describes one coding agent: which instruction files it reads, how its memory is switched off, how its hooks work, and where its skills, agents and MCP servers live. It is a JSON file. It cannot run code.

Profiles are experimental. The shape may change in any release. They are not part of the plugin manifest contract in [Write a Banneret plugin](plugins.md).

The Hub uses profiles for the provider switch notice below and for the list of what a chat follows, and takes from them the instruction, memory and MCP files it reads. The integration registry tells the Hub which providers it supervises. Profiles write no files themselves; on a computer that turned [one instructions file](../hub/map/skills-and-instructions.md#one-instructions-file) on, a profile decides which personal file the Hub writes, and `instructions.ownTerms` which lines stay with that provider. This page describes the data and the checks it must pass.

## The switch notice

When a chat moves to another provider, the web app shows what changes. Before you send, a line on the composer says whether the next message starts a new session or resumes an earlier one. After the switch, a card under the "Context handoff" divider shows:

- how much of the earlier conversation was carried
- the number of Banneret notes, in orchestrator chats
- the instruction file names each provider's profile says it looks for

The Hub does not read those files or check which exist. A provider without a built-in profile is shown as not fully integrated, and no file names are guessed for it. Moving between two accounts of one provider shows nothing.

The new agent gets a short note with the first message after the switch. It names the earlier provider. In orchestrator chats it also asks the agent to read `banneret://join`. The mobile app shows neither the card nor the composer line, but the agent still gets the note.

## What ships

The package `@t3tools/banneret-plugin-kit` exports the profile code as `@t3tools/banneret-plugin-kit/provider-profile`.

| Piece                               | Where                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The shape, with each part explained | [schema.ts](../../packages/banneret-plugin-kit/src/providerProfile/schema.ts)                        |
| Claude Code, driver `claudeAgent`   | [claudeAgent.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/claudeAgent.json) |
| Codex, driver `codex`               | [codex.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/codex.json)             |
| Cursor, driver `cursor`             | [cursor.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/cursor.json)           |
| OpenCode, driver `opencode`         | [opencode.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/opencode.json)       |
| Antigravity, driver `antigravity`   | [antigravity.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/antigravity.json) |
| The profile with nothing known      | [unknown.json](../../packages/banneret-plugin-kit/src/providerProfile/profiles/unknown.json)         |
| The hook translator                 | [hooks.ts](../../packages/banneret-plugin-kit/src/providerProfile/hooks.ts)                          |
| The two fixed file trees            | [trees.ts](../../packages/banneret-plugin-kit/src/providerProfile/trees.ts)                          |

The Hub itself imports only [builtIn.ts](../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts), the list of built-in profiles as plain data. The validator uses zod, which the Hub's single-executable server cannot load. A new built-in profile goes in that list. The kit's tests check the profile. Record a driver's integration status in [the integration registry](../../packages/contracts/src/banneretProviderIntegration.ts).

`providerProfile(driverId)` returns the built-in profile for a driver. Any other driver gets the unknown profile under its own id. It never gets another provider's facts.

## Every fact has a source

A fact is written in one of two ways:

```json
{ "value": ["~/.example/skills"], "from": ["skills-page"], "note": "Optional." }
```

```json
{ "unknown": "The skills page does not say.", "from": ["skills-page"] }
```

Each id in `from` names an entry in `sources`. An entry is a documentation address with the day it was read, or a file in the Hub repository with a function name and commit. A fact about the provider cites its documentation. A fact about what the Hub's own adapter does cites the Hub's code.

An unknown fact may list the pages that left it open, for example two pages that disagree.

Do not guess. Write `unknown` when the docs do not say. A page that does not mention a feature does not prove the feature is missing.

An empty list or `null` is a claim. `"managed": { "value": null, ... }` says there is no organization-wide instruction file. `"managed": { "unknown": ... }` says nobody knows.

## The parts

| Part                                                 | What it declares                                                                                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `instructions`                                       | Personal, project and subfolder files. Where the search starts and stops. The order, fallback names and size limits. The home folder, rule folders and imports. How the provider reads `AGENTS.md`                   |
| `memory`                                             | Whether it has a learned memory, where it is, the files it keeps there, and the launch settings that switch it off                                                                                                   |
| `hooks`                                              | The hook model, files and handler types. The maps from the provider's event, tool and input names to shared ones. How a hook blocks, whether it can ask, the trust step, and what cannot be carried to this provider |
| `skills`, `commands`, `permissions`, `agents`, `mcp` | Folders, files and formats. `permissions` lists files that only limit the agent                                                                                                                                      |
| `hubNotes`                                           | Whether the Hub can add its own note to a turn                                                                                                                                                                       |
| `conformance`                                        | The files the docs say the provider reads from each fixed tree                                                                                                                                                       |

Paths are written the way the provider's docs write them. Agent setup sync uses the first location listed for a level, so list the provider's own folder first.

A profile rejects keys it does not know. This differs from the plugin manifest, which ignores them. A misspelled key in a profile would otherwise drop a fact without a word.

When reading `hooks`:

- A tool kind that is missing from `tools` is not known. A tool kind in `cannotCarry` is known to be missing.
- A profile may name a helper that finds file paths, such as `applyPatchPaths`. The list of helpers is fixed in the Hub. A profile cannot add one.
- `recordedInputs` holds hook inputs captured from a real run. Examples copied from documentation do not count.

## Check a profile

Print a built-in profile to copy, an empty one for another driver, or the shape as JSON Schema. Run these from the Hub repository:

```sh
node packages/banneret-plugin-kit/checker/cli.mjs --print-profile claudeAgent
node packages/banneret-plugin-kit/checker/cli.mjs --print-profile my-driver > profile.json
node packages/banneret-plugin-kit/checker/cli.mjs --print-profile schema
```

Then check your file:

```sh
node packages/banneret-plugin-kit/checker/cli.mjs --profile profile.json
```

The released `banneret-plugin-check.mjs` takes the same options, in releases that include profiles. It needs no Hub source. Add `--json` for a report. A failed check names the field and exits with status 1.

| Check                                                          | What it does                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shape`                                                        | The file matches the schema, and the cited sources and the listed sources are the same set                                                                          |
| `instructions: mixed tree` and `instructions: agentsOnly tree` | Works out which files your facts say are read from a fixed tree, then compares the list and its order with `conformance.instructionLoads`                           |
| `hooks: maps`                                                  | No name is mapped twice. With a known event map and `cannotCarry`, each shared event is in exactly one of them. A provider that cannot ask says so in `cannotCarry` |
| `hooks: same verdict through the adapter`                      | Runs each guard the Hub ships on every mapped tool, directly and through your maps. Both must reach the same decision from the same paths and command               |

Write `conformance.instructionLoads` by hand from the provider's docs. If you copy what the check prints, the check proves nothing. The trees exist only in memory. The check reads your profile file and none of the provider's files.

Each list has four parts:

- `atStart` and `onDemand` are the files read, in order.
- `undetermined` holds files the docs do not say are read or skipped.
- `unknownLevels` names the levels the facts cannot answer for. An unknown level is different from a level with no files.

The trees do not cover every setting. They use each provider's default home folder and default settings, they use the Linux path for an organization's file, and they do not list rule folders.

The adapter check is skipped when your facts let no guard be carried, such as when the provider has no known hooks. The provider's own permissions apply there.

One check always shows as skipped, **the Hub applies the memory off switch**. The profile checker checks the switch shape. Server tests exercise
Claude and Codex session overrides. The provider replies do not confirm effective learned-memory state.
