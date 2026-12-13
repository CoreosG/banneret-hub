// oxlint-disable effecttsgo/node-builtin-import -- isolated git repositories and an SSH transport fixture.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  type Handoff,
  type BanneretTaskRead,
  type BanneretEnrolmentView,
  type TakeChoice,
  TaskLeaseError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import {
  ME,
  OTHER,
  leases,
  newTracker,
  ref,
  enrolledAs,
  sandboxPolicyFixture,
} from "../lease/leaseTracker.testkit.ts";
import { acceptNeedsOrchestrator, handoffsForMachine } from "./Handoffs.ts";
import { pushedCheckout } from "./pushedCheckout.testkit.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { slotFor } from "../relay/Designations.ts";
import { projectKeyFromRemote } from "../relay/projectKey.ts";

it.effect(
  "rechecks the tracker on either Hub before release and take, including after restart",
  () =>
    Effect.gen(function* () {
      const tracker = newTracker();
      const give = yield* leases(tracker);
      const take = yield* leases(tracker, enrolledAs(OTHER));
      yield* give.take(ref);
      const projects = { listShells: () => Effect.succeed([]) };
      const messages: string[] = [];
      const choices: unknown[] = [];
      const giver = handoffsForMachine(give, projects, () => Effect.void);
      const receiver = () =>
        handoffsForMachine(take, projects, (input, h) =>
          Effect.sync(() => {
            choices.push(input.choice);
            messages.push(h.note ?? "");
          }),
        );
      const h: Handoff = {
        id: "h1",
        fromMachineId: "desk",
        taskId: "t1",
        from: { id: ME, login: ME },
        to: { id: OTHER, login: OTHER },
        receipts: [],
        note: { goal: "Limit invites", done: "Test", next: "Review" },
        state: "accepted",
        step: "waiting_release",
        machineId: "desk",
        createdAt: "today",
        expiresAt: "tomorrow",
      };
      function device(login: string) {
        const status: BanneretEnrolmentView = {
          state: "configured",
          workspaceId: "company",
          relayOrigin: ref.relayOrigin,
          machineId: "desk",
          me: {
            id: login,
            login,
            admission: "member",
            permissions: [],
            role: { id: "staff", name: "Staff" },
          },
        };
        return {
          origin: ref.relayOrigin,
          ...sandboxPolicyFixture(),
          pauseSupport: Effect.succeed(false),
          status: Effect.succeed(status),
          signedChat: () =>
            Effect.succeed({
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: { items: [h], nextCursor: null },
            }),
        };
      }
      const read = () =>
        Effect.succeed<BanneretTaskRead>({
          joined: true,
          fetchedAt: null,
          value: {
            task: {
              id: "t1",
              title: "Invites",
              openedAt: "today",
              closedAt: null,
              ref: { ...ref, url: "https://github.com/example-org/example-app/issues/7" },
            },
            kind: "issue",
            column: "free",
            status: "planned",
            statusWhy: "Open",
            prs: [],
            assignees: [],
            restsOn: [],
          },
        });
      const writes: unknown[] = [];
      const recipient = {
        ...device(OTHER),
        signedChat: (
          method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
          path: string,
          body?: unknown,
        ) =>
          Effect.sync(() => {
            if (method === "POST") writes.push(body);
            const policy = {
              agentWakeDefault: "owner",
              agentsReadMyDms: false,
              agentsPaused: false,
              agentAsks: {
                default: "approve",
                maxSeconds: 90,
                maxTokens: 1000,
                auto: [{ from: { person: h.from }, kinds: ["handoff"] }],
              },
            };
            return {
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body:
                path === "me/settings"
                  ? policy
                  : {
                      items: path.includes("state=offered") ? [{ ...h, state: "offered" }] : [],
                      nextCursor: null,
                    },
            };
          }),
      };
      yield* receiver().reconcile(recipient, read);
      expect(writes).toEqual([]);
      tracker.viewer = OTHER;
      yield* receiver().reconcile(recipient, read);
      expect(writes).toEqual([{ machineId: "desk", byRule: true }]);
      tracker.viewer = ME;
      const advance = { kind: "advanceHandoff", id: h.id } as const;
      yield* receiver().act(device(OTHER), read, advance, false);
      expect(tracker.comments).toHaveLength(1);
      yield* giver.act(device(ME), read, advance, false);
      yield* giver.act(device(ME), read, advance, false);
      expect(tracker.comments.map((c) => c.body)).toEqual([
        expect.stringContaining("claim:"),
        expect.stringContaining("to @" + OTHER),
      ]);
      const waiting = { ...h, step: "waiting_take" as const };
      const receiving = {
        ...device(OTHER),
        signedChat: () =>
          Effect.succeed({
            status: 200,
            etag: undefined,
            bytes: new Uint8Array(),
            body: { items: [waiting], nextCursor: null },
          }),
      };
      tracker.viewer = OTHER;
      yield* receiver().act(receiving, read, advance, false);
      yield* receiver().act(receiving, read, advance, false);
      expect(tracker.assignees).toEqual([OTHER]);
      expect(messages).toEqual(["Goal: Limit invites\nDone: Test\nNext: Review"]);
      // A rule accepts for nobody, so the task goes to the orchestrator as it always did.
      expect(choices).toEqual([{ kind: "send_to_orchestrator" }]);
      expect(tracker.comments).toHaveLength(3);
    }),
);

