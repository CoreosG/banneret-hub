import { expect, it } from "@effect/vitest";
import { BANNERET_WORKTREES_WS_METHODS as methods, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { WorktreeJanitor, worktreeReviewHandlers } from "./Janitor.ts";
import { janitorWorld, threadShell, worktreeTestLayer } from "./janitor.testkit.ts";

it.live("a decision from Default expires when the project moves without a file change", () =>
  Effect.gen(function* () {
    const world = yield* janitorWorld();
    let owner: string | undefined = "personal";
    const rpcHandlers = worktreeReviewHandlers(() =>
      Effect.sync(() => {
        const current = owner;
        return () => current;
      }),
    );
    const file = world.worktree + "/notes.txt";
    yield* world.fs.writeFileString(file, "unsaved");
    yield* Effect.gen(function* () {
      const list = (workspaceId: string) => rpcHandlers[methods.needs]({ workspaceId });
      const [before] = yield* list("personal");
      expect(before).toBeDefined();
      owner = undefined;
      const unreadable = yield* rpcHandlers[methods.resolve]({
        path: before!.path,
        fingerprint: before!.fingerprint,
        action: "delete",
      }).pipe(Effect.flip);
      expect(unreadable.message).toMatch(/ownership/);
      expect(yield* world.fs.readFileString(file)).toBe("unsaved");
      owner = "solo";
      expect(yield* list("personal")).toEqual([]);
      const [after] = yield* list("solo");
      expect(after).toBeDefined();
      for (const action of ["delete", "archive", "keep"] as const) {
        const result = yield* rpcHandlers[methods.resolve]({
          path: before!.path,
          fingerprint: before!.fingerprint,
          action,
        }).pipe(Effect.flip);
        expect(result.message).toMatch(/changed/);
        expect(yield* world.fs.readFileString(file)).toBe("unsaved");
      }
      world.setThreads([
        threadShell({ id: ThreadId.make("replacement"), worktreePath: world.worktree }),
      ]);
      const stale = yield* rpcHandlers[methods.resolve]({
        path: after!.path,
        fingerprint: after!.fingerprint,
        action: "keep",
      }).pipe(Effect.flip);
      expect(stale.message).toMatch(/changed/);
      const [current] = yield* list("solo");
      yield* rpcHandlers[methods.resolve]({
        path: current!.path,
        fingerprint: current!.fingerprint,
        action: "keep",
      });
      expect(yield* list("solo")).toEqual([]);
    }).pipe(Effect.provideService(WorktreeJanitor, world.janitor));
  }).pipe(Effect.scoped, Effect.provide(worktreeTestLayer)),
);
