import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { ContextHandoffId, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "./orchestrationV2.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { memoryProviderFilesRequest, memoryProviderFilesView } from "./banneretMemoryFiles.ts";
import { ChatFollows } from "./banneretChatFollows.ts";
import { TaskLeaseError } from "./taskLeases.ts";

const error = Schema.Union([EnvironmentAuthorizationError, TaskLeaseError]);
const bounded = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
export const MemoryMode = Schema.Literals(["layered", "banneret_only"]);
export type MemoryMode = typeof MemoryMode.Type;
const memoryModeWorkspace = Schema.NullOr(bounded(256));
const memoryImportProvider = Schema.Literals(["Claude", "Codex"]);
const providerImport = Schema.Struct({
  workspaceId: memoryModeWorkspace,
  provider: memoryImportProvider,
  files: Schema.Array(Schema.Struct({ name: bounded(255), content: bounded(65536) })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
  ),
  /** Marks the notes this import dialog stages, so asking again recognises them. */
  batch: bounded(64),
  /** Null previews. A preview's `review` stages exactly the proposals and destination it showed. */
  review: Schema.NullOr(bounded(64)),
});
export type MemoryProviderImport = typeof providerImport.Type;
const launchMode = Schema.Literals(["layered", "unconfirmed", "unavailable"]);
const modeView = Schema.Struct({
  mode: MemoryMode,
  updatedAt: Schema.NullOr(Schema.String),
  unavailable: Schema.NullOr(Schema.String),
});
const conflictSource = Schema.Struct({
  key: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  text: Schema.String,
  source: Schema.String,
  /** The box the note is in, for a key held in two boxes. */
  layer: Schema.optional(Schema.Literals(["project", "workspace", "personal"])),
});
const contradiction = Schema.Struct({
  id: Schema.String,
  a: Schema.Struct({ ...conflictSource.fields, key: Schema.String, version: Schema.String }),
  b: conflictSource,
});
export type MemoryContradiction = typeof contradiction.Type;
const reviewAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["confirm", "keep", "pin", "unpin", "refresh", "remove", "dismiss"]),
  }),
  Schema.Struct({
    kind: Schema.Literals(["edit", "editConfirm", "editKeep"]),
    text: bounded(4096),
  }),
  Schema.Struct({
    kind: Schema.Literal("resolveConflict"),
    id: bounded(64),
    choice: Schema.Literals(["keepA", "keepB"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("scopeConflict"),
    id: bounded(64),
    scopeA: bounded(128),
    scopeB: bounded(128),
  }),
  Schema.Struct({ kind: Schema.Literal("editConflict"), id: bounded(64), text: bounded(4096) }),
  Schema.Struct({ kind: Schema.Literal("flag"), reason: bounded(512) }),
]);
export type MemoryReviewAction = typeof reviewAction.Type;
const reviewNote = Schema.Struct({
  origin: Schema.optional(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      turn: Schema.optional(Schema.String),
    }),
  ),
  previousSkill: Schema.optional(Schema.String),
  alternative: Schema.optional(Schema.String),
  /** Where `alternative` came from: the relay copy, or the Git copy when absent. */
  alternativeSource: Schema.optional(Schema.Literal("relay")),
  key: Schema.String,
  text: Schema.String,
  kind: Schema.String,
  scope: Schema.String,
  trust: Schema.String,
  source: Schema.String,
  batch: Schema.optional(Schema.String),
  captureBatch: Schema.optional(Schema.String),
  file: Schema.optional(Schema.String),
  pathGlobs: Schema.optional(Schema.Array(Schema.String)),
  providers: Schema.optional(Schema.Array(Schema.String)),
  why: Schema.String,
  flaggedBy: Schema.String,
  reason: Schema.String,
  version: Schema.String,
  /** The workspace store and project this row was read from, so a screen drops rows from another place. */
  place: Schema.optional(Schema.String),
  /** Set on a proposal that came through the funnel: where it came from and why it is in the queue. */
  funnel: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["candidate", "correction", "own"]),
      chain: Schema.Array(
        Schema.Struct({
          role: Schema.Literals(["chat", "subagent", "projectOrchestrator", "main"]),
          threadId: Schema.String,
          title: Schema.String,
        }),
      ),
      seen: Schema.Int,
      reason: Schema.String,
      /**
       * The layers Change offers: those the chat that sent it ticked and the company allows, other than
       * the one it saves into now. The server checks a change against the same list.
       */
      changeTo: Schema.optional(
        Schema.Array(Schema.Literals(["project", "workspace", "personal"])),
      ),
    }),
  ),
});
export type MemoryReviewNote = typeof reviewNote.Type;
const candidateFields = {
  place: Schema.String,
  key: Schema.String,
  text: Schema.String,
  kind: Schema.String,
  scope: Schema.String,
  why: Schema.String,
  reason: Schema.String,
  seen: Schema.Int,
  chain: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["chat", "subagent", "projectOrchestrator", "main"]),
      threadId: Schema.String,
      title: Schema.String,
    }),
  ),
};
const droppedCandidate = Schema.Struct({
  ...candidateFields,
  droppedAt: Schema.Int,
  expiresAt: Schema.Int,
});
const memoryProposalConfirmation = Schema.Struct({ id: bounded(64), expiresAt: NonNegativeInt });
export type MemoryProposalConfirmation = typeof memoryProposalConfirmation.Type;
const memoryConfirmProposalsInput = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    notes: Schema.Array(Schema.Struct({ key: Schema.String, version: bounded(64) })).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({ threadId: ThreadId, confirmationId: bounded(64) }),
]);
export type MemoryConfirmProposalsInput = typeof memoryConfirmProposalsInput.Type;
/** A confirmed note about the person that sits in a company workspace, so it may move to Personal. */
const personalCandidate = Schema.Struct({
  key: Schema.String,
  version: Schema.String,
  text: Schema.String,
  /** `user` is about the person; `feedback` is how they like to work. */
  about: Schema.Literals(["user", "feedback"]),
});
export type MemoryPersonalCandidate = typeof personalCandidate.Type;
const noteKeys = Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(256));
/**
 * Change, the layer a queued proposal saves into. The cases with a `kind` move confirmed notes about
 * the person out of a company workspace: one call for both, for the server's RPC type-depth limit.
 */
