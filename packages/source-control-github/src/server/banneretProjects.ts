import { TaskLeaseError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GraphQL, GraphQLClient, GraphQLGroup } from "effect/graphql";

import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import { GitHubPullRequestApi } from "./GitHubPullRequestApi.ts";

const ItemContent = Schema.Struct({
  __typename: Schema.String,
  id: Schema.String,
  number: Schema.optional(Schema.Number),
  repository: Schema.optional(Schema.Struct({ nameWithOwner: Schema.String })),
});

const ProjectItem = GraphQL.query("BanneretProjectItem", {
  document: {
    fragments: [],
    variables: [{ name: "item", body: "ID!" }],
    selections: [
      {
        name: "node",
        body: [
          "(id:$",
          "item",
          "){...on ProjectV2Item{project{id} content{__typename ...on DraftIssue{id} ...on Issue{id number repository{nameWithOwner}} ...on PullRequest{id number repository{nameWithOwner}}}}}",
        ],
      },
    ],
  },
  variables: { item: Schema.String },
  result: Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        project: Schema.Struct({ id: Schema.String }),
        content: Schema.NullOr(ItemContent),
      }),
    ),
  }),
});

const ConversionTarget = GraphQL.query("BanneretProjectConversionTarget", {
  document: {
    fragments: [],
    variables: [{ name: "repository", body: "ID!" }],
    selections: [
      {
        name: "node",
        body: [
          "(id:$",
          "repository",
          "){...on Repository{nameWithOwner viewerPermission hasIssuesEnabled}}",
        ],
      },
    ],
  },
  variables: { repository: Schema.String },
  result: Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        nameWithOwner: Schema.String,
        viewerPermission: Schema.NullOr(Schema.String),
        hasIssuesEnabled: Schema.Boolean,
      }),
    ),
  }),
});

const Conversion = GraphQL.mutation("BanneretConvertProjectDraft", {
  document: {
    fragments: [],
    variables: [
      { name: "item", body: "ID!" },
      { name: "repository", body: "ID!" },
    ],
    selections: [
      {
        name: "convertProjectV2DraftIssueItemToIssue",
        body: ["(input:{itemId:$", "item", " repositoryId:$", "repository", "}){clientMutationId}"],
      },
    ],
  },
  variables: { item: Schema.String, repository: Schema.String },
  result: Schema.Struct({
    convertProjectV2DraftIssueItemToIssue: Schema.NullOr(
      Schema.Struct({
        clientMutationId: Schema.NullOr(Schema.String),
      }),
    ),
  }),
});

const Status = GraphQL.mutation("BanneretSetProjectStatus", {
  document: {
    fragments: [],
    variables: [
      { name: "item", body: "ID!" },
      { name: "project", body: "ID!" },
      { name: "field", body: "ID!" },
      { name: "option", body: "String!" },
    ],
    selections: [
      {
        name: "updateProjectV2ItemFieldValue",
        body: [
          "(input:{itemId:$",
          "item",
          " projectId:$",
          "project",
          " fieldId:$",
          "field",
          " value:{singleSelectOptionId:$",
          "option",
          "}}){projectV2Item{id}}",
        ],
      },
    ],
  },
  variables: {
    item: Schema.String,
    project: Schema.String,
    field: Schema.String,
    option: Schema.String,
  },
  result: Schema.Struct({
    updateProjectV2ItemFieldValue: Schema.NullOr(
      Schema.Struct({
        projectV2Item: Schema.NullOr(Schema.Struct({ id: Schema.String })),
      }),
    ),
  }),
});

const operations = GraphQLGroup.make(ProjectItem, ConversionTarget, Conversion, Status).middleware(
  GitHubGraphQlClient.GitHubGraphQlAuth,
);

interface ProjectAddress {
  readonly host: string;
  readonly repository: string;
  readonly viewer: string;
  readonly project: string;
  readonly item: string;
}

const TAKE_ACCESS = new Set(["TRIAGE", "WRITE", "MAINTAIN", "ADMIN"]);

const isLeaseError = Schema.is(TaskLeaseError);
const refused = (detail: string) => new TaskLeaseError({ reason: "refused", detail });

