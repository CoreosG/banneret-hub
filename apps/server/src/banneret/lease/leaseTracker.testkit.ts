// oxlint-disable effecttsgo/global-date, effecttsgo/global-date-in-effect -- the fake tracker writes ISO comment times.
// oxlint-disable effecttsgo/node-builtin-import -- a snapshot file is named by its hash.
import * as NodeCrypto from "node:crypto";

import {
  type BanneretEnrolmentView,
  type IssueComment,
  type LeaseTakeoverAttestation,
  type LeaseClockPolicy,
  takeoverRequestId,
  type IssueDetail,
  type IssueRef,
  IssueOperationError,
  IssueTrackerKind,
  SourceControlProviderKind,
  ProjectId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IssueService from "../../issue/IssueService.ts";
import {
  PullRequestProviderError,
  type ProviderChangeRequestDetail,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import { LeaseTracker, repositoryTracker } from "./LeaseTracker.ts";
import * as BanneretEnrolment from "../relay/Enrolment.ts";
import * as CommentEdits from "./CommentEdits.ts";
import { WorkflowDocuments, type WorkflowDocument } from "../relay/WorkflowDocument.ts";
import * as LeaseService from "./LeaseService.ts";

// An in-memory issue behind the issue and pull request services: the boundary LeaseService writes through.
// Nothing here reaches a real tracker.

export const ME = "member-a";
export const OTHER = "member-b";
const PAGE = 3;
/** Every test starts its TestClock here. */
export const EPOCH = Date.UTC(2026, 10, 20, 10);

export const ref = {
  relayOrigin: "https://relay.example",
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "example-org/example-app",
  key: "7",
};

export interface FakeTracker {
  comments: Array<IssueComment>;
  assignees: Array<string>;
  labels: Array<string>;
  prs: Array<{ number: number; isDraft: boolean; state: "open" | "closed"; labels: Array<string> }>;
  viewer: string | null;
  capabilities: { comment: boolean; labels: boolean; assignees: boolean };
  permissions: { comment: boolean; labels: boolean; assignees: boolean };
  /** Each write of that kind fails while the count is above zero. */
  failComments: number;
  failDetails: number;
  /** Every comment fails as the tracker's rate limit. */
  rateLimited: boolean;
  failUpdates: number;
  failPrLabels: number;
  /** Comments whose line 1 matches are refused. */
  refuseComments: RegExp | null;
  /** Runs before a comment lands, as another person's Hub would. */
  beforeComment: ((body: string) => void) | null;
  /** Runs after each successful update. */
  afterUpdate: Effect.Effect<void>;
  writes: Array<string>;
  nextId: number;
  /** Milliseconds after its creation each edited comment was edited, by REST id. */
  edits: Map<string, number>;
  /** REST ids the edit-time read no longer finds, as after a deletion. */
  gone: Set<string>;
}

export const newTracker = (overrides: Partial<FakeTracker> = {}): FakeTracker => ({
  comments: [],
  assignees: [],
  labels: [],
  prs: [],
  viewer: ME,
  capabilities: { comment: true, labels: true, assignees: true },
  permissions: { comment: true, labels: true, assignees: true },
  failComments: 0,
  failDetails: 0,
  rateLimited: false,
  failUpdates: 0,
  failPrLabels: 0,
  refuseComments: null,
  beforeComment: null,
  afterUpdate: Effect.void,
  writes: [],
  nextId: 5000,
  edits: new Map(),
  gone: new Set(),
  ...overrides,
});

export const addComment = (tracker: FakeTracker, author: string, body: string, ageSeconds = 0) =>
  addCommentAt(tracker, author, body, EPOCH - ageSeconds * 1000);

export const addCommentAt = (
  tracker: FakeTracker,
  author: string,
  body: string,
  atMs: number,
  editedAfterMs = 0,
) => {
  const id = tracker.nextId++;
  tracker.comments.push({
    id: `IC_node${id}`,
    author: { login: author, name: null, avatarUrl: null },
    body,
    createdAt: new Date(atMs).toISOString(),
    url: `https://github.com/example-org/example-app/issues/7#issuecomment-${id}`,
  });
  if (editedAfterMs > 0) tracker.edits.set(String(id), editedAfterMs);
};

const refused = (operation: string) =>
  Effect.fail(new IssueOperationError({ operation, detail: `The ${operation} was refused.` }));

const fakeIssue = (tracker: FakeTracker) => ({
  detail: () =>
    Effect.sync(() => {
      // Newest page first, older pages behind a cursor, as GitHub serves them.
      const ordered = [...tracker.comments];
      const page = ordered.slice(-PAGE);
      return {
        scope: ref.scope,
        url: "https://github.com/" + ref.scope + "/issues/" + ref.key,
        title: "Test task",
        writable: true,
        viewer: tracker.viewer,
        capabilities: { ...tracker.capabilities },
        viewerPermissions: { ...tracker.permissions, setState: true, edit: true },
        assignees: tracker.assignees.map((login) => ({ login, name: null, avatarUrl: null })),
        labels: tracker.labels.map((name) => ({ name, color: null })),
        comments: page,
        commentsCursor: ordered.length > PAGE ? String(ordered.length - PAGE) : null,
        linkedPullRequests: tracker.prs.map((pr) => ({
          repository: ref.scope,
          number: pr.number,
          title: `PR ${pr.number}`,
          url: `https://github.com/example-org/example-app/pull/${pr.number}`,
          state: pr.state,
          isDraft: pr.isDraft,
          closesIssue: true,
        })),
      } as unknown as IssueDetail;
    }),
  comments: (input: { cursor: string }) =>
    Effect.sync(() => {
      const end = Number(input.cursor);
      const start = Math.max(0, end - PAGE);
      return {
        comments: tracker.comments.slice(start, end),
        nextCursor: start > 0 ? String(start) : null,
      };
    }),
  comment: (input: { body: string }) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      if (tracker.rateLimited) {
        return Effect.fail(
          new IssueOperationError({
            operation: "comment",
            detail: "API rate limit exceeded.",
            reason: "rate-limited",
          }),
        );
      }
      if (tracker.failComments > 0 || tracker.refuseComments?.test(input.body) === true) {
        tracker.failComments = Math.max(0, tracker.failComments - 1);
        return refused("comment");
      }
      tracker.beforeComment?.(input.body);
      tracker.beforeComment = null;
      addCommentAt(tracker, tracker.viewer ?? "", input.body, now);
      tracker.writes.push(`comment ${input.body.split("\n")[0]}`);
      return Effect.void;
    }),
  linkMetadata: (input: IssueRef) =>
    Effect.succeed({
      title: `Issue ${input.key}`,
      url: `https://github.com/${input.scope}/issues/${input.key}`,
      displayKey: `#${input.key}`,
    }),
  // A GitHub issue URL resolves through the preferred project, as on a machine with a checkout of it.
  resolveUrl: (url: string, preferredProjectId?: ProjectId) =>
    Effect.suspend(() => {
      const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url);
      if (match === null) return refused("resolveUrl");
      return Effect.succeed({
        projectId: preferredProjectId ?? ProjectId.make("project-1"),
        tracker: ref.tracker,
        host: "github.com",
        scope: match[1]!,
        key: match[2]!,
        writable: true,
      });
    }),
  update: (input: { labels?: ReadonlyArray<string>; assignees?: ReadonlyArray<string> }) =>
    Effect.suspend(() => {
      if (tracker.failUpdates > 0) {
        tracker.failUpdates--;
        return refused("update");
      }
      if (input.labels !== undefined) tracker.labels = [...input.labels];
      if (input.assignees !== undefined) tracker.assignees = [...input.assignees];
      tracker.writes.push(
        `update assignees=${tracker.assignees.join(",")} labels=${tracker.labels.join(",")}`,
      );
      return tracker.afterUpdate;
    }),
});