const retargetInput = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    key: Schema.String,
    version: bounded(64),
    scope: Schema.Literals(["project", "workspace", "personal"]),
  }),
  Schema.Struct({
    threadId: ThreadId,
    kind: Schema.Literal("toPersonal"),
    notes: Schema.Array(
      Schema.Struct({ key: Schema.String, version: Schema.String.check(Schema.isMaxLength(64)) }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
  /** Closes the card that offers the move, for good. */
  Schema.Struct({ threadId: ThreadId, kind: Schema.Literal("keepHere") }),
  /** Undo: moves back notes that `toPersonal` moved, and no others. */
  Schema.Struct({ threadId: ThreadId, kind: Schema.Literal("undo"), keys: noteKeys }),
]);
export type MemoryRetargetInput = typeof retargetInput.Type;
export const memoryReviewInput = Schema.Struct({
  threadId: ThreadId,
  key: Schema.String,
  version: Schema.String,
  action: reviewAction,
});
const preferences = Schema.Struct({
  folders: Schema.Array(bounded(4096)).check(Schema.isMaxLength(8)),
  nudges: Schema.Boolean,
  watcher: Schema.optional(
    Schema.Struct({
      enabled: Schema.Boolean,
      muted: Schema.Array(bounded(96)).check(Schema.isMaxLength(256)),
    }),
  ),
});
export type MemoryPreferencesInput = typeof preferences.Type;
export const WorkflowJudgment = Schema.Struct({
  summary: bounded(1200),
  setup: Schema.NullOr(bounded(512)),
  rule: Schema.NullOr(bounded(512)),
  draft: Schema.NullOr(Schema.Struct({ title: bounded(120), body: bounded(1200) })),
});
const workflowReport = Schema.Struct({
  reviewing: Schema.optional(Schema.Boolean),
  /** The main chat's Memory value does not cover a note the review would name, so it is not sent. */
  paused: Schema.optional(Schema.Literal("memoryScope")),
  judgment: Schema.optional(WorkflowJudgment),
  topRule: Schema.NullOr(Schema.String),
  topCount: Schema.Int,
  proposalKey: Schema.NullOr(Schema.String),
  failures: Schema.Int,
  approvals: Schema.Int,
  disputed: Schema.Int,
  corrections: Schema.Int,
  created: Schema.Int,
  retries: Schema.Int,
  proposed: Schema.Int,
  contested: Schema.Int,
  stale: Schema.Int,
  fired: Schema.Int,
  acknowledged: Schema.Int,
  pending: Schema.Boolean,
});
const workflowState = Schema.Struct({
  relayOrigin: Schema.optional(Schema.String),
  weekly: Schema.Boolean,
  report: Schema.NullOr(workflowReport),
});
const providerSwitchSide = Schema.Struct({
  name: Schema.String,
  /** False when the Hub cannot say which instruction files this provider reads. */
  integrated: Schema.Boolean,
  project: Schema.NullOr(Schema.String),
  personal: Schema.NullOr(Schema.String),
});
const switchNotice = Schema.Struct({
  from: providerSwitchSide,
  to: providerSwitchSide,
  /** Null when this chat's agent is not given the note index. */
  notes: Schema.NullOr(NonNegativeInt),
  /** How much of the earlier conversation the handoff took along, when it is recorded. */
  carried: Schema.NullOr(Schema.Struct({ items: NonNegativeInt, of: NonNegativeInt })),
  /** Set only for a picked switch on a main or project orchestrator: a switch draft may be asked for. */
  continuity: Schema.optional(Schema.Boolean),
});
const switchDraftInput = Schema.Struct({
  threadId: ThreadId,
  /** The account that ran the chat's last turn, and the account and model picked for the next one. */
  fromInstanceId: ProviderInstanceId,
  toInstanceId: ProviderInstanceId,
  toModel: bounded(256),
  action: Schema.Literals(["preview", "generate", "validate"]),
  /** Also read the person's own finished turns that chat memory holds no record of. Off unless set. */
  includeEarlier: Schema.optional(Schema.Boolean),
  /** From `preview`; `generate` and `validate` are refused without the current one. */
  revision: Schema.optional(bounded(64)),
  /** The account and model the person picked to write the draft. `generate` only. */
  instanceId: Schema.optional(ProviderInstanceId),
  model: Schema.optional(bounded(256)),
  consent: Schema.optional(Schema.Boolean),
});
const switchDraft = Schema.Struct({
  status: Schema.Literals(["ready", "generated", "blocked", "stale", "failed"]),
  /** Set when `ready` or `generated`, also with nothing selected; also kept on a refused write. */
  revision: Schema.String,
  /** For `ready` and `generated`, what is read and left out; otherwise why there is no draft. */
  scope: Schema.String,
  /** Only a known remedy may be displayed for a refusal. */
  remedy: Schema.optional(
    Schema.Literals([
      "account_required",
      "account_changed",
      "account_unavailable",
      "selection_conflict",
      "usage_held",
      "workspace_unknown",
      "quota",
      "model_unavailable",
      "scanner_unavailable",
      "policy",
    ]),
  ),
  /** Incomplete history needs a visible warning even while the details are collapsed. */
  warning: Schema.optional(Schema.String),
  /** Messages the draft reads. */
  count: NonNegativeInt,
  text: Schema.optional(Schema.String),
});
export type SwitchDraftInput = typeof switchDraftInput.Type;
export type SwitchDraft = typeof switchDraft.Type;
export type SwitchNotice = typeof switchNotice.Type;
export type ProviderSwitchSide = typeof providerSwitchSide.Type;

/** The title the server gives a handoff made because the thread changed provider instance. */
const PROVIDER_HANDOFF_TITLE = "Provider handoff";
export const isProviderHandoff = (item: { readonly title?: string | null }) =>
  item.title === PROVIDER_HANDOFF_TITLE;

/**
 * The instances a provider handoff went between, or null for a fork, merge-back or recovery row.
 * Two instances can run the same provider, so the caller compares their drivers.
 */
export function providerHandoffEnds(
  item: Pick<
    Extract<OrchestrationV2TurnItem, { type: "handoff" }>,
    "title" | "status" | "runId" | "strategy" | "fromProviderInstanceIds" | "toProviderInstanceId"
  >,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "providerInstanceId">>,
): { from: ProviderInstanceId; to: ProviderInstanceId; resumed: boolean } | null {
  if (!isProviderHandoff(item) || item.status === "failed") return null;
  const to = item.toProviderInstanceId;
  // A retry also covers the target's own failed run, which is not where the thread came from.
  const sources = item.fromProviderInstanceIds.filter((id) => id !== to);
  const ordinal = runs.find((run) => run.id === item.runId)?.ordinal ?? Infinity;
  // The handoff lists its sources in first-use order. The latest run says which one was last.
  const last = runs
    .filter((run) => run.ordinal <= ordinal && sources.includes(run.providerInstanceId))
    .reduce<(typeof runs)[number] | undefined>(
      (best, run) => (best === undefined || run.ordinal > best.ordinal ? run : best),
      undefined,
    );
  const from = last?.providerInstanceId ?? sources.at(-1);
  return from === undefined
    ? null
    : { from, to, resumed: item.strategy === "delta_since_target_last_seen" };
}

const relayCopyCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const relayCopyView = Schema.Struct({
  state: Schema.Literals(["unavailable", "off", "active", "paused"]),
  status: Schema.String,
  error: Schema.optional(Schema.String),
  /** A setup or restore step waiting for the person. */
  pendingId: Schema.optional(Schema.String),
  /** Shown once at setup. The Hub never stores it. */
  phrase: Schema.optional(Schema.RedactedFromValue(Schema.String)),
  preview: Schema.optional(
    Schema.Struct({
      restore: relayCopyCount,
      same: relayCopyCount,
      review: relayCopyCount,
      upload: relayCopyCount,
      unreadable: relayCopyCount,
    }),
  ),
});
export type MemoryRelayCopyView = typeof relayCopyView.Type;
const relayCopyInput = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literals(["read", "setup", "sync", "pause", "resume", "remove"]),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literals(["cancel", "restore"]),
    pendingId: bounded(64),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("confirm"),
    pendingId: bounded(64),
    acknowledged: Schema.Literal(true),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("unlock"),
    phrase: Schema.RedactedFromValue(bounded(512)),
  }),
]);
export type MemoryRelayCopyInput = typeof relayCopyInput.Type;

