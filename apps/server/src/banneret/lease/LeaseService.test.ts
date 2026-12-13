// oxlint-disable effecttsgo/global-date-in-effect -- the fake tracker writes ISO comment times.
import { describe, expect, it } from "@effect/vitest";
import type { TaskLeaseError } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { Features } from "../Features.ts";
import { requireTakeover } from "./LeaseService.ts";

import {
  addComment,
  addCommentAt,
  enrolledAs,
  takeoverRelay,
  EPOCH,
  leases,
  ME,
  newTracker,
  OTHER,
  ref,
  SHIPPED_WORKFLOW,
} from "./leaseTracker.testkit.ts";

const failureOf = <A>(effect: Effect.Effect<A, TaskLeaseError>) =>
  Effect.flip(effect).pipe(Effect.map((error) => ({ reason: error.reason, detail: error.detail })));

describe("LeaseService take", () => {
  it.effect("claims, assigns and labels a free task, reading every comment page", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      for (let index = 0; index < 7; index++) addComment(tracker, OTHER, `Note ${index}`, 600);
      const service = yield* leases(tracker);
      const result = yield* service.take({ ...ref });
      expect(result.outcome).toBe("taken");
      expect(result.status.lease).toMatchObject({ holder: ME, state: "active" });
      expect(result.status.actions).toEqual({
        take: false,
        release: true,
        finish: false,
        withdraw: false,
      });
      expect(tracker.writes).toEqual([
        `comment claim: ${ME}/hub`,
        `update assignees=${ME} labels=claimed`,
      ]);
    }),
  );

  it.effect("requires verified sandbox admission even with a sandbox agent label", () =>
    Effect.gen(function* () {
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, {
        ...SHIPPED_WORKFLOW,
        pool: { sandboxes: { required: "on" } },
      });
      const failure = yield* failureOf(service.take({ ...ref, agent: "sandbox-fake" }, true));
      expect(failure).toMatchObject({
        reason: "refused",
        detail: expect.stringContaining("pool.sandboxes.required"),
      });
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("refuses to finish an ordinary claim when a sandbox is required", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      addComment(tracker, ME, `claim: ${ME}/hub`, 30);
      const service = yield* leases(tracker, undefined, undefined, {
        ...SHIPPED_WORKFLOW,
        pool: { sandboxes: { required: "on" } },
      });
      const failure = yield* failureOf(service.finish(ref));
      expect(failure.detail).toContain("pool.sandboxes.required");
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("refuses a take when the company policy is unknown", () =>
    Effect.gen(function* () {
      const tracker = newTracker();
      const service = yield* leases(tracker, Layer.empty, undefined, null);
      const failure = yield* failureOf(service.take(ref));
      expect(failure.detail).toContain("Couldn't confirm the company's sandbox rule");
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("counts a claim one second ahead of the Hub clock without a takeover policy", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [OTHER], labels: ["claimed"] });
      addCommentAt(tracker, OTHER, `claim: ${OTHER}/hub`, EPOCH + 1000);
      const service = yield* leases(tracker);
      expect((yield* service.check(ref)).lease).toMatchObject({
        holder: OTHER,
        state: "active",
        claimants: [OTHER],
      });
    }),
  );

  it.effect("ignores an edited claim: the task reads as free", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      addCommentAt(tracker, OTHER, `claim: ${OTHER}/hub`, EPOCH - 30_000, 5_000);
      const service = yield* leases(tracker);
      const read = yield* service.check(ref);
      expect(read.lease).toBeNull();
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("fails the read when a claim is gone by the time its edit time is read", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 30);
      tracker.gone.add(String(tracker.nextId - 1));
      const service = yield* leases(tracker);
      const failure = yield* failureOf(service.check(ref));
      expect(failure.reason).toBe("failed");
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("writes nothing when someone else holds it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [OTHER], labels: ["claimed"] });
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 30);
      const service = yield* leases(tracker);
      expect(yield* failureOf(service.take({ ...ref }))).toEqual({
        reason: "refused",
        detail: `${OTHER} holds this task.`,
      });
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("writes nothing without triage access, on the wrong account or without labels", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const noTriage = newTracker({
        permissions: { comment: true, labels: false, assignees: true },
      });
      const status = yield* (yield* leases(noTriage)).check(ref);
      expect(status.availability).toBe("no-permission");
      expect(status.detail).toBe(
        `Signed in as ${ME}. You need triage access on example-org/example-app to take tasks there. Ask someone who can grant it.`,
      );
      expect(status.actions.take).toBe(false);
      expect((yield* failureOf((yield* leases(noTriage)).take({ ...ref }))).reason).toBe(
        "unavailable",
      );

      const signedOut = yield* (yield* leases(newTracker({ viewer: null }))).check(ref);
      expect(signedOut.detail).toContain(`Sign in as ${ME}`);

      const wrongAccount = newTracker();
      const wrong = yield* leases(wrongAccount, enrolledAs(OTHER));
      expect(
        yield* failureOf(wrong.take({ ...ref, relayOrigin: "https://relay.example" })),
      ).toEqual({
        reason: "unavailable",
        detail: `The tracker is signed in as ${ME}, but the relay knows you as ${OTHER}.`,
      });

      const noLabels = newTracker({
        capabilities: { comment: true, labels: false, assignees: true },
      });
      expect((yield* (yield* leases(noLabels)).check(ref)).availability).toBe("unsupported");

      expect([...noTriage.writes, ...wrongAccount.writes, ...noLabels.writes]).toEqual([]);
    }),
  );

  it.effect(
    "refuses a call for a company this machine has not joined, before reading anything",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = newTracker();
        // The default enrolment answers as a machine that never joined any relay.
        const service = yield* leases(tracker, Layer.empty);
        const forCompany = { ...ref, relayOrigin: "https://relay.example" };
        expect(yield* failureOf(service.take(forCompany))).toEqual({
          reason: "unavailable",
          detail: "This machine has not joined the company at https://relay.example.",
        });
        expect((yield* failureOf(service.check(forCompany))).reason).toBe("unavailable");
        expect(tracker.writes).toEqual([]);
      }),
  );

  it.effect("loses a race to an earlier claim and withdraws without touching claimed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      tracker.beforeComment = () => {
        addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 1);
        tracker.assignees = [OTHER];
        tracker.labels = ["claimed"];
      };
      const service = yield* leases(tracker);
      const result = yield* service.take({ ...ref });
      expect(result.outcome).toBe("lost");
      expect(result.detail).toBe(`${OTHER} took it first.`);
      expect(result.status.lease).toMatchObject({ holder: OTHER, state: "active" });
      expect(tracker.assignees).toEqual([OTHER]);
      expect(tracker.labels).toEqual(["claimed"]);
      expect(tracker.writes.at(-2)).toBe(`comment release: lost_claim · @${OTHER}`);
    }),
  );

  it.effect("does not deliver or withdraw when another machine with the same login wins", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      tracker.beforeComment = () => {
        addComment(tracker, ME, `claim: ${ME}/machine-a`, 1);
        tracker.assignees = [ME];
        tracker.labels = ["claimed"];
      };
      const service = yield* leases(tracker);
      const result = yield* service.take({ ...ref, agent: "machine-b", handoffTaskId: "task-a" });
      expect(result).toMatchObject({ outcome: "lost", detail: "Already taken on machine-a." });
      expect(result).not.toHaveProperty("handoff");
      expect(tracker.assignees).toEqual([ME]);
      expect(tracker.writes.filter((write) => write.includes("lost_claim"))).toEqual([]);
    }),
  );

  it.effect("breaks a same-second race by the numeric comment id, not the node id", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const at = new Date(EPOCH - 1000).toISOString();
      // The other claim has the lower REST id; its node id sorts later as a string.
      tracker.comments.push({
        id: "IC_zzz",
        author: { login: OTHER, name: null, avatarUrl: null },
        body: `claim: ${OTHER}/hub`,
        createdAt: at,
        url: "https://github.com/example-org/example-app/issues/7#issuecomment-998",
      });
      tracker.comments.push({
        id: "IC_aaa",
        author: { login: ME, name: null, avatarUrl: null },
        body: `claim: ${ME}/hub`,
        createdAt: at,
        url: "https://github.com/example-org/example-app/issues/7#issuecomment-1002",
      });
      tracker.assignees = [ME, OTHER];
      tracker.labels = ["claimed"];
      const status = yield* (yield* leases(tracker)).check(ref);
      expect(status.lease).toMatchObject({
        holder: OTHER,
        state: "conflict",
        claimants: [OTHER, ME],
      });
      expect(status.actions).toEqual({
        take: false,
        release: false,
        finish: false,
        withdraw: true,
      });
    }),
  );

  it.effect(
    "reports incomplete when the lost claim cannot be withdrawn, and the loser withdraws later",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = newTracker({ refuseComments: /lost_claim/ });
        tracker.beforeComment = () => {
          addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 1);
          tracker.assignees = [OTHER];
          tracker.labels = ["claimed"];
        };
        const service = yield* leases(tracker);
        const result = yield* service.take({ ...ref });
        expect(result.outcome).toBe("incomplete");
        expect(result.status.lease).toMatchObject({ holder: OTHER, state: "conflict" });
        expect(result.status.actions.withdraw).toBe(true);
        tracker.refuseComments = null;
        const withdrawn = yield* service.withdraw(ref);
        expect(withdrawn.outcome).toBe("withdrawn");
        expect(withdrawn.status.lease).toMatchObject({ holder: OTHER, state: "active" });
        expect(tracker.assignees).toEqual([OTHER]);
        expect(tracker.labels).toEqual(["claimed"]);
      }),
  );

  it.effect("defers automatic race cleanup until the winning assignment is visible", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      tracker.beforeComment = () => addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 1);
      const service = yield* leases(tracker);
      const result = yield* service.take({ ...ref });
      expect(result.outcome).toBe("incomplete");
      expect(result.detail).toContain(OTHER);
      expect(result.detail).toContain("Unassign me");
      expect(result.status.actions.withdraw).toBe(true);
      expect(tracker.assignees).toEqual([ME]);
      expect(tracker.labels).toContain("claimed");
      expect(tracker.writes.at(-1)).toBe(`comment release: lost_claim · @${OTHER}`);
    }),
  );

  it.effect("never clears the assignment while the winner is still restoring theirs", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [ME, "observer"], labels: ["claimed", "urgent"] });
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 3);
      addComment(tracker, ME, `claim: ${ME}/hub`, 2);
      const service = yield* leases(tracker);
      const first = yield* service.withdraw(ref);
      expect(first.outcome).toBe("incomplete");
      expect(first.status.actions.withdraw).toBe(true);
      expect(tracker.assignees).toEqual([ME, "observer"]);
      expect((yield* failureOf(service.withdraw(ref))).reason).toBe("failed");
      expect(tracker.assignees).toEqual([ME, "observer"]);
      tracker.assignees.push(OTHER);
      expect((yield* service.withdraw(ref)).outcome).toBe("withdrawn");
      expect(tracker.assignees).toEqual(["observer", OTHER]);
      expect(tracker.labels).toEqual(["claimed", "urgent"]);
      expect(tracker.writes.filter((write) => write.startsWith("comment"))).toHaveLength(1);
    }),
  );

  it.effect("retries only the losing assignment when withdrawal was already recorded", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({
        assignees: [OTHER, ME, "observer"],
        labels: ["claimed", "urgent"],
      });
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 120);
      addComment(tracker, ME, `claim: ${ME}/hub`, 60);
      const service = yield* leases(tracker);
      tracker.failUpdates = 1;
      const first = yield* service.withdraw(ref);
      expect(first.outcome).toBe("incomplete");
      expect(first.status.lease?.claimants).toEqual([OTHER]);
      expect(first.status.actions.withdraw).toBe(true);
      expect((yield* service.check(ref)).actions.withdraw).toBe(true);
      const retry = yield* service.withdraw(ref);
      expect(retry.outcome).toBe("withdrawn");
      expect(retry.status.actions.withdraw).toBe(false);
      expect(tracker.writes.filter((write) => write.startsWith("comment"))).toHaveLength(1);
      expect(tracker.assignees).toEqual([OTHER, "observer"]);
      expect(tracker.labels).toEqual(["claimed", "urgent"]);
    }),
  );

  it.effect("a past race does not offer to remove a new assignment under a different claim", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [OTHER, ME], labels: ["claimed"] });
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 300);
      addComment(tracker, ME, `claim: ${ME}/hub`, 240);
      addComment(tracker, ME, `release: lost_claim · @${OTHER}`, 180);
      addComment(tracker, OTHER, "release: done", 120);
      addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 60);
      const service = yield* leases(tracker);
      expect((yield* service.check(ref)).actions.withdraw).toBe(false);
      expect((yield* failureOf(service.withdraw(ref))).reason).toBe("refused");
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("withdraws the take when assigning fails three times", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ failUpdates: 3 });
      const result = yield* (yield* leases(tracker)).take({ ...ref });
      expect(result.outcome).toBe("withdrawn");
      expect(result.status.lease).toBeNull();
      expect(result.status.lastRelease).toBeNull();
      expect(tracker.writes).toEqual([`comment claim: ${ME}/hub`, "comment release: take_failed"]);
    }),
  );

  it.effect("leaves an incomplete take when the withdrawal fails too, then finishes it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ failUpdates: 3, refuseComments: /take_failed/ });
      const service = yield* leases(tracker);
      const result = yield* service.take({ ...ref });
      expect(result.outcome).toBe("incomplete");
      expect(tracker.writes).toEqual([`comment claim: ${ME}/hub`]);
      // Inside the settle window the claim still reads as active; past it, as incomplete.
      expect(result.status.lease?.state).toBe("active");
      yield* TestClock.adjust("2 minutes");
      const stuck = yield* service.check(ref);
      expect(stuck.lease).toMatchObject({ holder: ME, state: "incomplete" });
      expect(stuck.actions).toEqual({ take: false, release: false, finish: true, withdraw: true });
      const finished = yield* service.finish(ref);
      expect(finished.outcome).toBe("taken");
      expect(finished.status.lease).toMatchObject({ holder: ME, state: "active" });
      expect(tracker.assignees).toEqual([ME]);
      expect(tracker.labels).toEqual(["claimed"]);
    }),
  );

  it.effect("withdraws an incomplete take", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [ME] });
      addComment(tracker, ME, `claim: ${ME}/hub`, 120);
      const service = yield* leases(tracker);
      expect((yield* service.check(ref)).lease?.state).toBe("incomplete");
      const result = yield* service.withdraw(ref);
      expect(result.outcome).toBe("withdrawn");
      expect(result.status.lease).toBeNull();
      expect(tracker.assignees).toEqual([]);
      expect(tracker.writes[0]).toBe("comment release: take_failed");
    }),
  );

  it.effect("a failed claim comment leaves the task untouched", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ failComments: 1 });
      expect((yield* failureOf((yield* leases(tracker)).take({ ...ref }))).reason).toBe("failed");
      expect(tracker.writes).toEqual([]);
      expect(tracker.assignees).toEqual([]);
    }),
  );

  it.effect("says plainly when the tracker's rate limit stops a take", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ rateLimited: true });
      expect(yield* failureOf((yield* leases(tracker)).take({ ...ref }))).toEqual({
        reason: "failed",
        detail: "The tracker's rate limit is used up. Try again in a few minutes.",
      });
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("withdraw clears a leftover assignee with no claim, and refuses an active holder", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const leftover = newTracker({ assignees: [ME], labels: ["claimed"] });
      addComment(leftover, ME, `claim: ${ME}/hub`, 300);
      addComment(leftover, ME, "release: take_failed", 200);
      const service = yield* leases(leftover);
      expect((yield* service.check(ref)).lease).toMatchObject({
        holder: ME,
        state: "incomplete",
        since: null,
      });
      const cleared = yield* service.withdraw(ref);
      expect(cleared.outcome).toBe("withdrawn");
      expect(cleared.status.lease).toBeNull();
      expect(leftover.writes).toEqual(["update assignees= labels="]);

      const active = newTracker({ assignees: [ME], labels: ["claimed"] });
      addComment(active, ME, `claim: ${ME}/hub`, 300);
      expect(yield* failureOf((yield* leases(active)).withdraw(ref))).toEqual({
        reason: "refused",
        detail: "You hold this task. Release it instead.",
      });
      expect(active.writes).toEqual([]);
    }),
  );

  it.effect("removes paused only from open pull requests when it wins", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({
        prs: [
          { number: 12, isDraft: true, state: "open", labels: ["paused"] },
          { number: 9, isDraft: false, state: "closed", labels: ["paused"] },
        ],
      });
      const result = yield* (yield* leases(tracker)).take({ ...ref });
      expect(result.outcome).toBe("taken");
      expect(tracker.prs.map((pr) => pr.labels)).toEqual([[], ["paused"]]);
    }),
  );

  it.effect("refuses a second operation on the same task while one runs", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const assigned = yield* Deferred.make<void>();
      tracker.afterUpdate = Deferred.succeed(assigned, undefined).pipe(Effect.asVoid);
      const service = yield* leases(tracker, enrolledAs(ME), "10 seconds");
      const first = yield* Effect.forkChild(service.take({ ...ref }));
      // Assigned, the take waits for its read-back on the TestClock; until then it holds the task.
      yield* Deferred.await(assigned);
      expect((yield* failureOf(service.take({ ...ref }))).reason).toBe("busy");
      expect((yield* service.check(ref)).busy).toBe(true);
      yield* TestClock.adjust("10 seconds");
      expect((yield* Fiber.join(first)).outcome).toBe("taken");
      expect((yield* service.check(ref)).busy).toBe(false);
    }),
  );
});