export const make = Effect.gen(function* () {
  const api = yield* GitHubPullRequestApi;
  const client = yield* GraphQLClient.make(operations).pipe(
    Effect.provide(GitHubGraphQlClient.layer),
  );
  const read = Effect.fn("GitHubProjects.readItem")(function* (input: ProjectAddress) {
    const { node } = yield* client
      .BanneretProjectItem({ item: input.item })
      .pipe(GitHubGraphQlClient.call({ host: input.host, operation: "banneretProjectItem" }));
    if (node?.project.id !== input.project || !node.content)
      return yield* refused("This project item is no longer visible on this machine.");
    return node.content;
  });
  const signedIn = <A, E, R>(input: ProjectAddress, detail: string, work: Effect.Effect<A, E, R>) =>
    api
      .withVerifiedCredential<A, E | TaskLeaseError, R>(
        { cwd: "/", host: input.host, repository: input.repository },
        ({ viewer }) =>
          viewer.toLowerCase() === input.viewer.toLowerCase()
            ? work
            : Effect.fail(refused(`Sign in as ${input.viewer} on this machine.`)),
      )
      .pipe(
        Effect.mapError((error) =>
          isLeaseError(error) ? error : new TaskLeaseError({ reason: "failed", detail }),
        ),
      );
  return {
    convert: Effect.fn("GitHubProjects.convertDraft")(function* (
      input: ProjectAddress & {
        readonly draft: string | undefined;
        readonly repositoryId: string;
        readonly resolveOnly: boolean;
      },
    ) {
      return yield* signedIn(
        input,
        "Could not create the issue. Check your tracker sign-in and project permissions.",
        Effect.gen(function* () {
          const content = yield* read(input);
          if (content.__typename === "DraftIssue") {
            if (input.resolveOnly || !input.draft || content.id !== input.draft)
              return yield* refused("This project item no longer identifies the confirmed draft.");
            const target = yield* client
              .BanneretProjectConversionTarget({ repository: input.repositoryId })
              .pipe(
                GitHubGraphQlClient.call({
                  host: input.host,
                  operation: "banneretProjectConversionTarget",
                }),
              );
            if (
              !target.node?.hasIssuesEnabled ||
              target.node.nameWithOwner.toLowerCase() !== input.repository.toLowerCase() ||
              !TAKE_ACCESS.has(target.node.viewerPermission ?? "")
            ) {
              return yield* refused(
                "You need triage access in the target repository to create and take this issue.",
              );
            }
            // The tracker converts the item in place. If the reply was lost, read its content again.
            yield* client
              .BanneretConvertProjectDraft({
                item: input.item,
                repository: input.repositoryId,
              })
              .pipe(
                GitHubGraphQlClient.call({
                  host: input.host,
                  operation: "banneretConvertProjectDraft",
                }),
                Effect.result,
              );
          }
          const issue = content.__typename === "DraftIssue" ? yield* read(input) : content;
          if (
            issue.__typename !== "Issue" ||
            !issue.number ||
            issue.repository?.nameWithOwner.toLowerCase() !== input.repository.toLowerCase()
          )
            return yield* refused(
              "The tracker did not confirm an issue in the target repository. Check your tracker sign-in and permissions.",
            );
          return String(issue.number);
        }),
      );
    }),
    status: Effect.fn("GitHubProjects.writeStatus")(function* (
      input: ProjectAddress & {
        readonly key: string;
        readonly field: string;
        readonly option: string;
      },
    ) {
      return yield* signedIn(
        input,
        "Check your tracker sign-in and project permissions.",
        Effect.gen(function* () {
          const content = yield* read(input);
          if (
            String(content.number) !== input.key ||
            content.repository?.nameWithOwner.toLowerCase() !== input.repository.toLowerCase()
          )
            return yield* refused("The project item no longer points to this task.");
          const { updateProjectV2ItemFieldValue } = yield* client
            .BanneretSetProjectStatus({
              item: input.item,
              project: input.project,
              field: input.field,
              option: input.option,
            })
            .pipe(
              GitHubGraphQlClient.call({ host: input.host, operation: "banneretSetProjectStatus" }),
            );
          if (updateProjectV2ItemFieldValue?.projectV2Item?.id !== input.item)
            return yield* refused("The tracker did not confirm the status change.");
        }),
      );
    }),
  };
});
