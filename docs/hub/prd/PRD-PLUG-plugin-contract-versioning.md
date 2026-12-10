# PRD-PLUG: Plugin contract version and deprecation policy

## Status

Approved PRD · 2026-12-01. Partly built. The manifest field, the Hub's and the checker's ranges, the checker's
warning and the policy page ([plugin contract versions](../../banneret/plugin-contract-versions.md)) are built and
folded into [map/plugins-and-capabilities.md](../map/plugins-and-capabilities.md); criteria 1 to 5 pass. Not built:
the relay's range and source-check warning (R3, R4), and the warning on screen in the Hub's Solo plugin list (R4;
the server already returns it).

- Agent decision, pending review: a Solo plugin saved before `contractVersion` existed keeps working; the field is required only when a plugin is added.
- Agent decision, pending review: a saved Solo plugin whose version leaves the range stays listed and removable, but threads do not get it.
- Agent decision, pending review: a deprecated version is still accepted on its removal date and refused from the next day (UTC).

## Current behaviour

- The plugin manifest has no `contractVersion` field [packages/banneret-plugin-kit/src/index.ts:7-21; apps/server/src/banneret/plugins/registry.ts:14-30].
- The contract is "versionless by shape": both sides ignore unknown fields and validate only required fields and known values [docs/banneret/plugins.md:69].
- The fork docs promise a `contractVersion` and a deprecation policy [docs/banneret/plugins.md:191-195]; neither exists.
- No deprecation notice, warning or removal date exists in the relay, Hub or checker.

## Requirements

R1. **Scope.** Only the external plugin contract is versioned: the manifest, the twelve tool shapes, the
`skill://` resource, the source auth kinds and the conformance checker. The relay-v1 contract and provider
profiles stay single-version (no backwards compatibility).

R2. **Declared version, not negotiation.** The manifest gains a required `contractVersion`, a positive integer.
The Hub and relay read it and never negotiate. Shape tolerance (ignore unknown fields) stays.

R3. **Supported range.** The Hub, the relay and the checker each publish the lowest and highest
`contractVersion` they accept. A plugin outside the range is refused with a message naming both numbers.

R4. **Deprecation policy.** A published page in the fork docs states the rule: a version is announced as
deprecated with a removal date at least a fixed notice window ahead (6 months). During the
window the relay source check, the Hub's Solo plugin list and the checker show a warning with the removal date.
After the date the version leaves the supported range.

R5. **Before public launch.** Before public launch a version bump needs no notice window (RELAY-02).

## Acceptance criteria

1. `banneret-plugin-check.mjs` fails a manifest without `contractVersion`, with a hint naming the field.
2. A Solo plugin whose `contractVersion` is above the Hub's range is refused with both numbers in the message.
3. With version 1 marked deprecated (removal date D), the checker run against a version 1 plugin passes with a
   warning that names D, and `--json` carries the warning.
4. A manifest with an unknown extra field and a valid `contractVersion` is still accepted.
5. The fork docs carry one page stating the notice window and listing each version with its status.

## Mechanism vs default

Mechanism: the field, the range and the warnings. Default: the notice window length.

## Out of scope

Versioning relay-v1 or provider profiles; version negotiation; a plugin store.

## Open points

None.

## Folds into

`map/plugins-and-capabilities.md`, "The plugin contract".

## Sources

docs/banneret/plugins.md:69, 191-195; packages/banneret-plugin-kit/src/index.ts:7-21.