describe("LeaseService takeover", () => {
  it.effect.each(["tasksAndLeases", "leaseTakeover"] as const)(
    "rejects a takeover before contacting the tracker when %s is off",
    (off) =>
      Effect.gen(function* () {
        const defaults = Features.defaultValue();
        const result = yield* Effect.flip(requireTakeover(ref.relayOrigin)).pipe(
          Effect.provideService(Features, {
            ...defaults,
            enabled: (feature, origin) =>
              feature === off ? Effect.succeed(false) : defaults.enabled(feature, origin),
          }),
        );
        expect(result).toHaveProperty("reason", "feature_unavailable");
      }),
  );

  const workflow = {
    ...SHIPPED_WORKFLOW,
    leaseTakeoverHistory: true as const,
    leaseTakeover: {
      person: { staleDays: 3, expiryDays: 7, weekdays: [1, 2, 3, 4, 5], timeZone: "UTC" },
      objectionSeconds: 86400,
    },
  };
  const quietTracker = () => {
    const tracker = newTracker({ assignees: [OTHER], labels: ["claimed"] });
    addCommentAt(tracker, OTHER, `claim: ${OTHER}/person`, EPOCH - 10 * 86_400_000);
    return tracker;
  };

  it.effect(
    "posts a notice, leaves tracker assignment alone and transfers once on both readers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = quietTracker();
        const { signedTakeover } = takeoverRelay(tracker, workflow.leaseTakeover);
        const taker = yield* leases(
          tracker,
          enrolledAs(ME, ["leases.takeover"], undefined, signedTakeover),
          undefined,
          workflow,
        );
        const second = yield* leases(
          tracker,
          enrolledAs(OTHER, [], undefined, signedTakeover),
          undefined,
          workflow,
        );
        expect((yield* taker.check(ref)).actions.takeover).toBe(true);
        const answer = yield* taker.take({ ...ref, takeover: true });
        expect(answer).toMatchObject({
          outcome: "takeover_pending",
          status: { lease: { holder: OTHER }, takeover: { by: ME } },
        });
        expect(tracker.writes).toEqual([`comment takeover: ${ME}/person`]);
        expect((yield* second.check(ref)).takeover).toEqual(answer.status.takeover);
        yield* TestClock.adjust("24 hours");
        for (const reader of [taker, second, taker]) {
          const status = yield* reader.check(ref);
          expect(status.lease).toMatchObject({ holder: ME, state: "active", claimants: [ME] });
          expect(status.takeover).toBeUndefined();
        }
        expect(tracker.writes).toHaveLength(1);
      }),
  );

  it.effect("leaves tracker fields alone when a release arrives after transfer", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = quietTracker();
      tracker.viewer = OTHER;
      const relay = takeoverRelay(tracker, workflow.leaseTakeover);
      const holder = yield* leases(
        tracker,
        enrolledAs(OTHER, [], undefined, relay.signedTakeover),
        undefined,
        workflow,
      );
      tracker.beforeComment = () => {
        addCommentAt(tracker, ME, `takeover: ${ME}/person`, EPOCH - 86_400_000);
        relay.attest(tracker.comments.at(-1)!);
      };
      const answer = yield* holder.release({ ...ref, reason: "done", freeToContinue: false });
      expect(answer).toMatchObject({ outcome: "lost", status: { lease: { holder: ME } } });
      expect(tracker.writes).toEqual(["comment release: done"]);
    }),
  );

  it.effect(
    "defers holder-dependent writes until takeover history is available after restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = quietTracker();
        tracker.viewer = OTHER;
        const relay = takeoverRelay(tracker, workflow.leaseTakeover);
        addCommentAt(tracker, ME, `takeover: ${ME}/person`, EPOCH - 86_400_000);
        relay.attest(tracker.comments.at(-1)!);
        const enrolled = enrolledAs(OTHER, [], undefined, relay.signedTakeover);
        const restarting = yield* leases(tracker, enrolled, undefined, null);
        const release = { ...ref, reason: "done", freeToContinue: false };
        expect((yield* failureOf(restarting.release(release))).reason).toBe("unavailable");
        expect((yield* failureOf(restarting.take(ref))).reason).toBe("unavailable");
        expect(tracker.writes).toEqual([]);

        const loaded = yield* leases(tracker, enrolled, undefined, {
          ...SHIPPED_WORKFLOW,
          leaseTakeoverHistory: true,
        });
        expect((yield* loaded.check(ref)).lease?.holder).toBe(ME);
        expect((yield* failureOf(loaded.release(release))).reason).toBe("refused");
        expect(tracker.writes).toEqual([]);
      }),
  );

  it.effect.each([true, false])(
    "reconciles an accepted notice missing from the first tracker read (appears: %s)",
    (appears) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = quietTracker();
        tracker.viewer = OTHER;
        const relay = takeoverRelay(tracker, workflow.leaseTakeover);
        addCommentAt(tracker, ME, `takeover: ${ME}/person`, EPOCH - 86_400_000);
        const notice = tracker.comments.pop()!;
        relay.attest(notice);
        const signedTakeover: typeof relay.signedTakeover = (...args) =>
          Effect.sync(() => {
            if (appears && !tracker.comments.includes(notice)) tracker.comments.push(notice);
          }).pipe(Effect.andThen(relay.signedTakeover(...args)));
        const service = yield* leases(
          tracker,
          enrolledAs(OTHER, [], undefined, signedTakeover),
          undefined,
          workflow,
        );
        const release = { ...ref, reason: "done", freeToContinue: false };
        expect((yield* failureOf(service.release(release))).reason).toBe(
          appears ? "refused" : "unavailable",
        );
        expect(tracker.writes).toEqual([]);
        if (appears) expect((yield* service.check(ref)).lease?.holder).toBe(ME);
      }),
  );

  it.effect("refuses a notice with the capability off or an advertised grant missing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = quietTracker();
      const dormant = yield* leases(tracker);
      const relay = takeoverRelay(tracker, workflow.leaseTakeover);
      const ungranted = yield* leases(
        tracker,
        enrolledAs(ME, ["relay.admin"], ["leases.takeover"], relay.signedTakeover),
        undefined,
        workflow,
      );
      for (const reader of [dormant, ungranted]) {
        expect((yield* reader.check(ref)).actions.takeover).toBeUndefined();
        expect((yield* failureOf(reader.take({ ...ref, takeover: true }))).reason).toBe("refused");
      }
      expect(tracker.writes).toEqual([]);
    }),
  );
});