it.effect("opens the task thread before an offer only on a relay with task threads", () =>
  Effect.gen(function* () {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "handoff-offer-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
    );
    const { remoteUrl, head } = pushedCheckout(root);
    const tracker = newTracker();
    const give = yield* leases(tracker);
    yield* give.take(ref);
    // Only the checkout and its remote are read from a project here.
    const shell = { workspaceRoot: root, repositoryIdentity: { locator: { remoteUrl } } };
    const projects = { listShells: () => Effect.succeed([shell] as never) };
    const giver = handoffsForMachine(give, projects, () => Effect.void);
    const calls: string[] = [];
    let noThread = false;
    const relay = {
      ...sandboxPolicyFixture(),
      pauseSupport: Effect.succeed(false),
      origin: ref.relayOrigin,
      status: Effect.succeed<BanneretEnrolmentView>({ state: "none" } as BanneretEnrolmentView),
      signedChat: (method: string, path: string) =>
        Effect.suspend(() => {
          calls.push(method + " " + path);
          return noThread && method === "PUT"
            ? Effect.fail(
                new RelayCallError({
                  status: 404,
                  code: "not_found",
                  message: "This task has no chat thread.",
                  retryable: false,
                }),
              )
            : Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body: {} });
        }),
    };
    const read = () =>
      Effect.succeed<BanneretTaskRead>({
        joined: true,
        fetchedAt: null,
        value: {
          task: {
            id: "t1",
            title: "Invites",
            openedAt: "today",
            closedAt: null,
            ref: { ...ref, url: "https://github.com/example-org/example-app/issues/7" },
          },
          kind: "issue",
          column: "taken",
          status: "planned",
          statusWhy: "Open",
          prs: [],
          assignees: [],
          restsOn: [],
        },
      });
    const offer = {
      kind: "offerHandoff",
      offer: {
        taskId: "t1",
        to: { id: OTHER, login: OTHER },
        note: { goal: "Limit invites", done: "Test", next: "Review" },
        branch: "work",
        headSha: head,
        key: "offer",
      },
    } as const;
    expect(yield* giver.act(relay, read, offer, false)).toMatchObject({ ok: true });
    expect(calls).toEqual(["POST handoffs"]);
    calls.length = 0;
    expect(yield* giver.act(relay, read, offer, true)).toMatchObject({ ok: true });
    expect(calls).toEqual(["PUT tasks/t1/thread", "POST handoffs"]);
    // The relay may refuse the task a thread. The offer still goes.
    calls.length = 0;
    noThread = true;
    expect(yield* giver.act(relay, read, offer, true)).toMatchObject({ ok: true });
    expect(calls).toEqual(["PUT tasks/t1/thread", "POST handoffs"]);
    // The card words a refusal by its code, so the code has to arrive.
    const message = "This key was used for another offer.";
    const refusing = {
      ...relay,
      signedChat: () =>
        Effect.fail(
          new RelayCallError({
            status: 409,
            code: "handoff_key_reused",
            message,
            retryable: false,
          }),
        ),
    };
    expect(yield* giver.act(refusing, read, offer, false)).toEqual({
      ok: false,
      code: "handoff_key_reused",
      message,
    });
  }),
);