export const issueService = (tracker: FakeTracker) =>
  fakeIssue(tracker) as unknown as IssueService.IssueService["Service"];

export const leaseTrackerLayer = (tracker: FakeTracker) => {
  const fake = fakeIssue(tracker);
  // Only the driver is stubbed. A lookup through a checkout or another repository fails.
  const api = {
    kind: ref.tracker,
    capabilities: tracker.capabilities,
    getIssue: (target: { cwd: string; scope: string; key: string }) =>
      Effect.suspend(() => {
        if (target.cwd !== "/" || target.scope !== ref.scope) return refused("getIssue");
        if (tracker.failDetails > 0) {
          tracker.failDetails--;
          return refused("getIssue");
        }
        return fake.detail();
      }),
    getComments: fake.comments,
    comment: fake.comment,
    update: fake.update,
  } as unknown as IssueTrackerApi;
  const pullRequests: Pick<
    PullRequestProviderApi,
    "withVerifiedCredential" | "getChangeRequest" | "setLabels"
  > = {
    withVerifiedCredential: (_target, use) =>
      use({ viewer: tracker.viewer ?? "", accountId: "test", credentialFingerprint: "test" }),
    getChangeRequest: ({ number }) =>
      Effect.sync(() => {
        const pr = tracker.prs.find((p) => p.number === number)!;
        const detail: Pick<ProviderChangeRequestDetail, "state" | "isDraft" | "labels"> = {
          state: pr.state,
          isDraft: pr.isDraft,
          labels: pr.labels.map((name) => ({ name, color: null })),
        };
        return detail as ProviderChangeRequestDetail;
      }),
    setLabels: ({ number, labels, applied }) =>
      Effect.suspend(() => {
        if (tracker.failPrLabels > 0) {
          tracker.failPrLabels--;
          return Effect.fail(
            new PullRequestProviderError({
              provider: SourceControlProviderKind.make("github"),
              operation: "setLabels",
              reason: "failed",
              detail: "Label write refused.",
            }),
          );
        }
        const pr = tracker.prs.find((p) => p.number === number)!;
        pr.labels = applied
          ? [...pr.labels, ...labels]
          : pr.labels.filter((name) => !labels.includes(name));
        return Effect.void;
      }),
  };
  return Layer.succeed(
    LeaseTracker,
    repositoryTracker((tracker) =>
      tracker === ref.tracker
        ? {
            tracker,
            name: "GitHub",
            issues: api,
            pullRequests: pullRequests as PullRequestProviderApi,
            commentEdits: undefined,
            headRef: undefined,
          }
        : undefined,
    ),
  );
};

