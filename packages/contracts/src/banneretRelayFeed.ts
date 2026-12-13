import { ApprovalRequestAction, ApprovalRequestResult } from "./banneretApprovalRequests.ts";
import { PersonaFeature, PersonaHubAction, PersonaHubResult } from "./banneretPersonasHub.ts";
import { TaskLeaseTakeoverNotice } from "./taskLeases.ts";
import { RoleRef, Admission } from "./banneretChat.ts";
import { TeamPersonAction, TeamPersonResult } from "./banneretOffice.ts";
import { NeedsLocator } from "./banneretNeedsLocator.ts";
// Banneret Hub: Today, Needs you, the board, the map, the feed and one task from the company relay
// (docs/banneret/relay-v1). The server makes every relay call and reshapes the answers into the
// views below; clients never see the token or key. Relay failures are data, not errors, so a screen
// always has the last good answer and its age to show.
import * as Rpc from "effect/rpc/Rpc";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { ElsewhereOwners, WorkspacePlugin } from "./banneretCapabilityOwners.ts";
import * as Schema from "effect/Schema";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";
import { ThreadIssueKey } from "./issue.ts";
import type { OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";

import {
  ChatAsk,
  ChatRead,
  ChatNotice,
  RoleAction,
  ChatAction,
  ChannelResult,
} from "./banneretChat.ts";

export const BANNERET_RELAY_FEED_WS_METHODS = {
  chat: "banneretRelay.chat",
  roles: "banneretRelay.roles",
  today: "banneretRelay.today",
  linkedAgentActivity: "banneretRelay.linkedAgentActivity",
  needs: "banneretRelay.needs",
  feed: "banneretRelay.feed",
  retrySnapshot: "server.banneretRelayRetrySnapshot",
  room: "banneretRelay.teamRoom",
  agents: "banneretRelay.teamAgents",
  feedPage: "banneretRelay.feedPage",
  graveyardPage: "banneretRelay.graveyardPage",
  task: "banneretRelay.task",
  // Keep the larger WebSocket handler group below TypeScript's instantiation limit.
  approvalRequests: "server.banneretApprovalRequests",
  personas: "server.banneretPersonas",
  teamPerson: "server.banneretTeamPerson",
} as const;

/** Where an item opens: a thread on a machine. `machineLabel` is the relay's label for that machine. */
export const BanneretFeedDeepLink = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.optional(Schema.String),
  machineLabel: Schema.optional(Schema.String),
});
export type BanneretFeedDeepLink = typeof BanneretFeedDeepLink.Type;

const BanneretTaskActivity = Schema.Struct({
  taskId: Schema.String,
  environmentId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
});
export type BanneretTaskActivity = typeof BanneretTaskActivity.Type;

export const BanneretFeedPerson = Schema.Struct({ login: Schema.String });

export const BanneretFeedTask = Schema.Struct({
  /** The relay's id for the task; Stuck uses it to find the task's board. */
  id: Schema.optional(Schema.String),
  title: Schema.String,
  url: Schema.optional(Schema.String),
});

/** `kind` is an open set; an unknown kind is shown as a generic item. */
export const BanneretFeedNeedsItem = Schema.Struct({
  count: Schema.optional(Schema.Int),
  conversationId: Schema.optional(Schema.String),
  handleId: Schema.optional(Schema.String),
  owner: Schema.optional(BanneretFeedPerson),
  askId: Schema.optional(Schema.String),
  handoffId: Schema.optional(Schema.String),
  /** On a persona request's Needs item: the persona request it asks about. */
  personaRequestId: Schema.optional(Schema.String),
  step: Schema.optional(Schema.Literals(["waiting_release", "waiting_take"])),
  /** A hand-off item's goal. Text a person wrote: shown to the person, never to an agent. */
  goal: Schema.optional(Schema.String),
  ask: Schema.optional(ChatAsk),
  chatRead: Schema.optional(ChatRead),
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  recommendation: Schema.optional(Schema.String),
  from: Schema.optional(BanneretFeedPerson),
  url: Schema.optional(Schema.String),
  deepLink: Schema.optional(BanneretFeedDeepLink),
  /** Where the item opens. The server sets it on every item it reshapes. */
  locator: Schema.optional(NeedsLocator),
  createdAt: Schema.String,
});
export type BanneretFeedNeedsItem = typeof BanneretFeedNeedsItem.Type;

export const BanneretFeedNotMeasured = Schema.Struct({
  kind: Schema.optional(Schema.String),
  source: Schema.String,
  reason: Schema.String,
  since: Schema.String,
  /** One plain sentence naming the rule that failed, when the relay gives one. */
  detail: Schema.optional(Schema.String),
  /** The source's plain-words name from the relay's configuration, when it has one. */
  label: Schema.optional(Schema.String),
});
export type BanneretFeedNotMeasured = typeof BanneretFeedNotMeasured.Type;

const block = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    state: Schema.String,
    items: Schema.Array(item),
    notMeasured: Schema.Array(BanneretFeedNotMeasured),
  });

/** Where a board task lives in its tracker (relay-v1 `BoardTaskRef`). */
export const BanneretBoardTaskRef = Schema.Struct({
  tracker: Schema.String,
  host: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  url: Schema.String,
});