it.effect("keeps the no_model code when a taken hand-off has no model to continue with", () =>
  Effect.gen(function* () {
    const tracker = newTracker();
    tracker.viewer = OTHER;
    const take = yield* leases(tracker, enrolledAs(OTHER));
    const receiver = handoffsForMachine(take, { listShells: () => Effect.succeed([]) }, () =>
      Effect.fail(
        new TaskLeaseError({
          reason: "no_model",
          detail: "No model is available on this machine.",
        }),
      ),
    );
    const h: Handoff = {
      id: "h1",
      fromMachineId: "desk",
      taskId: "t1",
      from: { id: ME, login: ME },
      to: { id: OTHER, login: OTHER },
      receipts: [],
      note: { goal: "Limit invites", done: "Test", next: "Review" },
      state: "accepted",
      step: "waiting_take",
      createdAt: "today",
      expiresAt: "tomorrow",
    };
    const relay = {
      ...sandboxPolicyFixture(),
      pauseSupport: Effect.succeed(false),
      origin: ref.relayOrigin,
      status: Effect.succeed({
        machineId: "desk",
        me: { id: OTHER, login: OTHER },
      } as BanneretEnrolmentView),
      signedChat: () =>
        Effect.succeed({
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: { items: [h], nextCursor: null },
        }),
    };
    const read = () =>
      Effect.succeed({
        joined: true,
        fetchedAt: null,
        value: { task: { ref: { ...ref, url: "https://github.com/example/app/issues/7" } } },
      } as unknown as BanneretTaskRead);
    expect(yield* receiver.act(relay, read, { kind: "advanceHandoff", id: h.id }, false)).toEqual({
      ok: false,
      message: "No model is available on this machine.",
      code: "no_model",
    });
  }),
);

it.effect("releases a hand-off as other when the company's list leaves out handing_over", () =>
  Effect.gen(function* () {
    const tracker = newTracker();
    const workflow = {
      releaseReasons: [{ id: "done", label: "Done", freeToContinueDefault: false }],
      pauseLabel: null,
    };
    const give = yield* leases(tracker, enrolledAs(ME), 0, workflow);
    yield* give.take(ref);
    const projects = { listShells: () => Effect.succeed([]) };
    const giver = handoffsForMachine(give, projects, () => Effect.void, {
      get: () => workflow,
      set: () => {},
    });
    const h: Handoff = {
      id: "h1",
      fromMachineId: "desk",
      taskId: "t1",
      from: { id: ME, login: ME },
      to: { id: OTHER, login: OTHER },
      receipts: [],
      note: { goal: "Limit invites", done: "Test", next: "Review" },
      state: "accepted",
      step: "waiting_release",
      machineId: "desk",
      createdAt: "today",
      expiresAt: "tomorrow",
    };
    const giverDevice = {
      ...sandboxPolicyFixture(),
      pauseSupport: Effect.succeed(false),
      origin: ref.relayOrigin,
      status: Effect.succeed<BanneretEnrolmentView>({
        state: "configured",
        workspaceId: "company",
        relayOrigin: ref.relayOrigin,
        machineId: "desk",
        me: {
          id: ME,
          login: ME,
          admission: "member",
          permissions: [],
          role: { id: "staff", name: "Staff" },
        },
      }),
      signedChat: () =>
        Effect.succeed({
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: { items: [h], nextCursor: null },
        }),
    };
    const read = () =>
      Effect.succeed<BanneretTaskRead>({
        joined: true,
        fetchedAt: null,
        value: {
          task: {
            id: "t1",
            title: "Invites",
            openedAt: "today",
            closedAt: null,
            ref: { ...ref, url: "https://github.com/example-org/example-app/issues/7" },
          },
          kind: "issue",
          column: "free",
          status: "planned",
          statusWhy: "Open",
          prs: [],
          assignees: [],
          restsOn: [],
        },
      });
    yield* giver.act(giverDevice, read, { kind: "advanceHandoff", id: h.id }, false);
    expect(tracker.comments.at(-1)?.body).toMatch(
      new RegExp(`^release: other · Handing over to @${OTHER} · free to continue\n`),
    );
  }),
);

