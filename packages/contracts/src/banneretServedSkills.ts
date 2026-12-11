import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { setupSyncProviders } from "./banneretSetupSync.ts";

// The company's skill set as the relay serves it, and what a machine that opted in reports about it
// (docs/hub/map/skills-and-instructions.md#served-skills-on-a-machine).

/**
 * The bytes a set's `bundleSha` covers: skills ordered by name, each as name, lock (`1` or `0`),
 * text length in UTF-8 bytes and text, every part followed by a newline. `bundleSha` is the first
 * 40 hex characters of the SHA-256 of these bytes.
 */
export function servedSkillsCanonical(
  skills: ReadonlyArray<{
    readonly name: string;
    readonly text: string;
    readonly locked: boolean;
  }>,
) {
  const encoder = new TextEncoder();
  return [...skills]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(
      (skill) =>
        `${skill.name}\n${skill.locked ? 1 : 0}\n${encoder.encode(skill.text).length}\n${skill.text}\n`,
    )
    .join("");
}

export const ServedSetupState = Schema.Literals(["up_to_date", "updating", "outdated", "changed"]);
export type ServedSetupState = typeof ServedSetupState.Type;

export const ServedSkillFile = Schema.Struct({
  skill: Schema.String,
  provider: Schema.Literals(setupSyncProviders),
  path: Schema.String,
  /**
   * `changed` is drift: the file differs from the served set and the Hub will not overwrite it.
   * `replace` appears only in a preview: the person has their own file of that name, which enabling
   * replaces when it names the path, after saving a copy.
   */
  status: Schema.Literals(["install", "replace", "update", "remove", "changed", "skipped"]),
  /** For `changed`: the person chose to keep theirs over this served version. */
  kept: Schema.optionalKey(Schema.Boolean),
  /** The file on this machine; null when there is none. */
  local: Schema.NullOr(Schema.String),
  /** The served text; null when the set does not have the skill, or for a skipped file. */
  served: Schema.NullOr(Schema.String),
  /** Why a skipped file is not written. */
  reason: Schema.optionalKey(Schema.Literals(["needs_approval", "unsafe", "protected"])),
});
export type ServedSkillFile = typeof ServedSkillFile.Type;

export const ServedSkillsView = Schema.Struct({
  supported: Schema.Boolean,
  /** The relay this machine installs from; null while it has not opted in. */
  relayOrigin: Schema.NullOr(Schema.String),
  /** Null while not opted in, and in a preview. */
  state: Schema.NullOr(ServedSetupState),
  installedSha: Schema.NullOr(Schema.String),
  offeredSha: Schema.NullOr(Schema.String),
  /** Every file that is not up to date. */
  files: Schema.Array(ServedSkillFile),
  /** Every file that matches the served set. */
  current: Schema.Array(
    Schema.Struct({ skill: Schema.String, provider: Schema.Literals(setupSyncProviders) }),
  ),
  /** The relay's newest set did not match its hash, so nothing was taken from it. */
  rejected: Schema.optionalKey(Schema.Boolean),
});
export type ServedSkillsView = typeof ServedSkillsView.Type;

export const ServedSkillsInput = Schema.Union([
  /** With `relayOrigin`, a machine that has not opted in also asks what that relay offers. */
  Schema.Struct({
    kind: Schema.Literal("status"),
    relayOrigin: Schema.optionalKey(Schema.String),
  }),
  /** The hash of the set that relay offers now, whether or not this machine installs it. */
  Schema.Struct({ kind: Schema.Literal("offer"), relayOrigin: Schema.String }),
  /** Turns it off and puts back what was there before. */
  Schema.Struct({ kind: Schema.Literal("disable") }),
  /** Lists what turning it on would write. Writes nothing. */
  Schema.Struct({ kind: Schema.Literal("preview"), relayOrigin: Schema.String }),
  /** Opts this machine in, for the set the preview showed. */
  Schema.Struct({
    kind: Schema.Literal("enable"),
    relayOrigin: Schema.String,
    bundleSha: Schema.String,
    /** The paths the preview marked `replace`. Any other file the person has stays theirs. */
    replace: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  /** Replaces one drifted file with the served version, after backing it up. */
  Schema.Struct({ kind: Schema.Literal("takeLatest"), path: Schema.String }),
  /** Keeps one drifted file as it is until the company changes that skill again. */
  Schema.Struct({ kind: Schema.Literal("keepMine"), path: Schema.String }),
]);
export type ServedSkillsInput = typeof ServedSkillsInput.Type;

export class ServedSkillsError extends Schema.TaggedError<ServedSkillsError>()(
  "ServedSkillsError",
  {
    /** `rejected`: the download does not match what the company published. */
    reason: Schema.Literals([
      "unavailable",
      "unsupported",
      "stale",
      "busy",
      "refused",
      "rejected",
      "failed",
    ]),
  },
) {}

export const servedSkillsMethod = "server.banneretServedSkills";
export const servedSkillsRpc = Rpc.make(servedSkillsMethod, {
  payload: ServedSkillsInput,
  success: ServedSkillsView,
  error: Schema.Union([EnvironmentAuthorizationError, ServedSkillsError]),
});