/** The pull request that shipped: `repo` is the `owner/name` display string. */
export const BanneretFeedShippedPr = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  repo: Schema.String,
});
export type BanneretFeedShippedPr = typeof BanneretFeedShippedPr.Type;

/** One merged pull request. It names and links itself; `ref` is the task's tracker ref when known. */
export const BanneretFeedShippedItem = Schema.Struct({
  task: BanneretFeedTask,
  pr: BanneretFeedShippedPr,
  ref: Schema.optional(BanneretBoardTaskRef),
  summary: Schema.String,
  mergedAt: Schema.String,
  live: Schema.String,
});

export const BanneretFeedWorkingItem = Schema.Struct({
  person: BanneretFeedPerson,
  task: Schema.optional(BanneretFeedTask),
  branch: Schema.optional(Schema.String),
  sessions: Schema.optional(Schema.Number),
  state: Schema.optional(Schema.String),
  /** When the agent entered `state` (UTC). An agent fact, never a human's activity time. */
  since: Schema.optional(Schema.String),
  deepLink: Schema.optional(BanneretFeedDeepLink),
});

export const BanneretActiveThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  issues: Schema.Array(ThreadIssueKey),
  state: Schema.Literals(["working", "waiting"]),
  since: Schema.optionalKey(Schema.String),
});
export type BanneretActiveThread = typeof BanneretActiveThread.Type;
export const BanneretActiveThreads = Schema.Array(BanneretActiveThread);
const BanneretLinkedAgentActivity = Schema.Array(
  Schema.Struct({
    environmentId: EnvironmentId,
    label: Schema.String,
    threads: BanneretActiveThreads,
  }),
);
export type BanneretLinkedAgentActivity = typeof BanneretLinkedAgentActivity.Type;

/**
 * Upstream's wait that only the person can end (`needsUserAction`, such as a sign-in link). It has no
 * request card and can outlive the run, so whatever reads `pendingRuntimeRequest` reads this too.
 * The newest mark names it, ties by task id.
 */
export function backgroundUserWait(
  thread: Pick<OrchestrationV2ThreadShell, "pendingBackgroundTasks">,
): { readonly id: string; readonly since: DateTime.Utc | undefined } | null {
  let newest: { readonly taskId: string; readonly at: string } | undefined;
  for (const task of thread.pendingBackgroundTasks ?? []) {
    if (task.needsUserAction !== true) continue;
    const at = task.needsUserActionAt ?? "";
    if (!newest || at > newest.at || (at === newest.at && task.taskId > newest.taskId))
      newest = { taskId: task.taskId, at };
  }
  if (!newest) return null;
  return {
    id: `background:${newest.taskId}@${newest.at}`,
    since: Option.getOrUndefined(DateTime.make(newest.at)),
  };
}

export function activeAgentThread(thread: OrchestrationV2ThreadShell): BanneretActiveThread | null {
  const { activeRunId, activityRunStatus, pendingRuntimeRequest } = thread;
  const userWait = backgroundUserWait(thread);
  if (
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    (activeRunId === null && activityRunStatus == null && userWait === null)
  )
    return null;
  const blocking =
    pendingRuntimeRequest !== null &&
    pendingRuntimeRequest.blocking !== false &&
    pendingRuntimeRequest.kind !== "auth_refresh"
      ? pendingRuntimeRequest
      : null;
  const waiting = activityRunStatus === "waiting" || blocking !== null || userWait !== null;
  // A wait began when its request was raised, not when the run started.
  const since = waiting
    ? (blocking?.createdAt ?? userWait?.since)
    : (thread.activityRunStartedAt ?? thread.latestRunStartedAt);
  return {
    threadId: thread.id,
    title: thread.title,
    issues: (thread.issues ?? []).map(({ tracker, host, scope, key }) => ({
      tracker,
      host,
      scope,
      key,
    })),
    state: waiting ? "waiting" : "working",
    ...(since == null ? {} : { since: DateTime.formatIso(since) }),
  };
}

/** What a stuck item without a task is about: `owner/name`, a CI run, a watched job. At least repo or job. */
export const BanneretFeedStuckSubject = Schema.Struct({
  repo: Schema.optional(Schema.String),
  run: Schema.optional(Schema.Struct({ name: Schema.String, url: Schema.String })),
  job: Schema.optional(Schema.Struct({ name: Schema.String, url: Schema.optional(Schema.String) })),
});

export const BanneretFeedStuckItem = Schema.Struct({
  rules: Schema.Array(Schema.String),
  since: Schema.String,
  task: Schema.optional(BanneretFeedTask),
  subject: Schema.optional(BanneretFeedStuckSubject),
  owner: Schema.optional(BanneretFeedPerson),
  deepLink: Schema.optional(BanneretFeedDeepLink),
});

export const BanneretFeedHealthItem = Schema.Struct({
  source: Schema.String,
  kind: Schema.String,
  id: Schema.String,
  label: Schema.String,
  state: Schema.String,
  summary: Schema.optional(Schema.String),
  observedAt: Schema.NullOr(Schema.String),
});