/** `memory.setRepo` answers this until the person confirms a remote the Hub cannot check. */
export const MEMORY_REMOTE_UNCONFIRMED =
  "Confirm that this repository is private before copying notes to it.";

/** What `memory.sync` answers when the copy is up to date. */
export const MEMORY_SYNCED = "Memory synced.";
/** `memory.gitCopyKey` answers this error when the phrase is not the repository's. */
export const MEMORY_PHRASE_REFUSED = "This recovery phrase does not open the repository.";

const gitKeyView = Schema.Struct({
  /** `locked`: the copy is encrypted and this machine needs its recovery phrase. */
  state: Schema.Literals(["off", "on", "locked"]),
  status: Schema.String,
  /**
   * Why the last sync wrote nothing: the repository lost its encryption, a file in it was changed,
   * or a newer Hub encrypted it.
   */
  stopped: Schema.optional(Schema.Literals(["missing", "altered", "newer"])),
  error: Schema.optional(Schema.String),
  /** A new key waiting for the person to say they saved its phrase. */
  pendingId: Schema.optional(Schema.String),
  /** Shown once. The Hub never stores it. */
  phrase: Schema.optional(Schema.RedactedFromValue(Schema.String)),
});
export type MemoryGitKeyView = typeof gitKeyView.Type;
const gitKeyInput = Schema.Union([
  Schema.Struct({ threadId: ThreadId, action: Schema.Literals(["read", "setup", "rotate"]) }),
  Schema.Struct({ threadId: ThreadId, action: Schema.Literal("cancel"), pendingId: bounded(64) }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("confirm"),
    pendingId: bounded(64),
    acknowledged: Schema.Literal(true),
  }),
  Schema.Struct({
    threadId: ThreadId,
    action: Schema.Literal("unlock"),
    phrase: Schema.RedactedFromValue(bounded(512)),
  }),
]);
export type MemoryGitKeyInput = typeof gitKeyInput.Type;

