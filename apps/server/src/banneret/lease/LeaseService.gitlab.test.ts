// @effect-diagnostics globalDate:off globalDateInEffect:off - the stubbed GitLab writes ISO note times.
// Take, Release and Post review through the real GitLab driver, with `glab` stubbed at the process boundary.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { IssueTrackerKind, type ChatAsk } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import type { ProviderChangeRequestDetail } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitLabDriver from "@t3tools/source-control-gitlab/server/driver";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { postReview } from "../chat/PostReview.ts";
import { trackerDrivers } from "../trackers.ts";
import * as CommentEdits from "./CommentEdits.ts";
import * as LeaseService from "./LeaseService.ts";
import { LeaseTracker, repositoryTracker } from "./LeaseTracker.ts";
import { enrolledAs, EPOCH, ME, OTHER } from "./leaseTracker.testkit.ts";

const HOST = "gitlab.example.test";
const PROJECT = "group/sub/app";
const ISSUES = `projects/${encodeURIComponent(PROJECT)}/issues`;
const MERGE_REQUEST = `projects/${encodeURIComponent(PROJECT)}/merge_requests/12`;
const HEAD = "a".repeat(40);

const ref = {
  relayOrigin: "https://relay.example",
  tracker: IssueTrackerKind.make("gitlab"),
  host: HOST,
  scope: PROJECT,
  key: "7",
};

interface Note {
  readonly id: number;
  readonly body: string;
  readonly username: string;
  readonly createdAt: string;
  readonly lastEditedAt?: string;
}

/** One GitLab project with issue 7 and draft merge request 12, as `glab api` serves it. */
const newLab = () => ({
  notes: [] as Array<Note>,
  assignees: [] as Array<string>,
  labels: [] as Array<string>,
  mr: { draft: true, labels: [] as Array<string> },
  /** Whether the project or its groups define `paused`; GitLab's driver never creates a label. */
  pausedLabel: true,
  signedIn: new Set([HOST]),
  calls: [] as Array<{ readonly host: string | undefined; readonly path: string }>,
  writes: [] as Array<string>,
  nextId: 900,
});
type Lab = ReturnType<typeof newLab>;
const USERS: Readonly<Record<string, number>> = { [ME]: 11, [OTHER]: 12 };

const json = (value: unknown) =>
  Effect.succeed(TestSourceControlHost.processOutput(JSON.stringify(value)));