/** The five Today blocks, in the relay's order. */
export const BanneretFeedToday = Schema.Struct({
  generatedAt: Schema.String,
  needsYou: Schema.Struct({
    state: Schema.String,
    items: Schema.Array(BanneretFeedNeedsItem),
    nextCursor: Schema.NullOr(Schema.String),
    notMeasured: Schema.Array(BanneretFeedNotMeasured),
  }),
  shipped: block(BanneretFeedShippedItem),
  working: block(BanneretFeedWorkingItem),
  stuck: Schema.Struct({
    ...block(BanneretFeedStuckItem).fields,
    /** Items stuck for longer than this many seconds fold into one line; absent means no fold. */
    foldAfterSeconds: Schema.optional(Schema.Int),
  }),
  health: Schema.optional(
    Schema.Struct({
      ...block(BanneretFeedHealthItem).fields,
      alarms: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          sourceId: Schema.String,
          severity: Schema.Literals(["info", "warning", "critical"]),
          title: Schema.String,
          firedAt: Schema.String,
          detail: Schema.optional(Schema.String),
          url: Schema.optional(Schema.String),
          /** The source's plain-words name from the relay's configuration, when it has one. */
          sourceLabel: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
});
export type BanneretFeedToday = typeof BanneretFeedToday.Type;

export const BanneretFeedNeedsPage = Schema.Struct({
  items: Schema.Array(BanneretFeedNeedsItem),
  nextCursor: Schema.NullOr(Schema.String),
});
export type BanneretFeedNeedsPage = typeof BanneretFeedNeedsPage.Type;

export const BanneretFeedProblem = Schema.Struct({
  message: Schema.String,
  since: Schema.String,
  retryAt: Schema.optional(Schema.Number),
});
export type BanneretFeedProblem = typeof BanneretFeedProblem.Type;

export const BanneretSnapshotRetryResult = Schema.Struct({
  refreshed: Schema.Boolean,
  retryAt: Schema.optional(Schema.Number),
});
export type BanneretSnapshotRetryResult = typeof BanneretSnapshotRetryResult.Type;

/**
 * A read: the answer, or the last good one when the relay could not answer (`problem` says why).
 * `joined` false means this machine has not joined a company and nothing was asked of a relay.
 */
const read = <S extends Schema.Top>(value: S) =>
  Schema.Struct({
    joined: Schema.Boolean,
    value: Schema.NullOr(value),
    fetchedAt: Schema.NullOr(Schema.String),
    code: Schema.optionalKey(Schema.Literal("feature_unavailable")),
    problem: Schema.optional(BanneretFeedProblem),
  });

export const BanneretFeedTodayRead = read(BanneretFeedToday);
export type BanneretFeedTodayRead = typeof BanneretFeedTodayRead.Type;
export const BanneretFeedNeedsRead = read(BanneretFeedNeedsPage);
export type BanneretFeedNeedsRead = typeof BanneretFeedNeedsRead.Type;

/** `state` is open: `active`, `stale`, `expired`, `paused`, `conflict` are known. */
export const BanneretBoardLease = Schema.Struct({
  claim: Schema.optional(Schema.String),
  holder: BanneretFeedPerson,
  state: Schema.String,
  since: Schema.String,
  lastSignalAt: Schema.String,
  staleAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  takeover: Schema.optional(TaskLeaseTakeoverNotice),
});
export type BanneretBoardLease = typeof BanneretBoardLease.Type;

/**
 * A task as the relay names it (relay-v1 `BoardTask`): when its issue was opened, and when it was
 * closed (null while open).
 */
export const BanneretBoardTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  ref: BanneretBoardTaskRef,
  openedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});
export type BanneretBoardTask = typeof BanneretBoardTask.Type;

/** One linked pull request. `state` and `checks.state` are open strings. */
const ApprovalPerson = Schema.Struct({ id: Schema.String, login: Schema.String });
export const BanneretPrRules = Schema.Struct({
  baseBranch: Schema.NonEmptyString,
  approvals: Schema.NullOr(
    Schema.Struct({
      required: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      have: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      codeOwners: Schema.Struct({
        required: Schema.Boolean,
        satisfiedBy: Schema.optional(Schema.Array(ApprovalPerson)),
        owners: Schema.Array(Schema.String),
      }),
      lastPushApproval: Schema.Boolean,
      lastPushSatisfied: Schema.Boolean,
      stale: Schema.Boolean,
    }),
  ),
  canApprove: Schema.Array(
    Schema.Struct({ id: Schema.optional(Schema.String), login: Schema.String }),
  ),
  youCanApprove: Schema.Boolean,
});
export const BanneretBoardPr = Schema.Struct({
  headSha: Schema.optional(Schema.String),
  number: Schema.Number,
  url: Schema.String,
  state: Schema.String,
  rules: Schema.optional(BanneretPrRules),
  checks: Schema.optional(Schema.Struct({ state: Schema.String })),
});
export type BanneretBoardPr = typeof BanneretBoardPr.Type;

/**
 * The latest counted release of a task (relay-v1 "Lease protocol"), present while no claim stands.
 * `reason` is an open string; `reasonText` and `note` are plain text, never rendered as markup.
 */
export const BanneretLastRelease = Schema.Struct({
  by: BanneretFeedPerson,
  at: Schema.String,
  reason: Schema.String,
  /** Written as free to continue, and nobody is assigned now. */
  freeToContinue: Schema.Boolean,
  reasonText: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
});
export type BanneretLastRelease = typeof BanneretLastRelease.Type;

export const BANNERET_STATUS_COLUMNS_FLAG = "status_columns";

const ProjectNodeId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_/+=-]{1,128}$/));
const ProjectColumnId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,31}$/));
const ProjectStatusOption = Schema.Struct({
  id: ProjectColumnId,
  title: Schema.NonEmptyString.check(Schema.isMaxLength(40)),
  optionId: Schema.optional(ProjectNodeId),
});

