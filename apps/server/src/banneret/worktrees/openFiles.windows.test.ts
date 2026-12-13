// oxlint-disable effecttsgo/node-builtin-import -- real processes that hold real files open.
// What Windows itself does to a worktree in use: it refuses to delete an open file, and to move
// a folder that holds one. The running-process check is off by default, and never looks at open
// files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { vi } from "vite-plus/test";

import { janitorWorld, stopProcess, worktreeTestLayer } from "./janitor.testkit.ts";

const windows = HostProcess.Platform.defaultValue() === "win32";

const run = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof worktreeTestLayer> | Scope.Scope>,
) =>
  effect.pipe(
    Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    Effect.scoped,
    Effect.provide(worktreeTestLayer),
  );

/** A PowerShell that runs `script`, then waits. The file's path is not on its command line. */
const program = (script: string, cwd: string, file = "") =>
  Effect.acquireRelease(
    Effect.callback<NodeChildProcess.ChildProcess>((resume) => {
      const { PSModulePath: _, ...env } = process.env;
      const child = NodeChildProcess.spawn(
        windowsPowerShellPath(process.env),
        ["-NoProfile", "-NonInteractive", "-Command", `${script}; 'up'; Start-Sleep 300`],
        {
          cwd,
          env: { ...env, HELD: file },
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        },
      );
      child.stdout.once("data", () => resume(Effect.succeed(child)));
    }),
    (child) => stopProcess(child),
  );

/** Holds the file as most Windows programs do: others may read and write it, not delete it. */
const holding = (file: string) =>
  program(
    "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'ReadWrite')",
    process.env.SystemRoot!,
    file,
  );

/** A clean, pushed worktree with an ignored log, which cleanup is due to remove. */
const worldWithLog = Effect.gen(function* () {
  const world = yield* janitorWorld();
  const log = NodePath.join(world.worktree, "dist", "server.log");
  NodeFS.mkdirSync(NodePath.dirname(log));
  NodeFS.writeFileSync(log, "log\n");
  return { world, log };
});

describe.skipIf(!windows)("a worktree in use on Windows", () => {
  it.live.each(["", "1"])(
    "stays whole and clean while a file in it is open, and goes once it closes (check '%s')",
    (check) =>
      run(
        Effect.gen(function* () {
          vi.stubEnv("BANNERET_WINDOWS_PROCESS_CHECK", check);
          const { world, log } = yield* worldWithLog;
          const holder = yield* holding(log);
          expect(yield* world.sweep).toMatchObject({
            outcome: "failed",
            reason: expect.stringContaining("failed to delete"),
          });
          expect(NodeFS.existsSync(log)).toBe(true);
          expect(NodeFS.existsSync(NodePath.join(world.worktree, "tracked.txt"))).toBe(true);
          expect(yield* world.command(world.worktree, ["status", "--porcelain"])).toBe("");
          expect(yield* world.janitor.needs).toEqual([]);
          yield* stopProcess(holder);
          expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
          expect(NodeFS.existsSync(world.worktree)).toBe(false);
        }),
      ),
  );

  it.live("with the check on, keeps a worktree a program works in, deleting nothing", () =>
    run(
      Effect.gen(function* () {
        vi.stubEnv("BANNERET_WINDOWS_PROCESS_CHECK", "1");
        const { world, log } = yield* worldWithLog;
        const inside = yield* program("$null", NodePath.dirname(log));
        const kept = yield* world.sweep;
        expect(kept).toMatchObject({ outcome: "kept" });
        expect(kept!.reason).toBe(
          `A running process is inside it (powershell.exe, pid ${inside.pid})`,
        );
        expect(NodeFS.existsSync(log)).toBe(true);
        yield* stopProcess(inside);
        expect(yield* world.sweep).toMatchObject({ outcome: "removed" });
      }),
    ),
  );

  it.live("Delete removes nothing while a file in it is open", () =>
    run(
      Effect.gen(function* () {
        const { world, log } = yield* worldWithLog;
        const notes = NodePath.join(world.worktree, "notes.txt");
        NodeFS.writeFileSync(notes, "irreplaceable\n");
        const [item] = yield* world.janitor.needs;
        const remove = world.janitor.resolve({
          path: item!.path,
          fingerprint: item!.fingerprint,
          action: "delete",
        });
        const holder = yield* holding(log);
        const error = yield* remove.pipe(Effect.flip);
        expect((error as Error).message).toMatch(
          /^Nothing was removed\..*A program may have a file open in it/s,
        );
        expect(NodeFS.readFileSync(notes, "utf8")).toBe("irreplaceable\n");
        expect(NodeFS.existsSync(`${world.worktree}.banneret-removing`)).toBe(false);
        yield* stopProcess(holder);
        yield* remove;
        expect(NodeFS.existsSync(world.worktree)).toBe(false);
      }),
    ),
  );
});
