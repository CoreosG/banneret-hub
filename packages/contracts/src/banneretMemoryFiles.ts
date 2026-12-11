// Banneret Hub: provider files and memory (`memory.providerFiles`). One call with a union request, for
// the server's RPC type-depth limit. See docs/hub/map/memory.md#provider-files.
import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";

const bounded = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const provider = Schema.Literals(["Claude", "Codex"]);
const layer = Schema.Literals(["workspace", "personal"]);
const note = { threadId: ThreadId, layer, key: bounded(256) };
/** Another project of the workspace whose files are meant. Only the main orchestrator names one. */
const project = { projectId: Schema.optionalKey(ProjectId) };
const source = { threadId: ThreadId, source: bounded(8192), ...project };

/** The error detail when the secret list matches a file: nothing of it is shown or stored. */
export const MEMORY_SECRET_REFUSED =
  "Refused: this note appears to contain a token, password or private key.";
/** The error detail when a file changed between its preview and the import. */
export const MEMORY_FILE_CHANGED = "The file changed since you saw it. Preview it again.";

export const memoryProviderFilesRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), threadId: ThreadId, ...project }),
  /** Turns matching on or off for this machine. Off by default. */
  Schema.Struct({
    kind: Schema.Literal("setMatching"),
    threadId: ThreadId,
    enabled: Schema.Boolean,
  }),
  /** Send anyway: the note goes to this provider although its own files have it. */
  Schema.Struct({
    kind: Schema.Literal("sendAnyway"),
    ...note,
    provider,
    on: Schema.Boolean,
  }),
  /** Shows what a file would import. Nothing is stored. */
  Schema.Struct({ kind: Schema.Literal("preview"), ...source }),
  /** The person confirms rules from a preview. `digest` is the file as they saw it. */
  Schema.Struct({
    kind: Schema.Literal("import"),
    ...source,
    digest: bounded(64),
    lines: Schema.Array(NonNegativeInt).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
  /** The person takes the source's new wording into a linked note. */
  Schema.Struct({
    kind: Schema.Literal("update"),
    ...note,
    version: bounded(64),
    digest: bounded(64),
    line: NonNegativeInt,
  }),
  /** The note stays and no longer follows its source. */
  Schema.Struct({ kind: Schema.Literal("unlink"), ...note }),
]);
export type MemoryProviderFilesRequest = typeof memoryProviderFilesRequest.Type;

export const memoryProviderFilesView = Schema.Struct({
  matching: Schema.Boolean,
  /**
   * For the main orchestrator: the projects of its workspace it can import from. `current` marks
   * the one `sources` belongs to; none is marked for No project.
   */
  projects: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: ProjectId, title: Schema.String, current: Schema.Boolean })),
  ),
  /** The provider files found on this machine for that project, and the person's own. */
  sources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      provider,
      file: Schema.String,
      learned: Schema.Boolean,
      /** A file in the person's home folder, imported into their Personal notes. */
      personal: Schema.Boolean,
    }),
  ),
  /** Notes a provider's files already have: "also in" and "sent to". */
  matches: Schema.Array(
    Schema.Struct({
      layer,
      key: Schema.String,
      alsoIn: Schema.Array(
        Schema.Struct({
          provider,
          file: Schema.String,
          line: NonNegativeInt,
          sendAnyway: Schema.Boolean,
        }),
      ),
      sentTo: Schema.Array(provider),
    }),
  ),
  /** Imported notes and whether their source still reads the same. */
  links: Schema.Array(
    Schema.Struct({
      layer,
      key: Schema.String,
      version: Schema.String,
      provider,
      file: Schema.String,
      line: NonNegativeInt,
      state: Schema.Literals(["current", "changed", "missing"]),
      /** The source's new wording, offered to the person. The note keeps its own until they take it. */
      change: Schema.NullOr(
        Schema.Struct({ digest: Schema.String, line: NonNegativeInt, text: Schema.String }),
      ),
    }),
  ),
  /**
   * Notes imported from another project's file that no longer follow it, because they were unlinked or
   * the project left the workspace. `file` names the project and file. Absent from older servers.
   */
  unlinked: Schema.optionalKey(
    Schema.Array(Schema.Struct({ layer, key: Schema.String, file: Schema.String })),
  ),
  preview: Schema.NullOr(
    Schema.Struct({
      source: Schema.String,
      digest: Schema.String,
      entries: Schema.Array(
        Schema.Struct({ line: NonNegativeInt, text: Schema.String, linked: Schema.Boolean }),
      ),
      /** Rules left out: too long, or refused by the secret list. */
      skipped: NonNegativeInt,
    }),
  ),
  imported: Schema.NullOr(Schema.Struct({ proposed: NonNegativeInt, skipped: NonNegativeInt })),
});
export type MemoryProviderFilesView = typeof memoryProviderFilesView.Type;
