import { answerPolicyForTurn, registerAnswerGrant } from "./turnPolicy.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import conversationsExample from "../../../../../docs/banneret/relay-v1/examples/chat-conversations.json" with { type: "json" };
import deliveriesExample from "../../../../../docs/banneret/relay-v1/examples/chat-deliveries.json" with { type: "json" };
import handleExample from "../../../../../docs/banneret/relay-v1/examples/chat-handle.json" with { type: "json" };
import threadExample from "../../../../../docs/banneret/relay-v1/examples/chat-thread.json" with { type: "json" };
import { CHANNELS_READ, chatClient, handleId } from "./AgentChat.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";

it.effect("consumes the invoking thread's inbox using a signed POST", () =>
  Effect.gen(function* () {
    const body = { items: [], nextCursor: null };
    const sent = vi.fn();
    const signedChat: RelayEnrolment["signedChat"] = (method, path, input) =>
      Effect.sync(() => {
        sent(method, path, input);
        return { status: 200, etag: undefined, bytes: new Uint8Array(), body };
      });
    expect(
      yield* chatClient({ signedChat }, "review-thread", "codex", "desk").consumeInbox,
    ).toEqual(body);
    expect(sent).toHaveBeenCalledExactlyOnceWith("POST", "inbox", {
      asHandle: handleId("review-thread"),
    });
  }),
);

const oldShapeAsk = {
  id: "a_old_shape",
  kind: "review",
  pr: { repo: "acme/app", number: 1, headSha: "a".repeat(40) },
};

it.effect("an inbox with one unreadable delivery still returns the others", () =>
  Effect.gen(function* () {
    const [good] = deliveriesExample.items;
    const unreadable = {
      ...good,
      id: "d_old_shape",
      message: { ...good!.message, kind: "ask", ask: oldShapeAsk },
    };
    const body = { items: [unreadable, good], nextCursor: null };
    const signedChat: RelayEnrolment["signedChat"] = () =>
      Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body });
    const page = yield* chatClient({ signedChat }, "review-thread", "codex", "desk").consumeInbox;
    expect(page.items.map((d) => d.id)).toEqual([good!.id]);
  }),
);

it.effect("a review request this Hub cannot read says so, and the others are still found", () =>
  Effect.gen(function* () {
    const signedChat: RelayEnrolment["signedChat"] = () =>
      Effect.succeed({
        status: 200,
        etag: undefined,
        bytes: new Uint8Array(),
        body: { items: [oldShapeAsk], nextCursor: null },
      });
    const refusal = yield* chatClient({ signedChat }, "t", "codex", "desk")
      .review("a_old_shape")
      .pipe(Effect.flip);
    expect(refusal.message).toBe("Cannot read the review request.");
  }),
);

it("forces supervision only on the answering turn and stops at either cap", async () => {
  const { answerPolicy } = await import("./turnPolicy.ts");
  const { capReached, answerMessageId } = await import("./AnswerTurn.ts");
  const policy = {
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: null,
    approvalPolicy: "never",
    sandboxPolicy: { type: "dangerFullAccess" },
  } as const;
  expect(answerPolicy(answerMessageId("a_one", "d_one"), policy)).toMatchObject({
    runtimePolicy: {
      runtimeMode: "approval-required",
      sandboxPolicy: { type: "readOnly" },
      approvalPolicy: "untrusted",
    },
  });
  expect(answerPolicy("local-message", policy)).toEqual({});
  const caps = { maxTokens: 20, maxSeconds: 5 };
  expect(capReached({ tokens: 19, seconds: 4 }, caps)).toBeUndefined();
  expect(capReached({ tokens: 20, seconds: 4 }, caps)).toBe("token_cap");
  expect(capReached({ tokens: 19, seconds: 5 }, caps)).toBe("time_cap");
});

it.effect("explains why the maker's owner cannot check the pull request", () =>
  Effect.gen(function* () {
    const client = chatClient(
      {
        signedChat: () =>
          Effect.fail(
            new RelayCallError({
              status: 403,
              code: "review_same_owner",
              message: "Ask refused",
              retryable: false,
            }),
          ),
      },
      "thread",
      "codex",
      "desk",
    );
    const refusal = yield* client.write("POST", "asks", {}).pipe(Effect.flip);
    expect(refusal.message).toMatch(/owner wrote the pull request or holds the task lease/);
    // At the answer the review is already closed, so the relay's own words stand.
    const closed = yield* client.write("POST", "asks/a_one/answer", {}).pipe(Effect.flip);
    expect(closed.message).toBe("Ask refused");
  }),
);

