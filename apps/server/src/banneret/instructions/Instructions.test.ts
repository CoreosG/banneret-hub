// oxlint-disable effecttsgo/node-builtin-import -- a disposable home, and the entry point the file worker runs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type InstructionsInput, instructionsMethod, ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as BanneretRpc from "../rpc.ts";
import * as Instructions from "./Instructions.ts";

const write = (file: string, text: string) =>
  Effect.promise(async () => {
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, text);
  });

it.live("keeps copies in step when a turn ends, and answers only the person", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () =>
        NodeFSP.realpath(
          await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hub-instructions-service-")),
        ),
      ),
      (path) =>
        Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true, maxRetries: 10 })),
    );
    const home = NodePath.join(root, "home");
    const repo = NodePath.join(root, "repo");
    const source = NodePath.join(home, "AGENTS.md");
    const codex = NodePath.join(home, ".codex", "AGENTS.md");
    yield* write(source, "- Be brief.\n");
    yield* write(NodePath.join(repo, "CLAUDE.md"), "- Run the tests.\n");
    yield* write(NodePath.join(repo, "web", "CLAUDE.md"), "- Use React.\n");

    const events = yield* Queue.unbounded<unknown>();
    const layer = Instructions.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService)({
            streamDomainEvents: Stream.fromQueue(events) as never,
          }),
          Layer.mock(ProjectStoreV2)({
            getShell: () => Effect.succeedSome({ workspaceRoot: repo, archivedAt: null } as never),
          }),
          Layer.mock(ProviderInstanceRegistry)({
            listInstances: Effect.succeed(
              ["claudeAgent", "codex"].map((driver) => ({
                instanceId: driver,
                snapshot: { getSnapshot: Effect.succeed({ driver, installed: true }) },
              })) as never,
            ),
          }),
        ),
      ),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), NodePath.join(root, "base"))),
      Layer.provideMerge(NodeServices.layer),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      // Nothing inherited may point a provider at this computer's real folders.
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
      Layer.provide(
        Layer.succeed(HostProcess.Arguments, [
          "node",
          NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
        ]),
      ),
    );

    yield* Effect.gen(function* () {
      const ask = (input: InstructionsInput, person = true) =>
        Instructions.rpcHandlers(Effect.succeed(person))[instructionsMethod](input);
      const projectId = ProjectId.make("project-1");
      for (const input of [
        { kind: "status" },
        { kind: "keepInStep", on: true },
        { kind: "preview", projectId },
      ] as const)
        expect(yield* Effect.flip(ask(input, false))).toMatchObject({ reason: "refused" });
      // No provider has a folder in this home yet: that reads as nothing to show, not as a failure.
      expect(yield* ask({ kind: "status" })).toMatchObject({ state: "off", drift: [] });

      const { preview } = yield* ask({ kind: "preview" });
      yield* ask({ kind: "apply", previewId: preview!.id });
      yield* ask({ kind: "keepInStep", on: true });
      yield* write(source, "- Answer in French.\n");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "completed" } });
      yield* Effect.promise(() =>
        expect.poll(() => NodeFSP.readFile(codex, "utf8"), { timeout: 60_000 }).toContain("French"),
      );

      const project = yield* ask({ kind: "preview", projectId });
      yield* ask({ kind: "apply", previewId: project.preview!.id, projectId });
      const shared = (...folder: string[]) =>
        Effect.promise(() => NodeFSP.readFile(NodePath.join(repo, ...folder, "AGENTS.md"), "utf8"));
      expect(yield* shared()).toBe("- Run the tests.\n");
      expect(yield* shared("web")).toBe("- Use React.\n");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped),
);

// A person's WebSocket session sees only the services `sessionServices` hands it; without this one
// every read fell back to the default and Settings showed "couldn't be read or written".
it.effect("reaches a person's WebSocket session", () =>
  Effect.gen(function* () {
    const served = { run: () => Effect.die("served") } as never;
    const session = yield* BanneretRpc.sessionServices.pipe(
      Effect.provideService(Instructions.Instructions, served),
      Effect.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), { prefix: "hub-instructions-rpc-" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
      Effect.scoped,
    );
    expect(yield* Instructions.Instructions.pipe(Effect.provide(session))).toBe(served);
  }),
);