const offered: Handoff = {
  id: "h1",
  fromMachineId: "desk",
  taskId: "t1",
  from: { id: ME, login: ME },
  to: { id: OTHER, login: OTHER },
  receipts: [],
  note: { goal: "Limit invites", done: "Test", next: "Review" },
  state: "offered",
  createdAt: "today",
  expiresAt: "tomorrow",
};
const continueChoices: ReadonlyArray<TakeChoice> = [
  { kind: "send_to_orchestrator", newThread: true },
  { kind: "start_here", place: { kind: "project", projectId: "repo" as never } },
  { kind: "claim_only" },
];

it.effect.each(continueChoices)(
  "Continue with %j: checked before accepting, then run by the take that follows",
  (choice) =>
    Effect.gen(function* () {
      const tracker = newTracker();
      const give = yield* leases(tracker);
      const take = yield* leases(tracker, enrolledAs(OTHER));
      yield* give.take(ref);
      tracker.viewer = OTHER;
      const planned: unknown[] = [];
      const dispatched: unknown[] = [];
      let refuse = true;
      const receiver = handoffsForMachine(
        take,
        { listShells: () => Effect.succeed([]) },
        (input) => Effect.sync(() => dispatched.push(input.choice)),
        undefined,
        undefined,
        (input) =>
          Effect.suspend(() => {
            planned.push(input.choice);
            return refuse
              ? Effect.fail(
                  new TaskLeaseError({ reason: "refused", detail: "Not in the workspace." }),
                )
              : Effect.void;
          }),
      );
      const writes: Array<{ path: string; body: unknown }> = [];
      let current: Handoff = offered;
      const device = {
        origin: ref.relayOrigin,
        ...sandboxPolicyFixture(),
        pauseSupport: Effect.succeed(false),
        status: Effect.succeed({
          state: "configured",
          workspaceId: "company",
          relayOrigin: ref.relayOrigin,
          machineId: "desk",
          me: {
            id: OTHER,
            login: OTHER,
            admission: "member",
            permissions: [],
            role: { id: "staff", name: "Staff" },
          },
        } as BanneretEnrolmentView),
        signedChat: (method: string, path: string, body?: unknown) =>
          Effect.sync(() => {
            if (method === "POST") writes.push({ path, body });
            return {
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: method === "POST" ? current : { items: [current], nextCursor: null },
            };
          }),
      };
      const read = () =>
        Effect.succeed<BanneretTaskRead>({
          joined: true,
          fetchedAt: null,
          value: {
            task: {
              id: "t1",
              title: "Invites",
              openedAt: "today",
              closedAt: null,
              ref: { ...ref, url: "https://github.com/example-org/example-app/issues/7" },
            },
            kind: "issue",
            column: "taken",
            status: "planned",
            statusWhy: "Open",
            prs: [],
            assignees: [],
            restsOn: [],
          },
        });
      const accept = { kind: "acceptHandoff", id: "h1", choice } as const;
      // A choice the Hub cannot carry out refuses the acceptance: nothing is accepted.
      expect(yield* receiver.act(device, read, accept, false)).toMatchObject({
        ok: false,
        message: "Not in the workspace.",
      });
      expect(writes).toEqual([]);
      // Accepted: the choice stays on this machine, so the relay is told nothing of it.
      refuse = false;
      expect(yield* receiver.act(device, read, accept, false)).toMatchObject({ ok: true });
      expect(writes).toEqual([{ path: "handoffs/h1/accept", body: { machineId: "desk" } }]);
      expect(planned).toEqual([choice, choice]);
      // The giver lets go; the take on this machine then carries out the choice.
      tracker.viewer = ME;
      yield* give.release({
        ...ref,
        reason: "handing_over",
        freeToContinue: true,
        note: "Goal: Limit invites",
      });
      tracker.viewer = OTHER;
      current = { ...offered, state: "accepted", step: "waiting_take", machineId: "desk" };
      yield* receiver.act(device, read, { kind: "advanceHandoff", id: "h1" }, false);
      expect(dispatched).toEqual(choice.kind === "claim_only" ? [] : [choice]);
      expect(tracker.assignees).toEqual([OTHER]);
    }),
);