describe("LeaseService release", () => {
  it.effect.each([
    { grant: "leases.releaseOthers", namedPermissions: ["leases.releaseOthers"], counts: true },
    { grant: "relay.admin", namedPermissions: ["leases.releaseOthers"], counts: false },
    { grant: "relay.admin", namedPermissions: undefined, counts: true },
    { grant: "leases.releaseOthers", namedPermissions: undefined, counts: false },
    { grant: "leases.releaseOthers", namedPermissions: [], counts: false },
  ])(
    "folds a release with $grant and named keys $namedPermissions",
    ({ grant, namedPermissions, counts }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(EPOCH);
        const tracker = newTracker(counts ? {} : { assignees: [OTHER], labels: ["claimed"] });
        addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 300);
        addComment(tracker, ME, `release: done · @${OTHER}`, 120);
        const service = yield* leases(tracker, enrolledAs(ME, [grant], namedPermissions));
        const result = yield* service.check(ref);
        if (counts) expect(result.lease).toBeNull();
        else expect(result.lease).toMatchObject({ holder: OTHER, state: "active" });
      }),
  );

  const held = () => {
    const tracker = newTracker({
      assignees: [ME],
      labels: ["claimed", "bug"],
      prs: [{ number: 12, isDraft: true, state: "open", labels: [] }],
    });
    addComment(tracker, ME, `claim: ${ME}/hub`, 300);
    return tracker;
  };

  it.effect("writes the reason line first, then unassigns and unlabels", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = held();
      const result = yield* (yield* leases(tracker)).release({
        ...ref,
        reason: "out_of_usage",
        freeToContinue: true,
        note: "**Goal:** Ship it.\n**Done:** API.\n**Next:** Button.",
        followUps: ["#51"],
      });
      expect(result.outcome).toBe("released");
      expect(tracker.comments.at(-1)?.body).toBe(
        "release: out_of_usage · free to continue\n**Goal:** Ship it.\n**Done:** API.\n**Next:** Button.\nFollow-ups: #51",
      );
      expect(tracker.assignees).toEqual([]);
      expect(tracker.labels).toEqual(["bug"]);
      expect(tracker.prs[0]?.labels).toEqual(["paused"]);
      expect(result.status.lease).toBeNull();
      expect(result.status.lastRelease).toMatchObject({
        by: ME,
        reason: "out_of_usage",
        freeToContinue: true,
      });
      expect(result.status.actions.take).toBe(true);
    }),
  );

  it.effect("finishes a release whose draft pull request label failed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = held();
      tracker.failPrLabels = 1;
      const service = yield* leases(tracker);
      const first = yield* service.release({ ...ref, reason: "blocked", freeToContinue: true });
      expect(first.outcome).toBe("incomplete");
      expect(first.status.actions.finish).toBe(true);
      expect(tracker.prs[0]?.labels).toEqual([]);
      const finished = yield* service.finish(ref);
      expect(finished.outcome).toBe("released");
      expect(tracker.prs[0]?.labels).toEqual(["paused"]);
      expect(tracker.writes.filter((write) => write.startsWith("comment"))).toHaveLength(1);
    }),
  );

  it.effect("answers take and release with a status that does not count their own lock", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const service = yield* leases(newTracker());
      const taken = yield* service.take({ ...ref });
      expect(taken.outcome).toBe("taken");
      expect(taken.status.busy).toBe(false);
      expect(taken.status.actions.release).toBe(true);
      const released = yield* service.release({ ...ref, reason: "done", freeToContinue: false });
      expect(released.outcome).toBe("released");
      expect(released.status.busy).toBe(false);
    }),
  );

  it.effect("accepts a reason the company's workflow document lists, and only those", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const vendor = {
        releaseReasons: [
          { id: "waiting_on_vendor", label: "Waiting on vendor", freeToContinueDefault: true },
        ],
        pauseLabel: "paused",
      };
      const shipped = held();
      expect(
        yield* failureOf(
          (yield* leases(shipped)).release({
            ...ref,
            reason: "waiting_on_vendor",
            freeToContinue: true,
          }),
        ),
      ).toEqual({
        reason: "invalid",
        detail:
          '"waiting_on_vendor" is not a release reason here. Use one of: done, blocked, handing_over, out_of_usage, wrong_approach, duplicate, deprioritised, other.',
      });
      expect(shipped.writes).toEqual([]);

      const company = held();
      const service = yield* leases(company, enrolledAs(ME), 0, vendor);
      expect(
        (yield* failureOf(service.release({ ...ref, reason: "done", freeToContinue: false })))
          .detail,
      ).toBe('"done" is not a release reason here. Use one of: waiting_on_vendor, other.');
      const released = yield* service.release({
        ...ref,
        reason: "waiting_on_vendor",
        freeToContinue: true,
      });
      expect(released.outcome).toBe("released");
      expect(company.comments.at(-1)?.body).toBe("release: waiting_on_vendor · free to continue");
    }),
  );

  it.effect("puts the document's pause label on the draft, and none without one", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const onHold = held();
      const service = yield* leases(onHold, enrolledAs(ME), 0, {
        ...SHIPPED_WORKFLOW,
        pauseLabel: "on-hold",
      });
      expect(
        (yield* service.release({ ...ref, reason: "done", freeToContinue: false })).outcome,
      ).toBe("released");
      expect(onHold.prs[0]?.labels).toEqual(["on-hold"]);
      expect((yield* service.take({ ...ref })).outcome).toBe("taken");
      expect(onHold.prs[0]?.labels).toEqual([]);

      const unread = held();
      const plain = yield* leases(unread, enrolledAs(ME), 0, null);
      const released = yield* plain.release({ ...ref, reason: "done", freeToContinue: false });
      expect(released.outcome).toBe("released");
      expect(unread.prs[0]?.labels).toEqual([]);
      expect(unread.writes.some((write) => write.includes("paused"))).toBe(false);
    }),
  );

  it.effect("refuses an invalid release and a release by someone who does not hold it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = held();
      const service = yield* leases(tracker);
      expect(
        (yield* failureOf(service.release({ ...ref, reason: "other", freeToContinue: false })))
          .reason,
      ).toBe("invalid");
      const notMine = newTracker({ assignees: [OTHER], labels: ["claimed"] });
      addComment(notMine, OTHER, `claim: ${OTHER}/hub`, 300);
      expect(
        yield* failureOf(
          (yield* leases(notMine)).release({ ...ref, reason: "done", freeToContinue: false }),
        ),
      ).toEqual({ reason: "refused", detail: "You do not hold this task." });
      expect([...tracker.writes, ...notMine.writes]).toEqual([]);
    }),
  );

  it.effect("reports incomplete when unassigning fails, and a retry posts no second comment", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = held();
      tracker.failUpdates = 1;
      const service = yield* leases(tracker);
      const first = yield* service.release({ ...ref, reason: "done", freeToContinue: false });
      expect(first.outcome).toBe("incomplete");
      expect(tracker.assignees).toEqual([ME]);
      const retry = yield* service.release({ ...ref, reason: "done", freeToContinue: false });
      expect(retry.outcome).toBe("released");
      expect(tracker.writes.filter((write) => write.startsWith("comment"))).toEqual([
        "comment release: done",
      ]);
      expect(tracker.assignees).toEqual([]);
    }),
  );

  it.effect("a failed release comment leaves the task untouched", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = held();
      tracker.failComments = 1;
      const failure = yield* failureOf(
        (yield* leases(tracker)).release({ ...ref, reason: "done", freeToContinue: false }),
      );
      expect(failure.reason).toBe("failed");
      expect(tracker.writes).toEqual([]);
      expect(tracker.assignees).toEqual([ME]);
    }),
  );
});

