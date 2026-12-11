import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpRouter } from "effect/http";

import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import type { PeerLinks } from "../../peer/PeerLinks.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { DutyTask } from "./dutyLoop.ts";
import { makeSeatRunner } from "./seatRunner.ts";
import {
  installSeatRuns,
  layer as seatRoutes,
  makeSeatRuns,
  type SeatRunStart,
  type SeatRunState,
} from "./seatRuns.ts";

const model = { provider: "codex", id: "release-model" };
const input = (key: string): SeatRunStart => ({
  relayOrigin: "https://relay.test",
  personaId: "release-guide",
  operatorId: "ada",
  model,
  title: "Scheduled check",
  prompt: "Look at the release notes.",
  key,
});

/** The shared machine's threads and company, answering what the test says. */
const fakeMachine = () => {
  const opened: SeatRunStart[] = [];
  const stopped: string[] = [];
  const now: { holds: boolean; state: SeatRunState } = { holds: true, state: { ended: false } };
  return {
    opened,
    stopped,
    now,
    machine: {
      open: (run: SeatRunStart) => Effect.sync(() => `run-${opened.push(run)}`),
      read: () => Effect.sync(() => now.state),
      stop: (id: string) => Effect.sync(() => void stopped.push(id)),
      held: () => Effect.sync(() => now.holds),
    },
  };
};

describe("a shared machine's duty runs", () => {
  it.effect("start once for one key, and stop when the holder goes quiet", () =>
    Effect.gen(function* () {
      const { machine, opened, stopped } = fakeMachine();
      const runs = makeSeatRuns(machine);
      expect(yield* runs.start("link", input("first"))).toBe("run-1");
      expect(yield* runs.start("link", input("first"))).toBe("run-1");
      expect(opened).toHaveLength(1);

      // Asking about the run is what keeps it going.
      yield* TestClock.adjust("4 minutes");
      yield* runs.state("link", "run-1");
      yield* TestClock.adjust("4 minutes");
      yield* runs.sweep;
      expect(stopped).toEqual([]);
      yield* TestClock.adjust("1 minute");
      yield* runs.sweep;
      expect(stopped).toEqual(["run-1"]);
    }),
  );

  it.effect("stop when the company no longer shows the person holding the duty", () =>
    Effect.gen(function* () {
      const { machine, stopped, now } = fakeMachine();
      const runs = makeSeatRuns(machine);
      yield* runs.start("link", input("first"));
      yield* runs.sweep;
      expect(stopped).toEqual([]);
      now.holds = false;
      yield* runs.sweep;
      expect(stopped).toEqual(["run-1"]);
    }),
  );

  it.effect("never read or stop a thread that is not one of them", () =>
    Effect.gen(function* () {
      const { machine, stopped } = fakeMachine();
      const runs = makeSeatRuns(machine);
      expect(yield* runs.state("link", "some-thread")).toBeNull();
      expect(yield* runs.stop("link", "some-thread")).toBe(false);
      expect(stopped).toEqual([]);
    }),
  );

  it.effect("belong to the link that started them, even to another that knows the key", () =>
    Effect.gen(function* () {
      const { machine, stopped } = fakeMachine();
      const runs = makeSeatRuns(machine);
      expect(yield* runs.start("link", input("first"))).toBe("run-1");
      // The other link gets a run of its own, admitted like any other.
      expect(yield* runs.start("other-link", input("first"))).toBe("run-2");
      expect(yield* runs.state("other-link", "run-1")).toBeNull();
      expect(yield* runs.stop("other-link", "run-1")).toBe(false);
      expect(stopped).toEqual([]);
      expect(yield* runs.state("link", "run-1")).toEqual({ ended: false });
    }),
  );
});

/** Who each bearer token signs in as on the shared machine. */
const SESSIONS: Record<string, { sessionId: string; peerLink: boolean; access: string }> = {
  "full-link": { sessionId: "s1", peerLink: true, access: "full-access" },
  "limited-link": { sessionId: "s2", peerLink: true, access: "approval-required" },
  "reading-link": { sessionId: "s3", peerLink: true, access: "read-only" },
  "outside-agent": { sessionId: "s4", peerLink: false, access: "full-access" },
};