/** GitHub's REST times for the asked comments the tracker still has. */
export const commentEdits = (tracker: FakeTracker) =>
  CommentEdits.CommentEdits.of({
    read: (input) =>
      Effect.sync(() => {
        const times = new Map<string, { createdAt: string; updatedAt: string }>();
        for (const comment of tracker.comments) {
          const id = /#issuecomment-(\d+)$/.exec(comment.url ?? "")?.[1];
          if (id === undefined || !input.commentIds.includes(id) || tracker.gone.has(id)) continue;
          const created = Date.parse(comment.createdAt);
          times.set(id, {
            createdAt: comment.createdAt,
            updatedAt: new Date(created + (tracker.edits.get(id) ?? 0)).toISOString(),
          });
        }
        return times;
      }),
  });

/** A running booking the relay reports on this machine, and the ref of the task it signs for. */
export interface BookingFixture {
  readonly id: string;
  readonly taskId: string;
  readonly ref: {
    readonly tracker: string;
    readonly host: string;
    readonly scope: string;
    readonly key: string;
  };
}

const signedTask = (id: string, ref: BookingFixture["ref"]) => ({
  task: {
    id,
    title: "Booked task",
    ref: { ...ref, url: "https://example.invalid/task" },
    openedAt: "2026-12-01T10:00:00Z",
    closedAt: null,
  },
  kind: "issue",
  column: "ready",
  status: "planned",
  statusWhy: "Ready.",
});

export const sandboxPolicyFixture = (
  pool?: WorkflowDocument["pool"],
  booking?: BookingFixture,
): Pick<BanneretEnrolment.RelayEnrolment, "capabilitiesVersion" | "signedGet" | "sandbox"> &
  Partial<Pick<BanneretEnrolment.RelayEnrolment, "status">> => ({
  capabilitiesVersion: Effect.undefined,
  ...(booking && {
    status: Effect.succeed({
      state: "configured",
      me: { id: "p_me" },
      machineId: "m_sandbox",
    } as unknown as BanneretEnrolmentView),
  }),
  signedGet: (path) =>
    Effect.succeed({
      status: 200,
      etag: undefined,
      body:
        booking && path === "/relay/v1/pool"
          ? {
              sandboxes: null,
              bookings: [{ id: booking.id, hostId: "h_1" }],
              hosts: [],
              me: { workspaces: [] },
            }
          : booking && path.startsWith("/relay/v1/tasks/")
            ? signedTask(decodeURIComponent(path.slice("/relay/v1/tasks/".length)), booking.ref)
            : { sections: [], ...(pool && { pool }) },
      bytes: new Uint8Array(),
    }),
  sandbox: () =>
    booking
      ? Effect.succeed({
          id: booking.id,
          taskId: booking.taskId,
          state: "running",
          place: null,
          waitSeconds: null,
          machineId: "m_sandbox",
          endsAt: null,
          reason: null,
        })
      : Effect.die("No sandbox booking was configured in this fixture."),
});

export const enrolledAs = (
  login: string,
  permissions: ReadonlyArray<string> = [],
  namedPermissions?: ReadonlyArray<string>,
  signedTakeover?: BanneretEnrolment.RelayEnrolment["signedTakeover"],
) =>
  Layer.succeed(BanneretEnrolment.BanneretEnrolment, {
    ...BanneretEnrolment.BanneretEnrolment.defaultValue(),
    relay: () =>
      Effect.succeed({
        signedTakeover,
        ...sandboxPolicyFixture(),
      } as unknown as BanneretEnrolment.RelayEnrolment),
    status: (relayOrigin: string) =>
      Effect.succeed({
        state: "configured" as const,
        workspaceId: "ent-0000000000000000",
        relayOrigin,
        me: {
          id: "p_me",
          login,
          role: { id: "member", name: "Member" },
          admission: "member" as const,
          permissions,
          ...(namedPermissions === undefined ? {} : { namedPermissions }),
        },
      }),
  });