const personalNoteIdentity = { key: bounded(256), version: Schema.String };
const personalNotesRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    kind: Schema.Literal("add"),
    noteKind: Schema.Literals(["rule", "fact", "preference"]),
    text: bounded(4096),
    pathGlobs: Schema.optional(Schema.Array(bounded(256)).check(Schema.isMaxLength(16))),
  }),
  Schema.Struct({
    kind: Schema.Literal("edit"),
    ...personalNoteIdentity,
    text: bounded(4096),
  }),
  Schema.Struct({
    kind: Schema.Literals(["pin", "unpin", "delete"]),
    ...personalNoteIdentity,
  }),
  Schema.Struct({ kind: Schema.Literal("undo"), undoId: bounded(64) }),
]);
export type PersonalNotesRequest = typeof personalNotesRequest.Type;

export const MEMORY_RPCS = [
  Rpc.make("memory.personalNotes", {
    payload: personalNotesRequest,
    success: Schema.Struct({
      person: Schema.Boolean,
      notes: Schema.Array(reviewNote),
      deleted: Schema.NullOr(Schema.Struct({ undoId: Schema.String, expiresAt: NonNegativeInt })),
    }),
    error,
  }),
  Rpc.make("memory.workflow", {
    payload: Schema.Struct({
      threadId: ThreadId,
      action: Schema.Literals([
        "read",
        "run",
        "enable",
        "disable",
        "dismiss",
        "propose",
        "rule",
        "setup",
      ]),
      created: Schema.optional(Schema.Int),
    }),
    success: workflowState,
    error,
  }),
  Rpc.make("memory.workflowNeeds", {
    payload: Schema.Struct({ workspaceId: bounded(256) }),
    success: Schema.NullOr(ThreadId),
    error,
  }),
  Rpc.make("memory.repoSetting", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Struct({
      url: Schema.String,
      projects: Schema.Boolean,
      enterprise: Schema.Boolean,
      status: Schema.String,
    }),
    error,
  }),
  Rpc.make("memory.setRepo", {
    payload: Schema.Struct({
      threadId: ThreadId,
      url: Schema.String.check(Schema.isMaxLength(2048)),
      projects: Schema.Boolean,
      /** The person's own word that a non-GitHub remote is private. */
      privateConfirmed: Schema.optional(Schema.Boolean),
    }),
    success: Schema.String,
    error,
  }),
  Rpc.make("memory.gitCopyKey", { payload: gitKeyInput, success: gitKeyView, error }),
  Rpc.make("memory.sync", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.String,
    error,
  }),
  Rpc.make("memory.relayCopy", { payload: relayCopyInput, success: relayCopyView, error }),
  Rpc.make("memory.preferences", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: preferences,
    error,
  }),
  Rpc.make("memory.configure", {
    payload: Schema.Struct({ threadId: ThreadId, ...preferences.fields }),
    success: Schema.Void,
    error,
  }),
  Rpc.make("memory.confirmProposals", {
    payload: memoryConfirmProposalsInput,
    success: Schema.NullOr(memoryProposalConfirmation),
    error,
  }),
  Rpc.make("memory.importFile", {
    payload: Schema.Struct({
      threadId: ThreadId,
      name: bounded(255),
      content: bounded(65536),
      batch: bounded(64),
    }),
    success: Schema.Struct({ proposed: Schema.Int, skipped: Schema.Int, reason: Schema.String }),
    error,
  }),
  Rpc.make("memory.exportFiles", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Array(Schema.Struct({ name: Schema.String, content: Schema.String })),
    error,
  }),
  Rpc.make("memory.targets", {
    payload: Schema.Struct({}),
    success: Schema.Array(ThreadId),
    error,
  }),
  Rpc.make("memory.switchNotice", {
    payload: Schema.Struct({
      threadId: ThreadId,
      from: ProviderDriverKind,
      to: ProviderDriverKind,
      /** The handoff a switch recorded. Left out while the switch is only picked. */
      handoffId: Schema.optional(ContextHandoffId),
    }),
    success: switchNotice,
    error,
  }),
  /** A hand-off draft of an orchestrator's chat before an account switch. Person only; sends nothing. */
  Rpc.make("memory.switchDraft", { payload: switchDraftInput, success: switchDraft, error }),
  Rpc.make("memory.summary", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(
      Schema.Struct({
        reminders: Schema.optional(
          Schema.Struct({
            contradictions: Schema.optional(Schema.Array(contradiction)),
            fired: Schema.Int,
            acknowledged: Schema.Int,
            contested: Schema.Int,
            latest: Schema.Array(
              Schema.Struct({
                key: Schema.String,
                text: Schema.String,
                source: Schema.String,
                trust: Schema.String,
              }),
            ),
          }),
        ),
        /** Keys held in two boxes: the thread follows the more specific one until the person chooses. */
        layerConflicts: Schema.optional(Schema.Array(contradiction)),
        /** Where these counts were read: the workspace store and project, from server state. */
        place: Schema.optional(Schema.String),
        /** True only for a server-verified person's session: the only one that may confirm or change notes. */
        person: Schema.optional(Schema.Boolean),
        /** Proposals this chat sent to its orchestrator, and candidates its orchestrator dropped (the person's view). */
        sent: Schema.optional(Schema.Int),
        dropped: Schema.optional(Schema.Int),
        main: Schema.optional(Schema.Boolean),
        cardsOnly: Schema.optional(Schema.Boolean),
        /**
         * At the main orchestrator of a company workspace: the notes that may move to Personal, and
         * whether the one card offering them is still unanswered.
         */
        promote: Schema.optional(
          Schema.Struct({ offer: Schema.Boolean, notes: Schema.Array(personalCandidate) }),
        ),
        total: Schema.Int,
        proposed: Schema.Int,
        disputed: Schema.Int,
        omitted: Schema.optional(Schema.Int),
      }),
    ),
    error,
  }),
  /** What this chat follows: instruction files in order, memory rules, company rules. Person only. */
  Rpc.make("memory.chatFollows", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: ChatFollows,
    error,
  }),
  Rpc.make("memory.skills", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        layer: Schema.String,
        locked: Schema.Boolean,
        trust: Schema.String,
      }),
    ),
    error,
  }),
  Rpc.make("memory.list", {
    payload: Schema.Struct({
      threadId: ThreadId,
      pendingOnly: Schema.Boolean,
      forTimeline: Schema.optional(Schema.Boolean),
    }),
    success: Schema.Array(reviewNote),
    error,
  }),
  Rpc.make("memory.review", { payload: memoryReviewInput, success: Schema.Void, error }),
  /** Candidates an orchestrator dropped, still inside their keep time. */
  Rpc.make("memory.dropped", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Array(droppedCandidate),
    error,
  }),
  /** Candidates this orchestrator is still holding, before it forwards or drops them. */
  Rpc.make("memory.held", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.Array(Schema.Struct(candidateFields)),
    error,
  }),
  /** This chat's own running summary, written by memory: the Memory page shows it read-only. */
  Rpc.make("memory.chatSummary", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(Schema.Struct({ place: Schema.String, text: Schema.String })),
    error,
  }),
  /** Change, and the move of notes about the person to Personal. `failed` are the keys that stayed. */
  Rpc.make("memory.retarget", {
    payload: retargetInput,
    success: Schema.Struct({ failed: Schema.Array(Schema.String) }),
    error,
  }),
  /** + New note: a confirmed note the person wrote, "added by you". */
  Rpc.make("memory.addNote", {
    payload: Schema.Struct({
      threadId: ThreadId,
      scope: Schema.Literals(["project", "workspace", "personal"]),
      text: bounded(4096),
      kind: Schema.Literals(["rule", "fact", "preference"]),
      pathGlobs: Schema.optional(Schema.Array(bounded(256)).check(Schema.isMaxLength(16))),
    }),
    success: Schema.Struct({ key: Schema.String }),
    error,
  }),
  /** Delete with Undo: the note is kept for a few seconds and `memory.undoDelete` brings it back. */
  Rpc.make("memory.deleteNote", {
    payload: Schema.Struct({ threadId: ThreadId, key: Schema.String, version: bounded(64) }),
    success: Schema.Struct({ undoId: Schema.String, expiresAt: NonNegativeInt }),
    error,
  }),
  Rpc.make("memory.undoDelete", {
    payload: Schema.Struct({ threadId: ThreadId, undoId: bounded(64) }),
    success: Schema.Void,
    error,
  }),
  /** The person puts a dropped candidate back into the queue. */
  Rpc.make("memory.restoreDropped", {
    payload: Schema.Struct({ threadId: ThreadId, key: Schema.String }),
    success: Schema.Void,
    error,
  }),
  /** Provider files: what they already have, and notes imported by link. Person only. */
  Rpc.make("memory.providerFiles", {
    payload: memoryProviderFilesRequest,
    success: memoryProviderFilesView,
    error,
  }),
  Rpc.make("memory.importProvider", {
    payload: providerImport,
    success: Schema.Struct({
      review: Schema.String,
      /** The orchestrator that reviews the proposals, and the project its project notes go to. */
      destination: Schema.Struct({
        orchestrator: Schema.String,
        main: Schema.Boolean,
        project: Schema.NullOr(Schema.String),
      }),
      /** The notes this import would add. Empty on a submission. */
      proposals: Schema.Array(
        Schema.Struct({
          provider: memoryImportProvider,
          file: Schema.String,
          key: Schema.String,
          text: Schema.String,
          scope: Schema.Literals(["project", "workspace"]),
        }),
      ),
      /** Notes left out, and whole files refused. None of them is named. */
      duplicates: Schema.Int,
      conflicts: Schema.Int,
      personal: Schema.Int,
      rejected: Schema.Int,
      /** Notes this batch had already staged. */
      saved: Schema.Int,
      staged: Schema.Int,
      /** The submission no longer matched its review, so nothing was written. */
      changed: Schema.Boolean,
    }),
    error,
  }),
  Rpc.make("memory.getMode", {
    payload: Schema.Struct({ workspaceId: memoryModeWorkspace }),
    success: modeView,
    error,
  }),
  Rpc.make("memory.setMode", {
    payload: Schema.Struct({ workspaceId: memoryModeWorkspace, mode: MemoryMode }),
    success: modeView,
    error,
  }),
  Rpc.make("memory.sessionMode", {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(
      Schema.Struct({
        ...modeView.fields,
        session: Schema.NullOr(launchMode),
        sessionReason: Schema.NullOr(Schema.String),
        driver: Schema.NullOr(ProviderDriverKind),
      }),
    ),
    error,
  }),
  Rpc.make("memory.getSetting", { payload: Schema.Struct({}), success: Schema.Boolean, error }),
  Rpc.make("memory.setSetting", {
    payload: Schema.Struct({ enabled: Schema.Boolean }),
    success: Schema.Boolean,
    error,
  }),
  Rpc.make("skills.getSetting", { payload: Schema.Struct({}), success: Schema.Boolean, error }),
  Rpc.make("skills.setSetting", {
    payload: Schema.Struct({ enabled: Schema.Boolean }),
    success: Schema.Boolean,
    error,
  }),
] as const;