it.effect("names the asked owner in plain words when their agents take no asks", () =>
  Effect.gen(function* () {
    const handle = {
      id: "h_reader",
      owner: { id: "leo", login: "leo" },
      claimName: "codex-1a2b3c4d",
      shortName: "reader",
      provider: "codex",
      machine: { id: "desk", label: "Desk" },
      reachable: true,
      wake: "everyone",
      paused: false,
    };
    const client = chatClient(
      {
        signedChat: (method) =>
          method === "GET"
            ? Effect.succeed({
                status: 200,
                etag: undefined,
                bytes: new Uint8Array(),
                body: { items: [handle], nextCursor: null },
              })
            : Effect.fail(
                new RelayCallError({
                  status: 403,
                  code: "agent_ask_off",
                  message: "Ask refused",
                  retryable: false,
                }),
              ),
      },
      "thread",
      "codex",
      "desk",
    );
    const target = yield* client.resolveHandle("leo/reader");
    expect(target.id).toBe("h_reader");
    const refusal = yield* client
      .write("POST", "asks", {}, client.asHandle, {
        ownerLogin: target.owner.login,
        noHome: Effect.succeed("No home."),
      })
      .pipe(Effect.flip);
    expect(refusal.message).toBe("leo doesn't take asks from other people's agents.");
  }),
);

it.effect("says whose role lacks the permission when an asked agent's owner cannot answer", () =>
  Effect.gen(function* () {
    const refusedWith = (details: object) =>
      chatClient(
        {
          signedChat: () =>
            Effect.fail(
              new RelayCallError({
                status: 403,
                code: "role_permission_missing",
                message: "Ask refused",
                retryable: false,
                details,
              }),
            ),
        },
        "thread",
        "codex",
        "desk",
      )
        .write("POST", "asks", {})
        .pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
    expect(
      yield* refusedWith({ rule: "agents.ask", targetHandle: "h_reader", targetOwner: "leo" }),
    ).toBe(`leo can't answer agent asks. Their role needs "Ask other agents".`);
    // The caller's own missing permission names no target, so the relay's words stand.
    expect(yield* refusedWith({ rule: "agents.ask" })).toBe("Ask refused");
  }),
);

/**
 * A relay in memory. `channels` are public channels its owner is in, each holding this thread's agent and
 * leo/reviewer. A call whose path starts with one of `hangs` is never answered.
 */
const discoveryRelay = (channels: number, hangs: ReadonlyArray<string> = []) => {
  const own = handleId("thread");
  const rows = Array.from({ length: channels }, (_, i) => {
    const row = conversationsExample.items[0]!;
    return {
      ...row,
      id: "c_" + i,
      name: "room-" + String(i).padStart(3, "0"),
      memberCount: { people: 2, agents: 2 },
      me: { ...row.me, member: true },
    };
  });
  const agent = (id: string, ownerLogin: string, name: string) => ({
    kind: "agent",
    id,
    ownerLogin,
    handle: ownerLogin + "/" + name,
  });
  const listed = (id: string, login: string, claimName: string) => ({
    ...handleExample,
    id,
    owner: { id: login, login },
    claimName,
    reachable: true,
  });
  const paths: string[] = [];
  const signedChat: RelayEnrolment["signedChat"] = (method, path) => {
    paths.push(path);
    if (hangs.some((start) => path.startsWith(start))) return Effect.never;
    const body =
      method === "PUT"
        ? listed(own, "ada", "builder")
        : path.startsWith("threads/")
          ? { ...threadExample, root: { ...threadExample.root, conversationId: "c_0" } }
          : path.startsWith("conversations?")
            ? { items: rows, nextCursor: null }
            : path.startsWith("conversations/")
              ? {
                  items: [agent(own, "ada", "builder"), agent("h_leo", "leo", "reviewer")],
                  nextCursor: null,
                }
              : // The owner's list leaves leo/reviewer out until a test gives it.
                { items: [], nextCursor: null };
    return Effect.succeed({ status: 200, etag: undefined, bytes: new Uint8Array(), body });
  };
  return {
    client: chatClient({ signedChat }, "thread", "codex", "desk"),
    memberReads: () => paths.filter((path) => /^conversations\/[^?]+\/members/.test(path)),
  };
};