export const BanneretBoardProject = Schema.Struct({
  id: ProjectNodeId,
  host: Schema.String.check(Schema.isMaxLength(255)),
  statusFieldId: Schema.optional(ProjectNodeId),
  statusOptions: Schema.Array(ProjectStatusOption).check(Schema.isMaxLength(51)),
  conversionTarget: Schema.optional(
    Schema.Struct({
      repository: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/),
        Schema.isMaxLength(200),
      ),
      repositoryId: ProjectNodeId,
    }),
  ),
  takeStatus: Schema.optional(ProjectColumnId),
  releaseStatus: Schema.optional(ProjectColumnId),
});
export type BanneretBoardProject = typeof BanneretBoardProject.Type;

export const BanneretProjectItem = Schema.Struct({
  id: ProjectNodeId,
  draftId: Schema.optional(ProjectNodeId),
  status: Schema.optional(ProjectColumnId),
  assignee: Schema.optional(BanneretFeedPerson),
  dueDate: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
});
export type BanneretProjectItem = typeof BanneretProjectItem.Type;

/** One task on the board. `column` and `status` are open strings the relay computed. */
export const BanneretBoardCard = Schema.Struct({
  task: BanneretBoardTask,
  projectItem: Schema.optional(BanneretProjectItem),
  /** Open: `issue`, `pull_request` or `draft`; an unknown kind shows like `issue`. */
  kind: Schema.String,
  column: Schema.String,
  status: Schema.String,
  statusWhy: Schema.String,
  lease: Schema.optional(BanneretBoardLease),
  lastRelease: Schema.optional(BanneretLastRelease),
  /**
   * Everyone the tracker names as assigned, in its order; empty when nobody is. An assignee is not
   * a lease: a card can be assigned with no `lease` (Taken, not claimed).
   */
  assignees: Schema.Array(BanneretFeedPerson),
  /** Every linked pull request, oldest first; empty when none is linked. */
  prs: Schema.Array(BanneretBoardPr),
  restsOn: Schema.Array(Schema.String),
});
export type BanneretBoardCard = typeof BanneretBoardCard.Type;

/** The relay's snapshot `board` file, reshaped field by field. */
export const BanneretBoard = Schema.Struct({
  state: Schema.String,
  notMeasured: Schema.Array(BanneretFeedNotMeasured),
  columns: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  cards: Schema.Array(BanneretBoardCard),
  project: Schema.optional(BanneretBoardProject),
});
export type BanneretBoard = typeof BanneretBoard.Type;

/**
 * One board of the relay's `boards` index with its own file. `mode` and `source.kind` are open
 * tokens (modes `dev` and `status`, sources `filter` and `project`). `board` is null while its `board.<id>` file is missing or
 * unreadable; the rest of the index still shows.
 */
export const BanneretBoardEntry = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  mode: Schema.String,
  source: Schema.Struct({ kind: Schema.String, url: Schema.optional(Schema.String) }),
  counts: Schema.Record(Schema.String, Schema.Number),
  board: Schema.NullOr(BanneretBoard),
});
export type BanneretBoardEntry = typeof BanneretBoardEntry.Type;

/** Every board the relay publishes, in its order. Task ids are relay-wide across them. */
export const BanneretBoards = Schema.Struct({ boards: Schema.Array(BanneretBoardEntry) });
export type BanneretBoards = typeof BanneretBoards.Type;

/**
 * Every card on every board, in board order. A task id is relay-wide, so a task that two boards
 * show is listed once, with its first board's card.
 */
export function allBoardCards(
  boards: BanneretBoards | null | undefined,
): ReadonlyArray<BanneretBoardCard> {
  const seen = new Set<string>();
  const cards: Array<BanneretBoardCard> = [];
  for (const entry of boards?.boards ?? []) {
    for (const card of entry.board?.cards ?? []) {
      if (seen.has(card.task.id)) continue;
      seen.add(card.task.id);
      cards.push(card);
    }
  }
  return cards;
}

/**
 * The boards as last read from the relay's snapshot, kept with their age when the relay is away.
 * `atWork` identifies live task sessions in the snapshot `work` file (the ring);
 * `leases` and `checked` are the board section's flags of those names.
 */
export const BanneretFeedBoardRead = Schema.Struct({
  value: Schema.NullOr(BanneretBoards),
  fetchedAt: Schema.NullOr(Schema.String),
  atWork: Schema.Array(BanneretTaskActivity),
  leases: Schema.Boolean,
  checked: Schema.Boolean,
  problem: Schema.optional(BanneretFeedProblem),
});
export type BanneretFeedBoardRead = typeof BanneretFeedBoardRead.Type;