it("accepting needs an orchestrator only for Send, or for no choice", () => {
  const accept = (choice?: TakeChoice) => ({ kind: "acceptHandoff", ...(choice && { choice }) });
  expect(acceptNeedsOrchestrator(accept())).toBe(true);
  expect(acceptNeedsOrchestrator(accept({ kind: "send_to_orchestrator" }))).toBe(true);
  expect(acceptNeedsOrchestrator(accept({ kind: "claim_only" }))).toBe(false);
  expect(
    acceptNeedsOrchestrator(
      accept({ kind: "start_here", place: { kind: "project", projectId: "repo" as never } }),
    ),
  ).toBe(false);
  expect(acceptNeedsOrchestrator({ kind: "advanceHandoff" })).toBe(false);
});

const continuation = (options: {
  readonly failAccept?: boolean;
  readonly noOrchestrator?: boolean;
}) =>
  Effect.gen(function* () {
    const tracker = newTracker();
    const give = yield* leases(tracker);
    const take = yield* leases(tracker, enrolledAs(OTHER));
    yield* give.take(ref);
    tracker.viewer = OTHER;
    const events: string[] = [];
    const held = new Map<string, TakeChoice>();
    const receiver = handoffsForMachine(
      take,
      { listShells: () => Effect.succeed([]) },
      (input) => Effect.sync(() => events.push("dispatch " + input.choice?.kind)),
      undefined,
      undefined,
      (input) =>
        options.noOrchestrator && input.choice?.kind === "send_to_orchestrator"
          ? Effect.fail(
              new TaskLeaseError({ reason: "no_orchestrator", detail: "No orchestrator." }),
            )
          : Effect.void,
      {
        hold: (id, choice) => Effect.sync(() => (events.push("hold"), held.set(id, choice))),
        held: (id) => Effect.sync(() => held.get(id) ?? null),
        drop: (id) => Effect.sync(() => (events.push("drop"), held.delete(id))),
      },
    );
    const device = {
      origin: ref.relayOrigin,
      ...sandboxPolicyFixture(),
      pauseSupport: Effect.succeed(false),
      status: Effect.succeed({
        state: "configured",
        workspaceId: "company",
        relayOrigin: ref.relayOrigin,
        machineId: "desk",
        me: {
          id: OTHER,
          login: OTHER,
          admission: "member",
          permissions: [],
          role: { id: "staff", name: "Staff" },
        },
      } as BanneretEnrolmentView),
      signedChat: (method: string) =>
        method === "POST"
          ? options.failAccept
            ? (events.push("post"),
              Effect.fail(
                new RelayCallError({
                  status: 500,
                  code: "server_error",
                  message: "Down.",
                  retryable: true,
                }),
              ))
            : (events.push("post"),
              Effect.succeed({
                status: 200,
                etag: undefined,
                bytes: new Uint8Array(),
                body: offered,
              }))
          : Effect.succeed({
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: {
                items: [{ ...offered, state: "accepted", step: "waiting_take", machineId: "desk" }],
                nextCursor: null,
              },
            }),
    };
    const read = () =>
      Effect.succeed<BanneretTaskRead>({
        joined: true,
        fetchedAt: null,
        value: {
          task: {
            id: "t1",
            title: "Invites",
            openedAt: "today",
            closedAt: null,
            ref: { ...ref, url: "https://github.com/example-org/example-app/issues/7" },
          },
          kind: "issue",
          column: "taken",
          status: "planned",
          statusWhy: "Open",
          prs: [],
          assignees: [],
          restsOn: [],
        },
      });
    return { receiver, device, read, events, tracker, held, take, give };
  });