it.effect("reads the members of a capped number of channels and says the rest were left out", () =>
  Effect.gen(function* () {
    const { client, memberReads } = discoveryRelay(CHANNELS_READ + 5);
    const found = yield* client.discover("5 seconds");
    expect(found.channels).toHaveLength(CHANNELS_READ);
    expect(found.incomplete).toBe(true);
    expect(memberReads()).toHaveLength(CHANNELS_READ);
  }),
);

it.effect("keeps what it found when the relay stops answering, and says the list is partial", () =>
  Effect.gen(function* () {
    const { client } = discoveryRelay(3, ["conversations/c_1/"]);
    const search = yield* Effect.forkChild(client.discover("5 seconds"), {
      startImmediately: true,
    });
    yield* TestClock.adjust("5 seconds");
    const found = yield* Fiber.join(search);
    expect(found.incomplete).toBe(true);
    expect(found.channels.map((c) => c.id)).toEqual(["c_0", "c_2"]);
  }),
);

it.effect.each([["conversations?"], ["conversations/"], ["handles?"]])(
  "banneret_chat_handles answers with a note when %s is never answered",
  ([hangs]) =>
    Effect.gen(function* () {
      const { client } = discoveryRelay(1, [hangs!]);
      const listing = yield* Effect.forkChild(client.askable, { startImmediately: true });
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(listing)).toEqual({
        handles: [],
        note: expect.stringContaining("may be incomplete"),
      });
    }),
);

it.effect("still refuses in time when the relay stops answering during the missing step", () =>
  Effect.gen(function* () {
    const { client } = discoveryRelay(1, ["threads/"]);
    const step = yield* Effect.forkChild(
      client.missingStep("m_root", { handle: "leo/reviewer", ownerLogin: "leo" }),
      { startImmediately: true },
    );
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(step)).toMatch(
      /^leo must have added leo\/reviewer, .* The relay did not answer in time/,
    );
  }),
);

it.effect("refuses a hidden agent like a missing one, even one in the thread's channel", () =>
  Effect.gen(function* () {
    // leo/reviewer is in the channel, but the owner's handle list does not show it.
    const { client } = discoveryRelay(1);
    const refusal = (to: string) =>
      client.resolveHandle(to).pipe(
        Effect.flip,
        Effect.map((e) => e.message),
      );
    const hidden = yield* refusal("leo/reviewer");
    expect(hidden).toBe(yield* refusal("leo/ghost"));
    expect(hidden).toContain("Ask its owner to add it to the channel.");
    expect(hidden).not.toContain("leo/reviewer");
    expect(hidden).not.toContain("Both agents");
  }),
);

it.effect("uses thread permissions only for a trusted answer grant while it is allowed", () =>
  Effect.gen(function* () {
    const policy = {
      runtimeMode: "full-access",
      interactionMode: "default",
      cwd: null,
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    } as const;
    const message = "agent-ask:a_test:d_test";
    let allowed = true;
    const ask = (thread: string, createdBy = "agent") =>
      answerPolicyForTurn(
        thread,
        { messageId: message, createdBy, creationSource: "server" },
        policy,
      );
    expect(yield* ask("thread")).toMatchObject({ answerTurn: true });
    yield* registerAnswerGrant(
      "thread",
      message,
      "1970-01-01T00:01:00Z",
      Effect.sync(() => allowed),
    );
    expect(yield* ask("thread")).toEqual({ answerTurn: false });
    expect(yield* ask("another-thread")).toMatchObject({ answerTurn: true });
    expect(yield* ask("thread", "user")).toMatchObject({ answerTurn: true });
    allowed = false;
    expect(yield* ask("thread")).toMatchObject({ answerTurn: true });
    allowed = true;
    yield* TestClock.adjust("1 minute");
    expect(yield* ask("thread")).toMatchObject({ answerTurn: true });
  }),
);