/**
 * One derived feed entry. `type`, `importance` and `status` are open strings; an unknown `type` is
 * shown generically and `importance` only styles.
 */
export const BanneretFeedEntry = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  at: Schema.String,
  author: Schema.optional(BanneretFeedPerson),
  importance: Schema.String,
  summary: Schema.String,
  link: Schema.optional(Schema.String),
  task: Schema.optional(BanneretBoardTask),
  status: Schema.optional(Schema.String),
});
export type BanneretFeedEntry = typeof BanneretFeedEntry.Type;

/** The relay's `feed` snapshot file or one `GET /feed` page, newest first. */
export const BanneretFeedEntryPage = Schema.Struct({
  entries: Schema.Array(BanneretFeedEntry),
  nextCursor: Schema.NullOr(Schema.String),
});
export type BanneretFeedEntryPage = typeof BanneretFeedEntryPage.Type;

/** One task ruled dead, always with its cause. */
export const BanneretGraveyardEntry = Schema.Struct({
  task: BanneretBoardTask,
  cause: Schema.String,
  ruledAt: Schema.String,
  by: Schema.optional(BanneretFeedPerson),
  link: Schema.optional(Schema.String),
});
export type BanneretGraveyardEntry = typeof BanneretGraveyardEntry.Type;

/** The relay's `graveyard` snapshot file or one `GET /graveyard` page, newest ruling first. */
export const BanneretGraveyardPage = Schema.Struct({
  entries: Schema.Array(BanneretGraveyardEntry),
  nextCursor: Schema.NullOr(Schema.String),
});
export type BanneretGraveyardPage = typeof BanneretGraveyardPage.Type;

/** A stage of the build plan, drawn in ascending `order`. */
export const BanneretMapStage = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  order: Schema.Number,
});
export type BanneretMapStage = typeof BanneretMapStage.Type;

/**
 * One item of the build plan. `status` is the board's open vocabulary; `task` is the board task the
 * item resolves to, absent when it has none. `restsOn` lists item ids; `blockedBy` the ones among
 * them that block it directly.
 */
export const BanneretMapItem = Schema.Struct({
  id: Schema.String,
  stageId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  statusWhy: Schema.String,
  task: Schema.optional(BanneretBoardTask),
  restsOn: Schema.Array(Schema.String),
  blockedBy: Schema.Array(Schema.String),
});
export type BanneretMapItem = typeof BanneretMapItem.Type;

const StatusCounts = Schema.Record(Schema.String, Schema.Number);

/** The relay's snapshot `map` file (SnapshotMap), reshaped field by field. */
export const BanneretMap = Schema.Struct({
  state: Schema.String,
  notMeasured: Schema.Array(BanneretFeedNotMeasured),
  stages: Schema.Array(BanneretMapStage),
  items: Schema.Array(BanneretMapItem),
  counters: Schema.Struct({
    byStatus: StatusCounts,
    byStage: Schema.Record(Schema.String, StatusCounts),
  }),
});
export type BanneretMap = typeof BanneretMap.Type;

export const BANNERET_MULTI_MAP_FLAG = "multi_map";

export const BanneretMapLocation = Schema.Union([
  Schema.Struct({ source: Schema.Literal("knowledge"), repo: Schema.String, path: Schema.String }),
  Schema.Struct({ source: Schema.Literal("file"), path: Schema.String }),
]);
export type BanneretMapLocation = typeof BanneretMapLocation.Type;

export const BanneretMapIndexEntry = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  location: BanneretMapLocation,
});
export type BanneretMapIndexEntry = typeof BanneretMapIndexEntry.Type;

export const BanneretMapsIndex = Schema.Struct({ maps: Schema.Array(BanneretMapIndexEntry) });

export const BanneretMapEntry = Schema.Struct({
  ...BanneretMapIndexEntry.fields,
  map: Schema.NullOr(BanneretMap),
});
export type BanneretMapEntry = typeof BanneretMapEntry.Type;

/**
 * The map as last read from the relay's snapshot, kept with its age when the relay is away.
 * `atWork` identifies live task sessions in the `work` file (the ring); `restsOn` is the
 * map section's flag of that name; `checked` says the relay applies the sign-off rule.
 */
export const BanneretFeedMapRead = Schema.Struct({
  value: Schema.NullOr(BanneretMap),
  /** Present when the relay publishes a readable multi-map index. Order comes from the relay. */
  maps: Schema.optional(Schema.Array(BanneretMapEntry)),
  fetchedAt: Schema.NullOr(Schema.String),
  atWork: Schema.Array(BanneretTaskActivity),
  restsOn: Schema.Boolean,
  checked: Schema.Boolean,
  problem: Schema.optional(BanneretFeedProblem),
});
export type BanneretFeedMapRead = typeof BanneretFeedMapRead.Type;

