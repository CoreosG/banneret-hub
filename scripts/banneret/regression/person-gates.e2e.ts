import { AuthSessionId, ProjectId, TASK_LEASE_WS_METHODS, ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { HUB_HOME, test, WEB } from "./hub.ts";
import { cliClient, pairedClient, personClient } from "./sessions.ts";
import { makeState, runPromise } from "../../scenarios/t3.ts";

const PERSON_ONLY = /only (a|the) (confirmed device|person)/i;
const thread = ThreadId.make("regression-no-such-thread");

test(
  "Authenticated sessions use normal access without workspace approvals",
  WEB,
  async ({ app }) => {
    const origin = app.baseUrl ?? "";
    const answers = await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sessions = {
            person: yield* personClient(origin),
            cli: yield* cliClient(origin),
            paired: yield* pairedClient(origin),
          };
          const answer = <A, E>(call: Effect.Effect<A, E>) =>
            call.pipe(
              Effect.as("reached"),
              Effect.catch((error) =>
                Effect.succeed(String((error as { message?: string }).message)),
              ),
            );
          const run = (client: (typeof sessions)[keyof typeof sessions]) =>
            Effect.all({
              approve: answer(client["plugins.decide"]({ id: "none", choice: "once", reason: "" })),
              confirm: answer(
                client["memory.confirmProposals"]({ threadId: thread, confirmationId: "none" }),
              ),
              grant: answer(
                client["server.banneretPeerGrantAct"]({
                  kind: "decide",
                  id: "none",
                  decision: "confirm",
                  action: "grant",
                  threadId: thread,
                  linkId: null,
                }),
              ),
              device: answer(
                client["server.banneretPersonDevices"]({
                  action: "confirm",
                  sessionId: AuthSessionId.make("no-such-device"),
                  confirmed: true,
                }),
              ),
              worktree: answer(
                client["workspace.approveLayoutCommands"]({
                  projectId: ProjectId.make("fixture-missing"),
                  approvals: [{ kind: "create", command: "git status" }],
                }),
              ),
              main: answer(
                client[TASK_LEASE_WS_METHODS.orchestrator]({ action: "set", threadId: thread }),
              ),
            });
          return {
            person: yield* run(sessions.person),
            cli: yield* run(sessions.cli),
            paired: yield* run(sessions.paired),
          };
        }),
      ),
    );
    for (const result of Object.values(answers)) {
      expect(result.approve).toBe("No approval is required.");
      expect(result.grant).toBe("reached");
      expect(result.device).toBe("reached");
      expect(result.worktree).not.toMatch(PERSON_ONLY);
      expect(result.main).not.toMatch(PERSON_ONLY);
    }
    expect(answers.cli.main).toBe("Ask your person to make this main orchestrator change.");
    expect(answers.paired.main).toBe(answers.person.main);
    expect(answers.cli.confirm).toMatch(PERSON_ONLY);
    expect(answers.paired.confirm).not.toMatch(PERSON_ONLY);

    const rootChange = await runPromise(
      Effect.gen(function* () {
        const issued = yield* makeState(HUB_HOME).cli(["auth", "session", "issue", "--token-only"]);
        return yield* HttpClient.execute(
          HttpClientRequest.post(`${origin}/api/projects/mutate`).pipe(
            HttpClientRequest.bearerToken(issued.stdout.trim()),
            HttpClientRequest.bodyJsonUnsafe({
              type: "project.update",
              projectId: "fixture-project",
              commandId: "fixture-root-update",
              workspaceRoot: "/fixture/replacement",
            }),
          ),
        );
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    );
    expect(rootChange.status).toBe(400);
    expect(await runPromise(rootChange.json)).toMatchObject({ reason: "invalid_command" });
  },
);