export const MEMORY_RPC_SCOPES = {
  "memory.personalNotes": AuthSettingsWriteScope,
  "memory.repoSetting": AuthSettingsWriteScope,
  "memory.setRepo": AuthSettingsWriteScope,
  "memory.gitCopyKey": AuthSettingsWriteScope,
  "memory.workflow": AuthSettingsWriteScope,
  "memory.workflowNeeds": AuthSettingsWriteScope,
  "memory.sync": AuthSettingsWriteScope,
  "memory.relayCopy": AuthSettingsWriteScope,
  "memory.configure": AuthSettingsWriteScope,
  "memory.preferences": AuthSettingsWriteScope,
  "memory.confirmProposals": AuthSettingsWriteScope,
  "memory.importFile": AuthSettingsWriteScope,
  "memory.exportFiles": AuthSettingsWriteScope,
  "memory.targets": AuthSettingsWriteScope,
  "memory.review": AuthSettingsWriteScope,
  "memory.dropped": AuthSettingsWriteScope,
  "memory.held": AuthSettingsWriteScope,
  "memory.chatSummary": AuthSettingsWriteScope,
  "memory.retarget": AuthSettingsWriteScope,
  "memory.addNote": AuthSettingsWriteScope,
  "memory.deleteNote": AuthSettingsWriteScope,
  "memory.undoDelete": AuthSettingsWriteScope,
  "memory.restoreDropped": AuthSettingsWriteScope,
  "memory.chatFollows": AuthSettingsWriteScope,
  "memory.skills": AuthOrchestrationOperateScope,
  "memory.list": AuthOrchestrationOperateScope,
  "memory.switchNotice": AuthOrchestrationOperateScope,
  "memory.switchDraft": AuthSettingsWriteScope,
  "memory.summary": AuthOrchestrationOperateScope,
  "memory.importProvider": AuthSettingsWriteScope,
  "memory.providerFiles": AuthSettingsWriteScope,
  "memory.getMode": AuthOrchestrationReadScope,
  "memory.setMode": AuthSettingsWriteScope,
  "memory.sessionMode": AuthOrchestrationReadScope,
  "memory.getSetting": AuthOrchestrationReadScope,
  "memory.setSetting": AuthSettingsWriteScope,
  "skills.getSetting": AuthOrchestrationReadScope,
  "skills.setSetting": AuthSettingsWriteScope,
} as const;