const glab =
  (lab: Lab) => (input: { args: ReadonlyArray<string>; env?: unknown; stdin?: string }) => {
    const host = (input.env as { GITLAB_HOST?: string } | undefined)?.GITLAB_HOST;
    const [, path = ""] = input.args;
    const flag = (name: string) => input.args[input.args.indexOf(name) + 1];
    const method = input.args.includes("--method") ? flag("--method") : "GET";
    const body =
      input.stdin === undefined ? {} : (JSON.parse(input.stdin) as Record<string, unknown>);
    lab.calls.push({ host, path });
    if (host === undefined || !lab.signedIn.has(host)) return json({});
    if (path === "user") return json({ username: ME });
    if (path === "graphql") {
      const query = String(body.query);
      if (!query.includes("lastEditedAt"))
        return Effect.succeed(TestSourceControlHost.processOutput("x"));
      const variables = body.variables as Record<string, string>;
      const data: Record<string, unknown> = {};
      for (const [name, gid] of Object.entries(variables)) {
        const note = lab.notes.find((n) => `gid://gitlab/Note/${n.id}` === gid);
        data[name] = note
          ? { createdAt: note.createdAt, lastEditedAt: note.lastEditedAt ?? null }
          : null;
      }
      return json({ data });
    }
    if (path.startsWith(`${ISSUES}?iids[]=7`))
      return json([
        {
          iid: 7,
          title: "Ship it",
          web_url: `https://${HOST}/${PROJECT}/-/issues/7`,
          description: "",
          author: { id: 12, username: OTHER, name: null },
          state: "opened",
          created_at: "2026-11-01T00:00:00Z",
          updated_at: "2026-11-01T00:00:00Z",
          closed_at: null,
          assignees: lab.assignees.map((username) => ({
            id: USERS[username],
            username,
            name: null,
          })),
          labels: lab.labels.map((name) => ({ name, color: "#000000" })),
          user_notes_count: lab.notes.length,
        },
      ]);
    if (path.startsWith(`${ISSUES}/7/notes`) && method === "POST") {
      const id = lab.nextId++;
      lab.notes.push({
        id,
        body: String(body.body),
        username: ME,
        createdAt: new Date(EPOCH - 1000 + id).toISOString(),
      });
      lab.writes.push(`note ${String(body.body).split("\n")[0]}`);
      return json({ id });
    }
    if (path.startsWith(`${ISSUES}/7/notes`))
      return json(
        path.includes("activity_filter")
          ? []
          : lab.notes.map((note) => ({
              id: note.id,
              body: note.body,
              author: { username: note.username },
              created_at: note.createdAt,
              system: false,
            })),
      );
    if (path.startsWith(`${ISSUES}/7/closed_by`))
      return json([
        {
          iid: 12,
          title: "Ship it",
          web_url: `https://${HOST}/${PROJECT}/-/merge_requests/12`,
          state: "opened",
          draft: lab.mr.draft,
          references: { full: `${PROJECT}!12` },
        },
      ]);
    if (
      path.startsWith(`${ISSUES}/7/resource_label_events`) ||
      path.startsWith(`${ISSUES}/7/related_merge_requests`) ||
      path.startsWith(`${ISSUES}/7/award_emoji`)
    )
      return json([]);
    if (path.startsWith("users?username=")) {
      const username = decodeURIComponent(path.slice("users?username=".length));
      return json([{ id: USERS[username], username }]);
    }
    if (path === `${ISSUES}/7` && method === "PUT") {
      if (typeof body.labels === "string") lab.labels = body.labels ? body.labels.split(",") : [];
      if (Array.isArray(body.assignee_ids))
        lab.assignees = body.assignee_ids.map(
          (id) => Object.entries(USERS).find(([, value]) => value === id)![0],
        );
      lab.writes.push(`issue assignees=${lab.assignees.join(",")} labels=${lab.labels.join(",")}`);
      return json({});
    }
    if (path.startsWith(`projects/${encodeURIComponent(PROJECT)}/labels/paused`))
      return json(lab.pausedLabel ? { name: "paused" } : {});
    if (path.startsWith(MERGE_REQUEST) && method === "PUT") {
      const added = typeof body.add_labels === "string" ? body.add_labels.split(",") : [];
      const removed = typeof body.remove_labels === "string" ? body.remove_labels.split(",") : [];
      lab.mr.labels = [...lab.mr.labels.filter((name) => !removed.includes(name)), ...added];
      lab.writes.push(`mr labels=${lab.mr.labels.join(",")}`);
      return json({});
    }
    if (path === `${MERGE_REQUEST}/notes` && method === "POST") {
      lab.writes.push(`mr note ${String(body.body).split("\n")[0]}`);
      return json({ id: 1 });
    }
    return Effect.die(`Unexpected glab ${method} ${path}`);
  };

/** The real GitLab driver over the stub. Merge request reads stay a fake: they are not under test. */
const gitLab = (lab: Lab) =>
  Effect.gen(function* () {
    const instance = yield* GitLabDriver.driver.make;
    const pullRequests = instance.pullRequests!;
    return trackerDrivers([
      {
        driver: GitLabDriver.driver,
        instance: {
          ...instance,
          pullRequests: {
            ...pullRequests,
            getChangeRequest: () =>
              Effect.sync(
                () =>
                  ({
                    state: "open",
                    isDraft: lab.mr.draft,
                    headSha: HEAD,
                    labels: lab.mr.labels.map((name) => ({ name, color: null })),
                  }) as unknown as ProviderChangeRequestDetail,
              ),
          },
        },
      },
    ]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestSourceControlHost.layer({ process: { run: glab(lab) as never } }),
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
        FetchHttpClient.layer,
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  );

const leases = (lab: Lab) =>
  Effect.gen(function* () {
    const find = yield* gitLab(lab);
    return yield* Effect.service(LeaseService.LeaseService).pipe(
      Effect.provide(
        LeaseService.layerWith({ readBackDelay: 0 }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(LeaseTracker, repositoryTracker(find)),
              Layer.succeed(CommentEdits.CommentEdits, CommentEdits.fromTrackers(find)),
              enrolledAs(ME),
            ),
          ),
        ),
      ),
    );
  });