it.effect(
  "keeps the choice before the relay hears of the acceptance, and drops it if that fails",
  () =>
    Effect.gen(function* () {
      const claim: TakeChoice = { kind: "claim_only" };
      const ok = yield* continuation({});
      // The list read shows the offer; the accept POST is the write.
      const offeredList = {
        ...ok.device,
        signedChat: (method: string) =>
          method === "GET"
            ? Effect.succeed({
                status: 200,
                etag: undefined,
                bytes: new Uint8Array(),
                body: { items: [offered], nextCursor: null },
              })
            : ok.device.signedChat(method),
      };
      yield* ok.receiver.act(
        offeredList,
        ok.read,
        { kind: "acceptHandoff", id: "h1", choice: claim },
        false,
      );
      expect(ok.events).toEqual(["hold", "post"]);
      const bad = yield* continuation({ failAccept: true });
      const badList = {
        ...bad.device,
        signedChat: (method: string) =>
          method === "GET"
            ? Effect.succeed({
                status: 200,
                etag: undefined,
                bytes: new Uint8Array(),
                body: { items: [offered], nextCursor: null },
              })
            : bad.device.signedChat(method),
      };
      expect(
        yield* bad.receiver.act(
          badList,
          bad.read,
          { kind: "acceptHandoff", id: "h1", choice: claim },
          false,
        ),
      ).toMatchObject({ ok: false });
      expect(bad.events).toEqual(["hold", "post", "drop"]);
      expect(bad.held.size).toBe(0);
    }),
);

it.effect("with no orchestrator a hand-off still continues for Start here and Just claim it", () =>
  Effect.gen(function* () {
    for (const choice of [
      { kind: "claim_only" },
      { kind: "start_here", place: { kind: "project", projectId: "repo" } },
    ] as unknown as TakeChoice[]) {
      const c = yield* continuation({ noOrchestrator: true });
      c.held.set("h1", choice);
      c.tracker.viewer = ME;
      yield* c.give.release({
        ...ref,
        reason: "handing_over",
        freeToContinue: true,
        note: "Goal: x",
      });
      c.tracker.viewer = OTHER;
      yield* c.receiver.act(c.device, c.read, { kind: "advanceHandoff", id: "h1" }, false);
      expect(c.tracker.assignees).toEqual([OTHER]);
      expect(c.events).toEqual(
        choice.kind === "claim_only" ? ["drop"] : ["dispatch start_here", "drop"],
      );
    }
    // A rule's acceptance sends, so with no orchestrator the hand-off waits and nothing is taken.
    const rule = yield* continuation({ noOrchestrator: true });
    rule.tracker.viewer = ME;
    yield* rule.give.release({
      ...ref,
      reason: "handing_over",
      freeToContinue: true,
      note: "Goal: x",
    });
    rule.tracker.viewer = OTHER;
    yield* rule.receiver.act(rule.device, rule.read, { kind: "advanceHandoff", id: "h1" }, false);
    expect(rule.tracker.assignees).toEqual([]);
    expect(rule.events).toEqual([]);
  }),
);