export const takeoverRelay = (tracker: FakeTracker, policy: LeaseClockPolicy) => {
  const history: LeaseTakeoverAttestation[] = [];
  const attest = (notice: IssueComment) => {
    const commentId = notice.url!.split("#issuecomment-")[1]!;
    const acceptedAt = notice.createdAt;
    history.push({
      commentId,
      acceptedAt,
      policy,
      deadline: new Date(Date.parse(acceptedAt) + policy.objectionSeconds * 1000).toISOString(),
    });
  };
  const signedTakeover: BanneretEnrolment.RelayEnrolment["signedTakeover"] = (_ref, requestId) =>
    Effect.sync(() => {
      if (requestId !== undefined)
        attest(tracker.comments.find((entry) => takeoverRequestId(entry.body) === requestId)!);
      return { status: 200, etag: undefined, body: history, bytes: new Uint8Array() };
    });
  return { attest, signedTakeover };
};

/** The relay's shipped workflow document as far as take and release read it: the shipped reasons, `paused`. */
export const SHIPPED_WORKFLOW: WorkflowDocument = { releaseReasons: null, pauseLabel: "paused" };

/** Adds a board snapshot on which this person holds the tasks with these issue keys. */
export const withBoards = (
  relay: ReturnType<typeof sandboxPolicyFixture>,
  held: ReadonlyArray<string> | undefined,
): ReturnType<typeof sandboxPolicyFixture> => {
  if (!held) return relay;
  const index = {
    boards: [{ id: "main", title: "Main", mode: "dev", source: { kind: "filter" } }],
  };
  const board = {
    columns: [],
    cards: held.map((key) => ({
      ...signedTask(`app-${key}`, { ...ref, key }),
      lease: {
        holder: { login: ME },
        state: "active",
        since: "2026-11-01T10:00:00Z",
        lastSignalAt: "2026-11-01T10:00:00Z",
        staleAt: null,
        expiresAt: null,
      },
    })),
  };
  const files = new Map(
    [index, board].map((body) => {
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      return [NodeCrypto.createHash("sha256").update(bytes).digest("hex"), { body, bytes }];
    }),
  );
  const [indexHash, boardHash] = [...files.keys()];
  const head = { files: { boards: `sha256:${indexHash}`, "board.main": `sha256:${boardHash}` } };
  return {
    ...relay,
    signedGet: (path, options) => {
      if (!path.startsWith("/relay/v1/snapshot/")) return relay.signedGet(path, options);
      const file = files.get(path.split("/").at(-1)!);
      return Effect.succeed({
        status: 200,
        etag: undefined,
        body: file?.body ?? head,
        bytes: file?.bytes ?? new Uint8Array(),
      });
    },
  };
};

/** The document every relay origin reads, or none at all. */
const workflowLayer = (document: WorkflowDocument | null) =>
  Layer.succeed(WorkflowDocuments, { get: () => document, set: () => {} });

export const leases = (
  tracker: FakeTracker,
  enrolment: Layer.Layer<never> = enrolledAs(ME),
  readBackDelay: Duration.Input = 0,
  workflow: WorkflowDocument | null = SHIPPED_WORKFLOW,
  booking?: BookingFixture,
  /** Issue keys of the tasks the relay's boards show this person holding. */
  held?: ReadonlyArray<string>,
) =>
  Effect.service(LeaseService.LeaseService).pipe(
    Effect.provide(
      LeaseService.layerWith({ readBackDelay }).pipe(
        Layer.provide(
          Layer.mergeAll(
            leaseTrackerLayer(tracker),
            Layer.succeed(CommentEdits.CommentEdits, commentEdits(tracker)),
            Layer.effect(
              BanneretEnrolment.BanneretEnrolment,
              Effect.map(BanneretEnrolment.BanneretEnrolment, (service) => ({
                ...service,
                relay: (origin: string) =>
                  Effect.map(service.relay(origin), (relay) =>
                    workflow
                      ? ({
                          ...relay,
                          ...withBoards(sandboxPolicyFixture(workflow.pool, booking), held),
                        } as BanneretEnrolment.RelayEnrolment)
                      : relay,
                  ),
              })),
            ).pipe(Layer.provide(enrolment)),
            workflowLayer(workflow),
          ),
        ),
      ),
    ),
  );