/** One of a person's machines, from the relay's `machines` file. Revoked machines are left out. */
export const BanneretTeamMachine = Schema.Struct({
  lastHeardAt: Schema.optional(Schema.String),
  poolHostId: Schema.optional(Schema.String),
  id: Schema.String,
  label: Schema.String,
  /** Open: `laptop`, `desktop`, `server`, `cloud`. */
  kind: Schema.String,
  connected: Schema.Boolean,
});
export type BanneretTeamMachine = typeof BanneretTeamMachine.Type;

/**
 * One live agent session (relay-v1 `TeamSession`). `state` is open: `working`, `waiting`, `idle`,
 * `not_heard_from` are known. `since` is when it entered that state. `parentId` names its orchestrator.
 */
export const BanneretTeamSession = Schema.Struct({
  handle: Schema.optional(Schema.String),
  stopReason: Schema.optional(Schema.String),
  id: Schema.String,
  parentId: Schema.optional(Schema.String),
  machineId: Schema.optional(Schema.String),
  provider: Schema.String,
  state: Schema.String,
  waiting: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  since: Schema.String,
});
export type BanneretTeamSession = typeof BanneretTeamSession.Type;

export const OfficeCounts = Schema.Struct({
  working: Schema.Number,
  waiting: Schema.Number,
  idle: Schema.Number,
  notHeardFrom: Schema.Number,
  stopped: Schema.Number,
});
const OfficeAgent = Schema.Struct({
  personId: Schema.String,
  counts: OfficeCounts,
  rooms: Schema.Array(Schema.Struct({ board: Schema.String, waiting: Schema.Number })),
});
export const OfficeAgentPage = Schema.Struct({
  agents: Schema.Array(OfficeAgent),
  nextCursor: Schema.NullOr(Schema.String),
});
export const OfficeRoomPage = Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ ...BanneretTeamSession.fields, personId: Schema.String })),
  nextCursor: Schema.NullOr(Schema.String),
});
export const OfficeSummary = Schema.Struct({
  rooms: Schema.Array(
    Schema.Struct({
      board: Schema.String,
      counts: OfficeCounts,
      desks: Schema.Number,
      active: Schema.Number,
      meetingUrl: Schema.optional(Schema.String),
    }),
  ),
  agents: Schema.Array(OfficeAgent),
  agentsNextCursor: Schema.NullOr(Schema.String),
  office: Schema.Struct({ meetingUrl: Schema.optional(Schema.String) }),
  hallway: Schema.Struct({ counts: OfficeCounts }),
  people: Schema.Struct({ total: Schema.Number }),
});
export const OfficeDirectory = Schema.Struct({
  people: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      login: Schema.String,
      role: RoleRef,
      admission: Admission,
      displayName: Schema.optional(Schema.String),
      presence: Schema.optional(Schema.Literals(["available", "focusing", "away", "off"])),
      status: Schema.optional(Schema.Struct({ text: Schema.String })),
      seatBoard: Schema.optional(Schema.String),
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
export type OfficeRoomPage = typeof OfficeRoomPage.Type;
export type OfficeAgentPage = typeof OfficeAgentPage.Type;
export type OfficeSummary = typeof OfficeSummary.Type;

/** One person: their role, their machines and their live sessions. */
export const BanneretTeamPerson = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  role: RoleRef,
  admission: Admission,
  machines: Schema.Array(BanneretTeamMachine),
  sessions: Schema.Array(BanneretTeamSession),
});
export type BanneretTeamPerson = typeof BanneretTeamPerson.Type;

/** The Team directory joined with room sessions and visible machines, in the relay's (login) order. */
export const BanneretTeam = Schema.Struct({
  people: Schema.Array(
    Schema.Struct({
      ...BanneretTeamPerson.fields,
      displayName: Schema.optional(Schema.String),
      presence: Schema.optional(Schema.String),
      status: Schema.optional(Schema.Struct({ text: Schema.String })),
      seatBoard: Schema.optional(Schema.String),
    }),
  ),
  office: Schema.optional(
    Schema.Struct({
      summary: OfficeSummary,
      preset: Schema.Literals(["company", "community"]),
      revision: Schema.String,
      files: Schema.Record(Schema.String, Schema.String),
      flags: Schema.Array(Schema.String),
    }),
  ),
});
export type BanneretTeam = typeof BanneretTeam.Type;

/** A snapshot file as last read, kept with its age when the relay is away. */
const snapshotRead = <S extends Schema.Top>(value: S) =>
  Schema.Struct({
    value: Schema.NullOr(value),
    fetchedAt: Schema.NullOr(Schema.String),
    problem: Schema.optional(BanneretFeedProblem),
  });

export const BanneretFeedEntriesRead = snapshotRead(BanneretFeedEntryPage);
export type BanneretFeedEntriesRead = typeof BanneretFeedEntriesRead.Type;
export const BanneretGraveyardRead = snapshotRead(BanneretGraveyardPage);
export type BanneretGraveyardRead = typeof BanneretGraveyardRead.Type;
export const BanneretTeamRead = snapshotRead(BanneretTeam);
export type BanneretTeamRead = typeof BanneretTeamRead.Type;