export const MEMORY_RPC_AGGREGATES = {
  "memory.personalNotes": "leases",
  "memory.repoSetting": "leases",
  "memory.setRepo": "leases",
  "memory.gitCopyKey": "leases",
  "memory.workflow": "leases",
  "memory.workflowNeeds": "leases",
  "memory.sync": "leases",
  "memory.relayCopy": "leases",
  "memory.configure": "leases",
  "memory.preferences": "leases",
  "memory.confirmProposals": "leases",
  "memory.importFile": "leases",
  "memory.exportFiles": "leases",
  "memory.targets": "leases",
  "memory.review": "leases",
  "memory.dropped": "leases",
  "memory.held": "leases",
  "memory.chatSummary": "leases",
  "memory.retarget": "leases",
  "memory.addNote": "leases",
  "memory.deleteNote": "leases",
  "memory.undoDelete": "leases",
  "memory.restoreDropped": "leases",
  "memory.chatFollows": "leases",
  "memory.skills": "leases",
  "memory.list": "leases",
  "memory.switchNotice": "leases",
  "memory.switchDraft": "leases",
  "memory.summary": "leases",
  "memory.importProvider": "leases",
  "memory.providerFiles": "leases",
  "memory.getMode": "leases",
  "memory.setMode": "leases",
  "memory.sessionMode": "leases",
  "memory.getSetting": "leases",
  "memory.setSetting": "leases",
  "skills.getSetting": "leases",
  "skills.setSetting": "leases",
} as const;