describe("LeaseService company lease settings", () => {
  const agentTakeover = {
    ...SHIPPED_WORKFLOW,
    leaseTakeoverHistory: true as const,
    leaseTakeover: {
      agent: { heartbeatSeconds: 300, staleSeconds: 1200, expirySeconds: 7200 },
      objectionSeconds: 86400,
    },
  };

  it.effect.each([
    { relay: "accepts agent takeovers", leaseTakeoverAgent: true as const },
    { relay: "does not", leaseTakeoverAgent: undefined },
  ])("offers takeover of a quiet agent claim when the relay $relay", ({ leaseTakeoverAgent }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ assignees: [OTHER], labels: ["claimed"] });
      addComment(tracker, OTHER, `claim: ${OTHER}/codex-1a2b`, 3600);
      const { signedTakeover } = takeoverRelay(tracker, agentTakeover.leaseTakeover);
      const service = yield* leases(
        tracker,
        enrolledAs(ME, ["leases.takeover"], undefined, signedTakeover),
        undefined,
        { ...agentTakeover, ...(leaseTakeoverAgent && { leaseTakeoverAgent }) },
      );
      expect((yield* service.check(ref)).actions.takeover).toBe(leaseTakeoverAgent);
    }),
  );

  it.effect("writes and removes the company's claim label", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, {
        ...SHIPPED_WORKFLOW,
        claimLabel: "in-progress",
      });
      expect((yield* service.take(ref)).outcome).toBe("taken");
      expect(tracker.labels).toEqual(["in-progress"]);
      yield* service.release({ ...ref, reason: "done", freeToContinue: false });
      expect(tracker.labels).toEqual([]);
    }),
  );

  it.effect("refuses a take of someone else's assigned task when assignees hold", () =>
    Effect.gen(function* () {
      const tracker = newTracker({ assignees: [OTHER] });
      const service = yield* leases(tracker, undefined, undefined, {
        ...SHIPPED_WORKFLOW,
        assigneeCountsAsHold: true,
      });
      expect(yield* failureOf(service.take(ref))).toEqual({
        reason: "refused",
        detail: `Assigned to ${OTHER}. Only an assignee can take this task here.`,
      });
      expect(tracker.writes).toEqual([]);
      tracker.assignees = [OTHER, ME];
      expect((yield* service.take(ref)).outcome).toBe("taken");
    }),
  );

  const limited = { ...SHIPPED_WORKFLOW, maxLeasesPerPerson: 2 };

  it.effect("refuses a take that would pass the company's task limit", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1", "2"]);
      expect(yield* failureOf(service.take(ref))).toEqual({
        reason: "refused",
        detail: "You hold 2 tasks and the limit here is 2. Release one first.",
      });
      expect(tracker.writes).toEqual([]);
    }),
  );

  it.effect("a withdrawn losing claim does not block the next task while unassignment waits", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      tracker.beforeComment = () => addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 1);
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      const first = yield* service.take(ref);
      expect(first.status.actions.withdraw).toBe(true);
      // The fixture serves one issue at a time. Keep the service and its lead reservations.
      Object.assign(tracker, newTracker());
      expect((yield* service.take({ ...ref, key: "8" })).outcome).toBe("taken");
    }),
  );

  it.effect("a failed withdrawal comment still counts toward the task limit", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ refuseComments: /lost_claim/ });
      tracker.beforeComment = () => addComment(tracker, OTHER, `claim: ${OTHER}/hub`, 1);
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      const first = yield* service.take(ref);
      expect(first.status.lease?.claimants).toContain(ME);
      Object.assign(tracker, newTracker());
      expect((yield* failureOf(service.take({ ...ref, key: "8" }))).reason).toBe("refused");
    }),
  );

  it.effect("a repeated take cannot free the slot of an unreported claim", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      expect((yield* service.take(ref)).outcome).toBe("taken");
      const writes = tracker.writes.slice();
      expect((yield* service.take(ref)).outcome).toBe("lost");
      expect(tracker.writes).toEqual(writes);
      Object.assign(tracker, newTracker());
      expect((yield* failureOf(service.take({ ...ref, key: "8" }))).reason).toBe("refused");
    }),
  );

  it.effect("a failed duplicate read cannot free the slot of a recent claim", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      expect((yield* service.take(ref)).outcome).toBe("taken");
      tracker.failDetails = 1;
      yield* failureOf(service.take(ref));
      Object.assign(tracker, newTracker());
      expect((yield* failureOf(service.take({ ...ref, key: "8" }))).reason).toBe("refused");
    }),
  );

  it.effect("an unsuccessful initial claim comment frees the slot for a different task", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker({ failComments: 1 });
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      yield* failureOf(service.take(ref));
      expect((yield* service.take({ ...ref, key: "8" })).outcome).toBe("taken");
    }),
  );

  it.effect("takes a task while under the limit", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(EPOCH);
      const tracker = newTracker();
      const service = yield* leases(tracker, undefined, undefined, limited, undefined, ["1"]);
      expect((yield* service.take(ref)).outcome).toBe("taken");
    }),
  );
});