/** The shared machine's routes, served in memory, and a holder's runner that calls them. */
const linked = Effect.fnUntraced(function* (
  options: { token?: string; linksOn?: boolean; reachable?: () => boolean } = {},
) {
  const auth = Layer.mock(EnvironmentAuth)({
    authenticateMcpClient: ((request: { headers: Record<string, string> }) => {
      const session = SESSIONS[request.headers.authorization?.slice("Bearer ".length) ?? ""];
      return session ? Effect.succeed(session) : Effect.fail("unauthorized");
    }) as never,
  });
  const settings = Layer.mock(ServerSettingsService)({
    getSettings: Effect.succeed({ linkedEnvironmentsEnabled: options.linksOn ?? true } as never),
  });
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        // The routes look these up for each request.
        seatRoutes.pipe(HttpRouter.provideRequest(Layer.mergeAll(auth, settings))),
        { disableLogger: true },
      ),
    ),
    ({ dispose }) => Effect.promise(() => dispose()),
  );
  const links = {
    enabled: Effect.succeed(true),
    names: Effect.succeed([{ environmentId: "seat", label: "Shared machine" }]),
    resolve: () =>
      (options.reachable?.() ?? true)
        ? Effect.succeed({ url: "http://seat.test", token: options.token ?? "full-link" })
        : Effect.fail("unreachable"),
    recordExpiry: () => Effect.void,
  } as unknown as PeerLinks["Service"];
  const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
  const runner = makeSeatRunner({
    links,
    http,
    relayOrigin: "https://relay.test",
    operator: () => "ada",
  });
  const served = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.provideService(FetchHttpClient.Fetch, ((url: URL, init?: RequestInit) =>
        handler(new Request(url, init))) as typeof fetch),
    );
  return {
    start: (task: DutyTask) => served(runner.start(task)),
    read: (id: string) => served(runner.read(id)),
    stop: (id: string) => served(runner.stop(id)),
  };
});

const task: DutyTask = {
  phase: "watch",
  personaId: "release-guide",
  session: "duty-1",
  model,
  prompt: "Look at the release notes.",
};

describe("a duty run sent over a link", () => {
  it.effect.each(["full-link", "limited-link"])(
    "starts on the shared machine, is read there and stopped, over a %s",
    (token) =>
      Effect.gen(function* () {
        const { machine, opened, stopped, now } = fakeMachine();
        yield* installSeatRuns(makeSeatRuns(machine));
        const holder = yield* linked({ token });
        const id = yield* holder.start(task);
        expect(id).toBe("seat run-1");
        expect(opened).toEqual([{ ...input("duty-1:watch:") }]);
        expect(yield* holder.read(id!)).toEqual({ ended: false });
        now.state = { ended: true, turn: "turn-1", reply: "The dates differ." };
        expect(yield* holder.read(id!)).toEqual(now.state);
        yield* holder.stop(id!);
        expect(stopped).toEqual(["run-1"]);
      }),
  );

  it.effect.each([
    { why: "the link may only read", token: "reading-link" },
    { why: "the caller is not a link", token: "outside-agent" },
    { why: "the caller is not signed in", token: "nobody" },
    { why: "linked environments are off there", linksOn: false },
  ])("is refused when $why", ({ token, linksOn }) =>
    Effect.gen(function* () {
      const { machine, opened } = fakeMachine();
      yield* installSeatRuns(makeSeatRuns(machine));
      const holder = yield* linked({
        ...(token && { token }),
        ...(linksOn !== undefined && { linksOn }),
      });
      expect(yield* holder.start(task)).toBeNull();
      expect(opened).toEqual([]);
    }),
  );

  it.effect("is not read or stopped over another link", () =>
    Effect.gen(function* () {
      const { machine, stopped, now } = fakeMachine();
      yield* installSeatRuns(makeSeatRuns(machine));
      const holder = yield* linked({ token: "full-link" });
      const other = yield* linked({ token: "limited-link" });
      const id = yield* holder.start(task);
      now.state = { ended: true, turn: "turn-1", reply: "The dates differ." };
      // To the other link there is no such run, so no report either.
      expect(yield* other.read(id!)).toEqual({ ended: true });
      yield* other.stop(id!);
      expect(stopped).toEqual([]);
    }),
  );

  it.effect("is not taken by a machine that does not take duty runs", () =>
    Effect.gen(function* () {
      const holder = yield* linked();
      expect(yield* holder.start(task)).toBeNull();
    }),
  );

  it.effect("is given up after the shared machine stays silent", () =>
    Effect.gen(function* () {
      const { machine } = fakeMachine();
      yield* installSeatRuns(makeSeatRuns(machine));
      let reachable = true;
      const holder = yield* linked({ reachable: () => reachable });
      const id = yield* holder.start(task);
      reachable = false;
      expect(yield* Effect.result(holder.read(id!))).toMatchObject({ _tag: "Failure" });
      yield* TestClock.adjust("10 minutes");
      expect(yield* holder.read(id!)).toEqual({ ended: true });
    }),
  );
});