describe("leases on GitLab through glab", () => {
  it.effect("takes a free issue: claim note, assignee and claimed label", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const lab = newLab();
      const result = yield* (yield* leases(lab)).take({ ...ref });
      expect([result.outcome, result.detail]).toEqual(["taken", undefined]);
      expect(result.status.lease).toMatchObject({ holder: ME, state: "active" });
      expect(lab.writes).toEqual([`note claim: ${ME}/hub`, `issue assignees=${ME} labels=claimed`]);
      expect(lab.calls.every((call) => call.host === HOST)).toBe(true);
    }),
  );

  it.effect("releases it and pauses the draft merge request after checking the login", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const lab = newLab();
      const service = yield* leases(lab);
      yield* service.take({ ...ref });
      lab.writes.length = 0;
      const result = yield* service.release({ ...ref, reason: "blocked", freeToContinue: true });
      expect(result.outcome).toBe("released");
      expect(lab.writes[0]).toMatch(/^note release: /);
      expect(lab.writes.slice(1)).toEqual(["issue assignees= labels=", "mr labels=paused"]);
    }),
  );

  it.effect("reports the release incomplete when the project has no paused label", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const lab = newLab();
      lab.pausedLabel = false;
      const service = yield* leases(lab);
      yield* service.take({ ...ref });
      const result = yield* service.release({ ...ref, reason: "blocked", freeToContinue: true });
      expect(result.outcome).toBe("incomplete");
      expect(result.detail).toMatch(
        /^Released, but adding paused to the draft pull request failed/,
      );
      expect(result.status.actions.finish).toBe(true);
      expect(lab.mr.labels).toEqual([]);
    }),
  );

  it.effect("ignores an edited claim note: the issue reads as free", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const lab = newLab();
      lab.notes.push({
        id: 500,
        body: `claim: ${OTHER}/desk`,
        username: OTHER,
        createdAt: new Date(EPOCH - 60_000).toISOString(),
        lastEditedAt: new Date(EPOCH - 30_000).toISOString(),
      });
      const status = yield* (yield* leases(lab)).check({ ...ref });
      expect(status.lease).toBeNull();
      expect(status.actions.take).toBe(true);
    }),
  );
});

describe("a tracker without comment edit times holds no lease", () => {
  it.effect.each(["forgejo", "linear", "unknown"])("refuses %s", (tracker) =>
    Effect.gen(function* () {
      const edits = CommentEdits.fromTrackers(() => undefined);
      const error = yield* Effect.flip(
        edits.read({
          tracker: IssueTrackerKind.make(tracker),
          host: HOST,
          scope: PROJECT,
          commentIds: [],
        }),
      );
      expect(error.message).toContain("cannot say when comments were edited");
    }),
  );
});

const reviewAsk = (host: string): ChatAsk => {
  const reviewer = { id: "p_reader", login: ME };
  const maker = { id: "p_maker", login: OTHER };
  return {
    id: "a_review",
    answerMessageId: "m_review",
    to: { kind: "agent", handle: "reader", owner: reviewer },
    choices: [],
    state: "answered",
    kind: "review",
    question: "Check retries",
    pr: { tracker: "gitlab", host, repo: PROJECT, number: 12, headSha: HEAD },
    depth: 1,
    answer: { by: "reader", text: "Retry drops one batch.", verdict: "findings", headSha: HEAD },
    receipts: [],
    createdAt: "2026-11-20T10:00:00Z",
    expiresAt: "2026-11-20T14:00:00Z",
    onBehalfOf: maker,
    from: { handle: "builder", owner: maker },
  };
};

const relayWith = (ask: ChatAsk) => ({
  status: Effect.succeed({
    state: "configured" as const,
    workspaceId: "ent",
    relayOrigin: "https://relay.test",
    me: {
      id: "p_me",
      login: ME,
      permissions: [],
      role: { id: "staff", name: "Staff" },
      admission: "member" as const,
    },
  }),
  signedChat: () =>
    Effect.succeed({
      status: 200,
      etag: undefined,
      bytes: new Uint8Array(),
      body: { items: [ask], nextCursor: null },
    }),
});

describe("Post review on GitLab through glab", () => {
  it.effect("posts the findings as a merge request note with the person's login", () =>
    Effect.gen(function* () {
      const lab = newLab();
      const find = yield* gitLab(lab);
      const ask = reviewAsk(HOST);
      const result = yield* postReview(relayWith(ask), find, ask.id);
      expect(result).toEqual({ ok: true, value: "Posted to GitLab" });
      expect(lab.writes).toEqual(["mr note findings"]);
    }),
  );

  it.effect("sends nothing to a host the person has no login on", () =>
    Effect.gen(function* () {
      const lab = newLab();
      const find = yield* gitLab(lab);
      const ask = reviewAsk("gitlab.attacker.test");
      const result = yield* postReview(relayWith(ask), find, ask.id);
      expect(result.ok).toBe(false);
      expect(lab.writes).toEqual([]);
      // Only the login check reaches that host, and it carries no login of the person's.
      expect(lab.calls).toEqual([{ host: "gitlab.attacker.test", path: "user" }]);
    }),
  );
});