/** An older page through `GET /feed` or `GET /graveyard`; `joined` false means nothing was asked. */
export const BanneretFeedEntryPageRead = read(BanneretFeedEntryPage);
export type BanneretFeedEntryPageRead = typeof BanneretFeedEntryPageRead.Type;
export const BanneretGraveyardPageRead = read(BanneretGraveyardPage);
export type BanneretGraveyardPageRead = typeof BanneretGraveyardPageRead.Type;

/** A task's preview (relay-v1 `TaskPreview`). `state` is open: `building`, `ready`, `failed` are known. */
export const BanneretTaskPreview = Schema.Struct({
  state: Schema.String,
  url: Schema.optional(Schema.String),
});
export type BanneretTaskPreview = typeof BanneretTaskPreview.Type;

/** The sign-off record of a task with a `checked` label; `ignoredReason` says why it does not count. */
export const BanneretTaskChecked = Schema.Struct({
  by: BanneretFeedPerson,
  at: Schema.String,
  valid: Schema.Boolean,
  ignoredReason: Schema.optional(Schema.String),
});
export type BanneretTaskChecked = typeof BanneretTaskChecked.Type;

/** `GET /tasks/{taskId}` (relay-v1 `TaskRead`): the board card plus its preview and sign-off. */
export const BanneretTask = Schema.Struct({
  ...BanneretBoardCard.fields,
  preview: Schema.optional(BanneretTaskPreview),
  checked: Schema.optional(BanneretTaskChecked),
});
export type BanneretTask = typeof BanneretTask.Type;

/**
 * One task read. `notFound` is true when the relay does not know the task (404); `joined` false
 * means nothing was asked of a relay.
 */
export const BanneretTaskRead = Schema.Struct({
  joined: Schema.Boolean,
  value: Schema.NullOr(BanneretTask),
  fetchedAt: Schema.NullOr(Schema.String),
  notFound: Schema.optional(Schema.Boolean),
  code: Schema.optionalKey(Schema.Literal("feature_unavailable")),
  problem: Schema.optional(BanneretFeedProblem),
});
export type BanneretTaskRead = typeof BanneretTaskRead.Type;

/**
 * The live feed: the whole state each time, so a client that only keeps the latest value misses
 * nothing. `revision` moves whenever Today or Needs you may have changed (`needs.changed`,
 * `mention`, a `reset`, or a reconnect that may have missed events); the client refetches then.
 */
export const BanneretFeedState = Schema.Struct({
  joined: Schema.Boolean,
  live: Schema.Boolean,
  /** When the stream last went live or down. */
  since: Schema.NullOr(Schema.String),
  /** False until the relay's capabilities have been read. */
  sectionsKnown: Schema.Boolean,
  approvalRequests: Schema.optionalKey(Schema.Boolean),
  personas: Schema.optionalKey(PersonaFeature),
  pool: Schema.optionalKey(
    Schema.Struct({ sandboxes: Schema.Struct({ required: Schema.Literal("on") }) }),
  ),
  dashboards: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        url: Schema.String,
        group: Schema.optional(Schema.String),
      }),
    ),
  ),
  leaseTakeover: Schema.optional(Schema.Boolean),
  /** The relay's `feedback.url`. Absent keeps the Hub's default; empty hides the button. */
  feedbackUrl: Schema.optional(Schema.String),
  leaseClocks: Schema.optional(
    Schema.Struct({ staleSeconds: Schema.Number, expirySeconds: Schema.Number }),
  ),
  /**
   * The workflow document's `release.reasons`, in display order; absent when the relay lists none (the Hub then
   * offers `SHIPPED_RELEASE_REASONS`) or before capabilities are read.
   */
  releaseReasons: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        freeToContinueDefault: Schema.Boolean,
      }),
    ),
  ),
  /** The section kinds the relay advertises, less those of capabilities Banneret does not own. */
  sections: Schema.Array(Schema.String),
  /** What Banneret does not own; absent for a relay without `owners` or before it is read. */
  elsewhere: Schema.optional(ElsewhereOwners),
  workspacePlugins: Schema.optionalKey(Schema.Array(WorkspacePlugin)),
  pluginsStale: Schema.optionalKey(Schema.Boolean),
  /** The open needs-you count from the last `needs.changed`, if one arrived. */
  needsCount: Schema.NullOr(Schema.Number),
  boardChannels: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
  chatFlags: Schema.optional(Schema.Array(Schema.String)),
  /** Channel names the relay says to suggest pinning. Absent keeps the Hub's default; empty is off. */
  chatPinSuggestions: Schema.optional(Schema.Array(Schema.String)),
  chatNotice: Schema.optional(ChatNotice),
  chatRevision: Schema.optional(Schema.Number),
  revision: Schema.Number,
  snapshotRetryAt: Schema.optional(Schema.Number),
  /** Null while the relay advertises no board section, or before it was looked at. */
  board: Schema.NullOr(BanneretFeedBoardRead),
  /** Null while the relay advertises no map section, or before it was looked at. */
  map: Schema.NullOr(BanneretFeedMapRead),
  /** Null while the relay advertises no feed section, or before it was looked at. */
  feed: Schema.NullOr(BanneretFeedEntriesRead),
  /** Null while the feed section lacks the `graveyard` flag, or before it was looked at. */
  graveyard: Schema.NullOr(BanneretGraveyardRead),
  /** Null while the relay advertises no team section, or before it was looked at. */
  team: Schema.NullOr(BanneretTeamRead),
});
export type BanneretFeedState = typeof BanneretFeedState.Type;

const WsBanneretRelayTodayRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.today, {
  /** Device-local shipped cutoff. */
  payload: Schema.Struct({ relayOrigin: Schema.String, since: Schema.optional(Schema.String) }),
  success: BanneretFeedTodayRead,
  error: EnvironmentAuthorizationError,
});

const WsBanneretRelayNeedsRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.needs, {
  payload: Schema.Struct({ relayOrigin: Schema.String, cursor: Schema.optional(Schema.String) }),
  success: BanneretFeedNeedsRead,
  error: EnvironmentAuthorizationError,
});

const WsBanneretRelayFeedRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.feed, {
  payload: Schema.Struct({ relayOrigin: Schema.String }),
  success: BanneretFeedState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsBanneretRelayFeedPageRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.feedPage, {
  /** The `nextCursor` of the feed file or of the previous page. */
  payload: Schema.Struct({ relayOrigin: Schema.String, cursor: Schema.String }),
  success: BanneretFeedEntryPageRead,
  error: EnvironmentAuthorizationError,
});

const WsBanneretRelayGraveyardPageRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.graveyardPage, {
  payload: Schema.Struct({ relayOrigin: Schema.String, cursor: Schema.String }),
  success: BanneretGraveyardPageRead,
  error: EnvironmentAuthorizationError,
});

const WsBanneretRelayTaskRpc = Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.task, {
  payload: Schema.Struct({ relayOrigin: Schema.String, taskId: Schema.String }),
  success: BanneretTaskRead,
  error: EnvironmentAuthorizationError,
});

export class BanneretOfficeError extends Schema.TaggedError<BanneretOfficeError>()(
  "BanneretOfficeError",
  { code: Schema.Literal("feature_unavailable"), message: Schema.String },
) {}

const OfficeRpcError = Schema.Union([EnvironmentAuthorizationError, BanneretOfficeError]);

export const BANNERET_RELAY_FEED_RPCS = [
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity, {
    payload: Schema.Struct({}),
    success: BanneretLinkedAgentActivity,
    error: EnvironmentAuthorizationError,
    stream: true,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.roles, {
    payload: Schema.Struct({ relayOrigin: Schema.String, action: RoleAction }),
    success: ChannelResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.chat, {
    payload: Schema.Struct({ relayOrigin: Schema.String, action: ChatAction }),
    success: ChannelResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.room, {
    payload: Schema.Struct({
      relayOrigin: Schema.String,
      board: Schema.NullOr(Schema.String),
      cursor: Schema.optional(Schema.String),
    }),
    success: Schema.NullOr(OfficeRoomPage),
    error: OfficeRpcError,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.agents, {
    payload: Schema.Struct({ relayOrigin: Schema.String, cursor: Schema.String }),
    success: Schema.NullOr(OfficeAgentPage),
    error: OfficeRpcError,
  }),
  WsBanneretRelayTodayRpc,
  WsBanneretRelayNeedsRpc,
  WsBanneretRelayFeedRpc,
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot, {
    payload: Schema.Struct({ relayOrigin: Schema.String }),
    success: BanneretSnapshotRetryResult,
    error: EnvironmentAuthorizationError,
  }),
  WsBanneretRelayFeedPageRpc,
  WsBanneretRelayGraveyardPageRpc,
  WsBanneretRelayTaskRpc,
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.approvalRequests, {
    payload: Schema.Struct({ relayOrigin: Schema.String, action: ApprovalRequestAction }),
    success: ApprovalRequestResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.personas, {
    payload: Schema.Struct({ relayOrigin: Schema.String, action: PersonaHubAction }),
    success: PersonaHubResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(BANNERET_RELAY_FEED_WS_METHODS.teamPerson, {
    payload: Schema.Struct({ relayOrigin: Schema.String, action: TeamPersonAction }),
    success: TeamPersonResult,
    error: EnvironmentAuthorizationError,
  }),
] as const;

export const BANNERET_RELAY_FEED_RPC_SCOPES = {
  [BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity]: AuthOrchestrationReadScope,
  [BANNERET_RELAY_FEED_WS_METHODS.roles]: AuthEnvironmentMaintainScope,
  [BANNERET_RELAY_FEED_WS_METHODS.chat]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.today]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.agents]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.room]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.needs]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.feed]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.feedPage]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.graveyardPage]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.task]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.approvalRequests]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.personas]: AuthOrchestrationOperateScope,
  [BANNERET_RELAY_FEED_WS_METHODS.teamPerson]: AuthOrchestrationOperateScope,
} as const;

export const BANNERET_RELAY_FEED_RPC_AGGREGATES = {
  [BANNERET_RELAY_FEED_WS_METHODS.linkedAgentActivity]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.roles]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.chat]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.today]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.agents]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.room]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.needs]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.feed]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.feedPage]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.graveyardPage]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.task]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.approvalRequests]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.personas]: "banneret-relay",
  [BANNERET_RELAY_FEED_WS_METHODS.teamPerson]: "banneret-relay",
} as const;