it.effect.each([false, true])(
  "a rule's offer with an orchestrator %j: accepted, or said to the receiver once",
  (hasOrchestrator) =>
    Effect.gen(function* () {
      let orchestrator = hasOrchestrator;
      const c = yield* continuation({});
      const receiver = handoffsForMachine(
        c.take,
        { listShells: () => Effect.succeed([]) },
        () => Effect.void,
        undefined,
        undefined,
        () =>
          orchestrator
            ? Effect.void
            : Effect.fail(
                new TaskLeaseError({ reason: "no_orchestrator", detail: "No orchestrator." }),
              ),
      );
      const writes: unknown[] = [];
      const device = {
        ...c.device,
        signedChat: (method: string, path: string, body?: unknown) =>
          Effect.sync(() => {
            if (method === "POST") writes.push(body);
            return {
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body:
                path === "me/settings"
                  ? {
                      agentWakeDefault: "owner",
                      agentsReadMyDms: false,
                      agentsPaused: false,
                      agentAsks: {
                        default: "approve",
                        maxSeconds: 90,
                        maxTokens: 1000,
                        auto: [{ from: { person: offered.from }, kinds: ["handoff"] }],
                      },
                    }
                  : {
                      items: path.includes("state=offered") ? [offered] : [],
                      nextCursor: null,
                    },
            };
          }),
      };
      let changes = 0;
      const pass = receiver.reconcile(
        device,
        c.read,
        Effect.sync(() => {
          changes++;
        }),
      );
      const need = {
        id: "h1",
        kind: "handoff_offer",
        handoffId: "h1",
        title: "Hand-off offered by ada",
        createdAt: "today",
      };
      const list = { ok: true as const, value: { items: [offered], nextCursor: null } };
      const needs = () => receiver.explainNeeds(ref.relayOrigin, [need], true);
      const cards = () => receiver.explainList(ref.relayOrigin, list);
      const accepted = { machineId: "desk", byRule: true };

      yield* pass;
      yield* pass;
      if (!hasOrchestrator) {
        // Left for a person: nothing accepted or taken, one item that says why.
        expect(writes).toEqual([]);
        expect(c.tracker.assignees).toEqual([ME]);
        expect(changes).toBe(1);
        expect(needs()).toEqual([
          {
            ...need,
            title:
              "Hand-off offered by ada. No orchestrator is set up, so it waits for you to accept it.",
          },
        ]);
        expect(cards()).toMatchObject({
          value: { items: [{ id: "h1", waitsForOrchestrator: "here" }] },
        });
        // Another company's relay is told nothing of it.
        expect(receiver.explainNeeds("https://other.example", [need], true)).toEqual([need]);
        orchestrator = true;
        yield* pass;
        expect(changes).toBe(2);
        expect(writes).toEqual([accepted]);
      } else {
        expect(writes).toEqual([accepted, accepted]);
        expect(changes).toBe(0);
      }
      expect(needs()).toEqual([need]);
      expect(cards()).toBe(list);
    }),
);

