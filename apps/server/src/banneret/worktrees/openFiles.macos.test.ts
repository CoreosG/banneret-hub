// oxlint-disable effecttsgo/node-builtin-import -- a real process that holds a real file open.
// macOS deletes a file that is open, so only the process check keeps a worktree in use.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { janitorWorld, stopProcess, worktreeTestLayer } from "./janitor.testkit.ts";

/** A process working elsewhere that holds `file` open. The file's path is its only tie. */
const holding = (file: string) =>
  Effect.acquireRelease(
    Effect.callback<NodeChildProcess.ChildProcess>((resume) => {
      const child = NodeChildProcess.spawn(
        "sh",
        ["-c", 'exec 3>>"$1"; echo up; exec sleep 300', "sh", file],
        { cwd: "/", stdio: ["ignore", "pipe", "ignore"] },
      );
      child.stdout.once("data", () => resume(Effect.succeed(child)));
    }),
    (child) => stopProcess(child),
  );

describe.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "a worktree in use on macOS",
  () => {
    it.live("is kept, by cleanup and by Delete, while a file in it is open", () =>
      Effect.gen(function* () {
        const world = yield* janitorWorld();
        const log = NodePath.join(world.worktree, "dist", "server.log");
        NodeFS.mkdirSync(NodePath.dirname(log));
        NodeFS.writeFileSync(log, "log\n");
        const holder = yield* holding(log);
        const reason = `a running process is inside it (sleep, pid ${holder.pid})`;
        expect(yield* world.sweep).toMatchObject({
          outcome: "kept",
          reason: `A running process is inside it (sleep, pid ${holder.pid})`,
        });

        const notes = NodePath.join(world.worktree, "notes.txt");
        NodeFS.writeFileSync(notes, "irreplaceable\n");
        const [item] = yield* world.janitor.needs;
        const remove = world.janitor.resolve({
          path: item!.path,
          fingerprint: item!.fingerprint,
          action: "delete",
        });
        const error = yield* remove.pipe(Effect.flip);
        expect((error as Error).message).toBe(`It cannot be removed: ${reason}.`);
        expect(NodeFS.readFileSync(notes, "utf8")).toBe("irreplaceable\n");
        expect(NodeFS.existsSync(log)).toBe(true);

        yield* stopProcess(holder);
        yield* remove;
        expect(NodeFS.existsSync(world.worktree)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(worktreeTestLayer)),
    );
  },
);
