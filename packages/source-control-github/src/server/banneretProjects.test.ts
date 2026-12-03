import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";

import * as Projects from "./banneretProjects.ts";
import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubPullRequestApi from "./GitHubPullRequestApi.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRest from "./GitHubRest.ts";

it.effect(
  "uses the verified person's credential for project writes and resolves a converted draft",
  () =>
    Effect.gen(function* () {
      let active = "member-a";
      let converted = false;
      let statusAllowed = false;
      const mutations: Array<{ query: string; authorization: string | undefined }> = [];
      const credentials = Layer.succeed(GitHubCredentials.GitHubCredentials, {
        get: (host) =>
          Effect.sync(() => ({
            host,
            token: Redacted.make(active),
            source: "gh" as const,
            fingerprint: `${host}:${active}`,
          })),
        saved: () => Effect.succeedNone,
        fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
        invalidate: () => Effect.void,
      });
      const http = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            let reply: unknown;
            if (request.url.endsWith("/user")) {
              const login = request.headers["authorization"]?.slice("Bearer ".length);
              reply = { id: login === "member-a" ? 1 : 2, login };
            } else {
              const query =
                request.body._tag === "Uint8Array"
                  ? new TextDecoder().decode(request.body.body)
                  : "";
              if (query.includes("mutation"))
                mutations.push({ query, authorization: request.headers["authorization"] });
              if (query.includes("convertProjectV2DraftIssueItemToIssue")) {
                converted = true;
                // The mutation went through but the response reports failure.
                reply = { errors: [{ message: "Response lost" }] };
              } else if (query.includes("query BanneretProjectConversionTarget")) {
                reply = {
                  data: {
                    node: {
                      nameWithOwner: "example-org/example-app",
                      viewerPermission: "TRIAGE",
                      hasIssuesEnabled: true,
                    },
                  },
                };
              } else if (query.includes("updateProjectV2ItemFieldValue")) {
                reply = statusAllowed
                  ? { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item_1" } } } }
                  : { errors: [{ message: "Project write scope missing", type: "FORBIDDEN" }] };
              } else {
                // Simulate changing the active account after the operation has verified its credential.
                active = "member-b";
                reply = {
                  data: {
                    node: {
                      project: { id: "project_1" },
                      content: converted
                        ? {
                            __typename: "Issue",
                            id: "issue_1",
                            number: 42,
                            repository: { nameWithOwner: "example-org/example-app" },
                          }
                        : { __typename: "DraftIssue", id: "draft_1" },
                    },
                  },
                };
              }
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(reply), {
                headers: { "content-type": "application/json" },
              }),
            );
          }),
        ),
      );
      const projects = yield* Projects.make.pipe(
        Effect.provide(
          GitHubPullRequestApi.layer.pipe(
            Layer.provideMerge(GitHubAppAccess.layer),
            Layer.provideMerge(
              GitHubRest.layer.pipe(
                Layer.provideMerge(
                  Layer.mergeAll(
                    credentials,
                    http,
                    Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
                      enabled: false,
                      token: () => Effect.succeedNone,
                      invalidate: () => Effect.void,
                    }),
                  ),
                ),
                Layer.provideMerge(GitHubQuota.layer),
                Layer.provideMerge(SourceControlRateLimit.layer),
              ),
            ),
            Layer.provide(TestSourceControlHost.layer()),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
      const address = {
        host: "github.com",
        repository: "example-org/example-app",
        viewer: "member-a",
        project: "project_1",
        item: "item_1",
      };
      const convert = { ...address, draft: "draft_1", repositoryId: "repo_1", resolveOnly: false };
      const status = { ...address, key: "42", field: "field_1", option: "ready" };
      assert.strictEqual(yield* projects.convert(convert), "42");
      assert.include((yield* Effect.flip(projects.status(status))).detail, "Sign in as member-a");
      active = "member-a";
      assert.strictEqual(yield* projects.convert(convert), "42");
      active = "member-a";
      assert.include((yield* Effect.flip(projects.status(status))).detail, "project permissions");
      active = "member-a";
      statusAllowed = true;
      yield* projects.status(status);
      assert.deepStrictEqual(
        mutations.map(({ authorization }) => authorization),
        ["Bearer member-a", "Bearer member-a", "Bearer member-a"],
      );
      assert.strictEqual(
        mutations.filter(({ query }) => query.includes("convertProjectV2DraftIssueItemToIssue"))
          .length,
        1,
      );
    }),
);