it.effect("an accepted hand-off whose orchestrator is gone takes nothing, and says so", () =>
  Effect.gen(function* () {
    const c = yield* continuation({ noOrchestrator: true });
    c.tracker.viewer = ME;
    yield* c.give.release({
      ...ref,
      reason: "handing_over",
      freeToContinue: true,
      note: "Goal: x",
    });
    c.tracker.viewer = OTHER;
    const waiting: Handoff = {
      ...offered,
      state: "accepted",
      step: "waiting_take",
      machineId: "desk",
    };
    const page = { items: [waiting], nextCursor: null };
    const device = {
      ...c.device,
      signedChat: (_method: string, path: string) =>
        Effect.succeed({
          status: 200,
          etag: undefined,
          bytes: new Uint8Array(),
          body: path.includes("state=offered") ? { items: [], nextCursor: null } : page,
        }),
    };
    // Take now is refused in words that claim no take.
    expect(
      yield* c.receiver.act(device, c.read, { kind: "advanceHandoff", id: "h1" }, false),
    ).toEqual({
      ok: false,
      code: "handoff_waits_for_orchestrator",
      message: "Nothing was taken. No orchestrator is set up.",
    });
    let changes = 0;
    yield* c.receiver.reconcile(
      device,
      c.read,
      Effect.sync(() => {
        changes++;
      }),
    );
    expect(changes).toBe(1);
    expect(c.tracker.assignees).toEqual([]);
    expect(c.events).toEqual([]);
    expect(c.receiver.explainList(ref.relayOrigin, { ok: true, value: page })).toMatchObject({
      value: { items: [{ id: "h1", waitsForOrchestrator: "here" }] },
    });
    // In Needs you at once, before the relay lists anything.
    const item = {
      id: "h1",
      kind: "handoff_waiting",
      handoffId: "h1",
      title: `Hand-off from ${ME}. No orchestrator is set up, so it waits until you set one up.`,
      goal: "Limit invites",
      locator: { kind: "handoff", handoffId: "h1" },
    };
    expect(c.receiver.explainNeeds(ref.relayOrigin, [], true)).toMatchObject([item]);
    // The relay's own item, once it stalls, does not make a second one, on any page.
    const stalled = {
      id: "stalled",
      kind: "handoff_stalled",
      handoffId: "h1",
      title: "Hand-off waiting on bo",
      createdAt: "today",
    };
    expect(c.receiver.explainNeeds(ref.relayOrigin, [stalled], true)).toMatchObject([item]);
    expect(c.receiver.explainNeeds(ref.relayOrigin, [stalled], false)).toEqual([]);
  }),
);

it.effect("another of the receiver's machines says why, from what the relay lists", () =>
  Effect.gen(function* () {
    const c = yield* continuation({});
    // This machine is "desk"; the receiver chose "laptop" to take the task.
    const waiting: Handoff = {
      ...offered,
      state: "accepted",
      step: "waiting_take",
      machineId: "laptop",
    };
    const page = { items: [waiting], nextCursor: null };
    const role = (slot: string, machineId: string) => ({
      slot,
      machineId,
      environmentId: machineId,
      threadId: "thread",
      revision: "1",
    });
    let roles: ReturnType<typeof role>[] = [];
    let down = false;
    const reply = (body: unknown) =>
      Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body });
    const device = {
      ...c.device,
      signedGet: () =>
        down
          ? Effect.fail(
              new RelayCallError({
                status: 503,
                code: "unavailable",
                message: "Down.",
                retryable: true,
              }),
            )
          : reply({ items: roles }),
      signedChat: (_method: string, path: string) =>
        reply(path.includes("state=offered") ? { items: [], nextCursor: null } : page),
    };
    const needs = () => c.receiver.explainNeeds(ref.relayOrigin, [], true);
    const pass = c.receiver.reconcile(device, c.read);

    yield* pass;
    expect(needs()).toMatchObject([
      {
        kind: "handoff_waiting",
        title: `Hand-off from ${ME}. The machine chosen to take it has no orchestrator. If you sent the task to one, set it up there.`,
      },
    ]);
    expect(c.receiver.explainList(ref.relayOrigin, { ok: true, value: page })).toMatchObject({
      value: { items: [{ waitsForOrchestrator: "elsewhere" }] },
    });
    // A relay that cannot be read leaves it as it was.
    down = true;
    yield* pass;
    expect(needs()).toHaveLength(1);
    down = false;
    // The main there, or the orchestrator of the task's own repository, is enough.
    const projectKey = projectKeyFromRemote(`https://${ref.host}/${ref.scope}`)!;
    for (const slot of ["main", slotFor({ projectKey })]) {
      roles = [role(slot, "laptop")];
      yield* pass;
      expect(needs()).toEqual([]);
    }
    // One on this machine, or for another repository, is not.
    roles = [role("main", "desk"), role("project-other", "laptop")];
    yield* pass;
    expect(needs()).toHaveLength(1);
  }),
);
