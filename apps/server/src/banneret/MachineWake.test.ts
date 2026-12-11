import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { makeMachineWake, readWakeCommands, setWakeCommand } from "./MachineWake.ts";

const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");

const world = () => {
  const state = {
    commands: { [studio]: "wake studio-pc" } as Record<string, string>,
    up: false,
    /** How many reads of the links after the command before the machine answers. */
    bootsAfter: 2,
    succeeds: true,
    /** The command keeps running, like an ssh session a started server holds open. */
    hangs: false,
    stopped: false,
    ran: [] as string[],
    asked: 0,
  };
  const wake = makeMachineWake({
    commands: Effect.sync(() => state.commands),
    links: Effect.sync(() => {
      state.asked += 1;
      if (state.ran.length > 0 && state.succeeds && state.bootsAfter-- <= 0) state.up = true;
      return [
        { environmentId: studio, answers: state.up },
        { environmentId: laptop, answers: true },
      ];
    }),
    run: (command) =>
      Effect.sync(() => {
        state.ran.push(command);
        return state.succeeds;
      }).pipe(
        Effect.tap(() => (state.hangs ? Effect.never : Effect.void)),
        Effect.onInterrupt(() => Effect.sync(() => (state.stopped = true))),
      ),
  });
  return { state, wake };
};

describe("waking a linked machine", () => {
  it.effect("lists only machines with a command, and asks none while no command is set", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      expect((yield* wake.list).machines).toEqual([
        { environmentId: studio, command: "wake studio-pc", answers: false },
      ]);
      state.commands = {};
      state.asked = 0;
      expect((yield* wake.list).machines).toEqual([]);
      expect(state.asked).toBe(0);
    }),
  );

  it.effect("runs the command, then waits for the machine to answer", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      const woken = yield* Effect.forkChild(wake.wake(studio));
      yield* TestClock.adjust("1 minute");
      expect((yield* Fiber.join(woken)).machines[0]?.answers).toBe(true);
      expect(state.ran).toEqual(["wake studio-pc"]);
    }),
  );

  it.effect("does not wait for a command that keeps running once the machine answers", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      state.hangs = true;
      const woken = yield* Effect.forkChild(wake.wake(studio));
      yield* TestClock.adjust("20 seconds");
      const exit = woken.pollUnsafe();
      expect(exit?._tag).toBe("Success");
      expect((yield* Fiber.join(woken)).machines[0]?.answers).toBe(true);
      expect(state.stopped).toBe(true);
    }),
  );

  it.effect("two clicks run the command once", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      const both = yield* Effect.forkChild(
        Effect.all([wake.wake(studio), wake.wake(studio)], { concurrency: 2 }),
      );
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(both);
      expect(state.ran).toHaveLength(1);
    }),
  );

  it.effect("says it did not answer when the command fails or the machine stays down", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      state.succeeds = false;
      expect((yield* wake.wake(studio)).machines[0]?.answers).toBe(false);
      state.succeeds = true;
      state.bootsAfter = 1_000;
      const woken = yield* Effect.forkChild(wake.wake(studio));
      yield* TestClock.adjust("4 minutes");
      expect((yield* Fiber.join(woken)).machines[0]?.answers).toBe(false);
    }),
  );

  it.effect("runs nothing for a machine that already answers or has no command", () =>
    Effect.gen(function* () {
      const { state, wake } = world();
      state.up = true;
      yield* wake.wake(studio);
      expect(yield* Effect.flip(wake.wake(laptop))).toMatchObject({ code: "no_command" });
      expect(state.ran).toEqual([]);
    }),
  );
});

describe("the saved wake commands", () => {
  const layer = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-wake-test-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  );

  it.effect("keeps one per link, and removes it", () =>
    Effect.gen(function* () {
      expect(yield* readWakeCommands).toEqual({});
      yield* setWakeCommand(studio, "wake studio-pc");
      yield* setWakeCommand(laptop, "wake laptop");
      yield* setWakeCommand(studio, "wake studio-pc --now");
      expect(yield* readWakeCommands).toEqual({
        [studio]: "wake studio-pc --now",
        [laptop]: "wake laptop",
      });
      yield* setWakeCommand(studio, null);
      expect(yield* readWakeCommands).toEqual({ [laptop]: "wake laptop" });
    }).pipe(Effect.provide(layer)),
  );
});
