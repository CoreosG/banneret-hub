// oxlint-disable effecttsgo/global-date -- The relay and tracker must agree on when their lease comments landed.
import * as Effect from "effect/Effect";
import { serveFakeGitHub } from "../../metrics/core/forge.ts";
import { FakeForgeReply, type ForgeReply } from "./fakeForgeReply.ts";

interface Comment {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export const RECEIVER = "bench"; // The login served by the fake GitHub's identity endpoint.
export const GIVER = "person-giver";
const REPOSITORY = "example-org/example-app";

export function handoffTracker(titles: ReadonlyArray<string>) {
  const issues = titles.map((title, index) => ({
    id: `task-${index + 1}`,
    title,
    repository: REPOSITORY,
    assignees: [GIVER],
    labels: ["claimed"],
    comments: [
      {
        author: GIVER,
        body: `claim: ${GIVER}/hub`,
        createdAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ] as Comment[],
  }));
  type Issue = (typeof issues)[number];
  let mirror: ((issue: Issue, comments: ReadonlyArray<Comment>) => Promise<unknown>) | undefined;

  const release = async (issue: Issue) => {
    const comment = {
      author: GIVER,
      body: "release: handing_over",
      createdAt: new Date().toISOString(),
    };
    issue.comments.push(comment);
    issue.assignees = [];
    issue.labels = [];
    await mirror?.(issue, [comment]);
  };
  const pageInfo = { hasNextPage: false, endCursor: null };
  const actor = (login: string) => ({
    __typename: "User",
    login,
    name: null,
    avatarUrl: "https://bench.test/avatar",
  });
  const reply: ForgeReply = async ({ method, path, body }) => {
    if (path === "/api/graphql") {
      const {
        operationName,
        query,
        variables = {},
      } = body as {
        operationName?: string;
        query?: string;
        variables?: Record<string, unknown>;
      };
      const operation = operationName ?? /\bquery\s+(\w+)/.exec(query ?? "")?.[1];
      if (operation === "IssueViewer") return { data: { viewer: { login: RECEIVER } } };
      if (operation !== "IssueDetail" && operation !== "IssueNodeId") return undefined;
      const number = Number(variables.number);
      const issue = issues[number - 1];
      if (!issue) return { data: { repository: null, viewer: { login: RECEIVER } } };
      const url = `https://bench.test/${REPOSITORY}/issues/${number}`;
      const node = {
        __typename: "Issue",
        id: `issue-${number}`,
        number,
        url,
        title: issue.title,
        state: "OPEN",
        stateReason: null,
        author: actor(GIVER),
        createdAt: issue.comments[0]!.createdAt,
        updatedAt: issue.comments.at(-1)!.createdAt,
        closedAt: null,
        body: "",
        viewerCanUpdate: true,
        viewerCanClose: true,
        viewerCanReopen: false,
        assignees: { pageInfo, nodes: issue.assignees.map(actor) },
        labels: { pageInfo, nodes: issue.labels.map((name) => ({ name, color: "000000" })) },
        reactionGroups: [],
        comments: {
          totalCount: issue.comments.length,
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: issue.comments.map((comment, index) => ({
            id: `comment-${number}-${index}`,
            author: actor(comment.author),
            body: comment.body,
            createdAt: comment.createdAt,
            url: `${url}#issuecomment-${number * 1000 + index}`,
            reactionGroups: [],
          })),
        },
        closedByPullRequestsReferences: null,
        timelineItems: { nodes: [] },
      };
      return {
        data: {
          viewer: { login: RECEIVER },
          repository: { viewerPermission: "WRITE", issue: node },
        },
      };
    }
    const commentId = /^\/api\/v3\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(path)?.[1];
    if (method === "GET" && commentId) {
      const id = Number(commentId);
      const comment = issues[Math.floor(id / 1000) - 1]?.comments[id % 1000];
      if (!comment) throw new Error(`Unknown fixture comment ${id}`);
      return { created_at: comment.createdAt, updated_at: comment.createdAt };
    }
    const resource = /^\/api\/v3\/repos\/[^/]+\/[^/]+\/issues\/(\d+)(\/comments)?$/.exec(path);
    if (!resource) return undefined;
    const issue = issues[Number(resource[1]) - 1];
    if (!issue) return undefined;
    if (method === "POST" && resource[2]) {
      const comment = {
        author: RECEIVER,
        body: (body as { body: string }).body,
        createdAt: new Date().toISOString(),
      };
      issue.comments.push(comment);
      await mirror?.(issue, [comment]);
      return {};
    }
    if (method === "PATCH" && !resource[2]) {
      const update = body as { assignees?: string[]; labels?: string[] };
      if (update.assignees) issue.assignees = update.assignees;
      if (update.labels) issue.labels = update.labels;
      await mirror?.(issue, []);
      return {
        assignees: issue.assignees.map((login) => ({ login })),
        labels: issue.labels.map((name) => ({ name })),
      };
    }
  };

  return {
    issues,
    release,
    forge: serveFakeGitHub().pipe(Effect.provideService(FakeForgeReply, reply)),
    mirrorWith(control: (path: string, input: unknown) => Promise<unknown>) {
      mirror = (issue, comments) =>
        control("/board/tracker", {
          taskId: issue.id,
          comments,
          assignees: issue.assignees,
          labels: issue.labels,
        });
    },
  };
}
