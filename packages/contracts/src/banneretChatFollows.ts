// Banneret Hub: "What this chat follows" (`memory.chatFollows`): the instruction files a chat's
// provider reads, in order, then the Hub's memory rules and the company's rules
// (docs/hub/map/skills-and-instructions.md#what-this-chat-follows). It carries no file contents.
import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";
import { CompanyMemoryRule, MemoryBoxes, ToolSettingValue } from "./banneretThreadSettings.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

const level = Schema.Literals(["managed", "user", "project", "subdirectory"]);

export const ChatInstructionFile = Schema.Struct({
  path: Schema.String,
  level,
  /**
   * `loaded`, `cut` (only its start is read) and `skipped` follow the provider's size limit.
   * `empty` is picked but adds nothing. `onDemand` waits for a matching file. `notLoaded` is a file
   * the provider does not read from this chat's folder. `unknown`: its profile cannot say.
   */
  state: Schema.Literals(["loaded", "cut", "skipped", "empty", "onDemand", "notLoaded", "unknown"]),
  bytes: NonNegativeInt,
  /** How many of `bytes` are read, when the file is cut. */
  loadedBytes: Schema.optionalKey(NonNegativeInt),
  /** The file whose import, or whose setting, brought this one in. */
  importedBy: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});
export type ChatInstructionFile = typeof ChatInstructionFile.Type;

export const ChatInstructionCheck = Schema.Struct({
  /** `remote`: `path` is a web address the provider is set to read. The Hub does not fetch it. */
  kind: Schema.Literals(["providerOnlyText", "overLimit", "notLoaded", "differ", "remote"]),
  path: Schema.String,
  line: Schema.optionalKey(PositiveInt),
  detail: Schema.String,
});
export type ChatInstructionCheck = typeof ChatInstructionCheck.Type;

const memoryRule = Schema.Struct({
  key: Schema.String,
  text: Schema.String,
  kind: Schema.String,
  layer: Schema.Literals(["project", "workspace", "personal"]),
  /** One of the person's standing rules. */
  standing: Schema.Boolean,
  /** Sent only once the chat touches a matching path. */
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ChatFollows = Schema.Struct({
  provider: Schema.Struct({
    driver: ProviderDriverKind,
    name: Schema.String,
    /** False when no profile describes this provider, so no file is listed for it. */
    profile: Schema.Boolean,
  }),
  startFolder: Schema.NullOr(Schema.String),
  /** The files read, in the order the provider reads them, then the rest. */
  files: Schema.Array(ChatInstructionFile),
  /** Levels the provider's profile cannot answer for. This is different from having no files. */
  unknownLevels: Schema.Array(level),
  checks: Schema.Array(ChatInstructionCheck),
  memory: Schema.Struct({
    /** The Hub memory boxes the chat's agent reads. Empty when Hub memory is off for it. */
    boxes: MemoryBoxes,
    /** Confirmed rules, in the order they are sent; path rules come last. */
    rules: Schema.Array(memoryRule),
    /** Notes left out of the index for lack of room. */
    omitted: NonNegativeInt,
    /** Whether the Hub asked the provider's own learned memory to stay off in this session. */
    providerMemory: Schema.Literals(["asConfigured", "offRequested", "unknown"]),
  }),
  /** Null outside a company workspace. */
  company: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      /** Whether a file the chat loads sends the agent to the company's join page. */
      joinPageLinked: Schema.Boolean,
      /** `unreadable` means the Hub fails closed: every tool asks. */
      policy: Schema.Literals(["readable", "unreadable"]),
      tools: Schema.Array(
        Schema.Struct({ id: Schema.String, value: ToolSettingValue, locked: Schema.Boolean }),
      ),
      /** The company's memory rule for this chat's role. */
      memory: Schema.optionalKey(CompanyMemoryRule),
    }),
  ),
});
export type ChatFollows = typeof ChatFollows.Type;
