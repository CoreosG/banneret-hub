import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { expect } from "e2e";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ScenarioError } from "../../scenarios/shell.ts";
import { environmentId, makeState, runPromise } from "../../scenarios/t3.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { personClient } from "./sessions.ts";
import { joinCompany, startThread } from "./support.ts";

/** A run about one thread, which then waits. */
const ABOUT_THREAD = `export default T3.workflow("about-thread",
  { version: 1, payload: Schema.Struct({ threadId: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* T3.subject({ threadId: payload.threadId });
    yield* T3.wait("go", { returns: Schema.String });
  }));
`;

const workflowsOn = (origin: string, on: boolean) =>
  runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const person = yield* personClient(origin);
        yield* person["server.updateSettings"]({ patch: { workflowsEnabled: on } });
      }),
    ),
  );

test("the CLI tracks company membership", WEB, async ({ app, t3 }) => {
  const project = await t3.project("Local CLI company project");
  const origin = app.baseUrl ?? "";
  const login = "cli-owner";
  const definition = `${HUB_HOME}/workflows/about-thread.ts`;
  const relay = await joinCompany(
    origin,
    {
      autoApprove: false,
      displayName: "Local CLI Company",
    },
    login,
  );
  try {
    const company = await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const person = yield* personClient(origin);
          const workspace = (yield* person["banneretWorkspaces.list"]({})).workspaces.find(
            (entry) => entry.relay?.origin === relay.url,
          );
          if (!workspace) return yield* new ScenarioError({ message: "Missing joined workspace." });
          yield* person["banneretWorkspaces.put"]({
            workspaces: [
              {
                ...workspace,
                updatedAt: DateTime.formatIso(yield* DateTime.now),
                projectKeys: [
                  `path:${yield* environmentId(origin)}:${normalizeProjectPathForComparison(project)}`,
                ],
              },
            ],
          });
          return workspace.id;
        }),
      ),
    );
    const { cli } = makeState(HUB_HOME);
    const title = "CLI-started company thread";
    const { threadId } = await startThread({
      project,
      title,
      message: "Initial company message",
      provider: "devReplay",
      model: "multi-turn",
    });
    const list = async (workspace: ReadonlyArray<string>) =>
      JSON.parse(
        (await runPromise(cli(["thread", "list", "--project", project, "--json", ...workspace])))
          .stdout,
      );
    expect(await list([])).toEqual(expect.arrayContaining([expect.objectContaining({ threadId })]));
    expect(await list(["--workspace", company])).toEqual(
      expect.arrayContaining([expect.objectContaining({ threadId })]),
    );
    expect(await list(["--workspace", "personal"])).toEqual([]);
    const text = async (workspace: ReadonlyArray<string>) =>
      (await runPromise(cli(["thread", "list", "--project", project, ...workspace]))).stdout;
    for (const workspace of [[], ["--workspace", company]]) {
      expect(await text(workspace)).toContain(`  Local CLI Company  ${title}`);
    }
    expect(await text(["--workspace", "personal"])).not.toContain(title);

    const show = ["thread", "show", threadId, "--json"];
    expect(JSON.parse((await runPromise(cli(show))).stdout).thread.title).toBe(title);
    const message = "Follow-up sent by the local CLI";
    const send = ["thread", "send", threadId, message];
    for (const command of [show, send]) {
      const refused = await runPromise(cli([...command, "--workspace", "personal"], [1]));
      expect(refused.stderr).toContain("in another workspace");
    }
    await runPromise(cli([...send, "--wait", "--json"], [0, 2]));
    const shown = JSON.parse((await runPromise(cli([...show, "--workspace", company]))).stdout);
    expect(shown.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: "user", text: message })]),
    );

    // `t3 workflow` reaches a run through the thread it is about, by the same rules.
    await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory((yield* Path.Path).dirname(definition), { recursive: true });
        yield* fs.writeFileString(definition, ABOUT_THREAD);
      }),
    );
    await workflowsOn(origin, true);
    const input = JSON.stringify({ threadId });
    const { run } = JSON.parse(
      (
        await runPromise(
          cli(["workflow", "start", "about-thread", "--key", threadId, "--input", input, "--json"]),
        )
      ).stdout,
    );
    const runs = async (workspace: ReadonlyArray<string>) =>
      (
        JSON.parse(
          (await runPromise(cli(["workflow", "list", "--json", ...workspace]))).stdout,
        ) as ReadonlyArray<{ runId: string }>
      ).map((entry) => entry.runId);
    // Until the run says what it is about, it belongs to no workspace.
    await expect.poll(() => runs(["--workspace", "personal"])).not.toContain(run.runId);
    expect(await runs([])).toContain(run.runId);
    expect(await runs(["--workspace", company])).toContain(run.runId);
    const showRun = ["workflow", "show", run.runId];
    const elsewhere = await runPromise(cli([...showRun, "--workspace", "personal"], [1]));
    expect(elsewhere.stderr).toContain("That run is in another workspace");

    relay.removeStaff(login);
    expect(await list([])).toEqual([]);
    expect(await runs([])).not.toContain(run.runId);
    const unverified = await runPromise(cli(showRun, [1]));
    expect(unverified.stderr).toContain("could not verify membership in Local CLI Company");
    for (const command of [show, send]) {
      const refused = await runPromise(cli(command, [1]));
      expect(refused.stderr).toContain("could not verify membership in Local CLI Company");
      expect(refused.stderr).toContain("Check its connection and enrolment in the Hub app");
    }
    const refusedLaunch = await runPromise(
      cli(
        [
          "thread",
          "start",
          project,
          "No launch after removal",
          "--provider",
          "devReplay",
          "--model",
          "multi-turn",
          "--title",
          "Revoked launch",
          "--json",
        ],
        [1],
      ),
    );
    expect(refusedLaunch.stderr).toContain("Could not confirm with Local CLI Company's relay");
  } finally {
    await workflowsOn(origin, false);
    await runPromise(
      Effect.gen(function* () {
        yield* (yield* FileSystem.FileSystem).remove(definition, { force: true });
      }),
    );
    await relay.close();
  }
});
