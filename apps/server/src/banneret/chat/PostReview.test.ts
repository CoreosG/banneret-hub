import { builtInSecrets } from "../safety/secretScan.ts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { ProviderChangeRequestDetail } from "@t3tools/source-control-core/server/PullRequestProvider";
import { type ChatAsk, SourceControlProviderKind } from "@t3tools/contracts";
import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import type { FindTracker } from "../trackers.ts";
import { postReview } from "./PostReview.ts";

/** A GitHub driver whose credential exists only for the hosts the person signed in to. */
const gitHub =
  (prs: Partial<PullRequestProviderApi>, signedIn = ["github.com"]): FindTracker =>
  (tracker) =>
    tracker === "github"
      ? {
          tracker,
          name: "GitHub",
          issues: undefined,
          commentEdits: undefined,
          headRef: undefined,
          pullRequests: {
            ...prs,
            withVerifiedCredential: (target, use) =>
              signedIn.includes(target.host)
                ? prs.withVerifiedCredential!(target, use)
                : Effect.fail(
                    new PullRequestProviderError({
                      provider: SourceControlProviderKind.make("github"),
                      operation: "withVerifiedCredential",
                      reason: "failed",
                      detail: "No credential for " + target.host,
                    }),
                  ),
          } as PullRequestProviderApi,
        }
      : undefined;

it.effect.each([
  ["reviewer", "reviewer", "a", true],
  ["reviewer", "builder", "a", false],
  ["builder", "builder", "a", false],
  ["reviewer", "reviewer", "b", false],
] as const)(
  "posts findings with the owner's credential at the reviewed head (%s, %s, %s)",
  ([login, credential, head, posts]) =>
    Effect.gen(function* () {
      const reviewer = { id: "p_reader", login: "reviewer" };
      const maker = { id: "p_maker", login: "builder" };
      const headSha = "a".repeat(40);
      const ask: ChatAsk = {
        id: "a_review",
        answerMessageId: "m_review",
        to: { kind: "agent", handle: "reader", owner: reviewer },
        choices: [],
        state: "answered",
        kind: "review",
        question: "Check retries",
        pr: { tracker: "github", host: "github.com", repo: "acme/app", number: 12, headSha },
        depth: 1,
        answer: {
          by: "reader",
          text: "Retry drops one batch. UI unchecked.",
          verdict: "findings",
          headSha,
        },
        receipts: [],
        createdAt: "2026-11-20T10:00:00Z",
        expiresAt: "2026-11-20T14:00:00Z",
        onBehalfOf: maker,
        from: { handle: "builder", owner: maker },
      };
      const submit = vi.fn(() => Effect.void);
      const result = yield* postReview(
        {
          status: Effect.succeed({
            state: "configured",
            workspaceId: "ent",
            relayOrigin: "https://relay.test",
            me: {
              id: "p_me",
              login,
              permissions: [],
              role: { id: "staff", name: "Staff" },
              admission: "member",
            },
          }),
          secretScanner: Effect.succeed(builtInSecrets),
          signedChat: () =>
            Effect.succeed({
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: { items: [ask], nextCursor: null },
            }),
        },
        gitHub({
          withVerifiedCredential: (_ref, use) =>
            use({ viewer: credential, accountId: "account", credentialFingerprint: "pin" }),
          getChangeRequest: () =>
            Effect.succeed({
              state: "open",
              headSha: head.repeat(40),
            } as ProviderChangeRequestDetail),
          submitReview: submit,
        }),
        ask.id,
      );
      expect(result.ok).toBe(posts);
      if (posts)
        expect(submit).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ verdict: "comment", number: 12, expectedHeadSha: headSha }),
        );
      else expect(submit).not.toHaveBeenCalled();
    }),
);

it.effect("posts only through the ask's tracker, on a host the person has a login on", () =>
  Effect.gen(function* () {
    const reviewer = { id: "p_reader", login: "reviewer" };
    const maker = { id: "p_maker", login: "builder" };
    const headSha = "a".repeat(40);
    const askOn = (tracker: string, host: string): ChatAsk => ({
      id: "a_review",
      answerMessageId: "m_review",
      to: { kind: "agent", handle: "reader", owner: reviewer },
      choices: [],
      state: "answered",
      kind: "review",
      question: "Check retries",
      pr: { tracker, host, repo: "group/sub/app", number: 12, headSha },
      depth: 1,
      answer: { by: "reader", text: "Fine.", verdict: "clean", headSha },
      receipts: [],
      createdAt: "2026-11-20T10:00:00Z",
      expiresAt: "2026-11-20T14:00:00Z",
      onBehalfOf: maker,
      from: { handle: "builder", owner: maker },
    });
    const run = (ask: ChatAsk) => {
      const submit = vi.fn(() => Effect.void);
      const refs: unknown[] = [];
      return postReview(
        {
          status: Effect.succeed({
            state: "configured",
            workspaceId: "ent",
            relayOrigin: "https://relay.test",
            me: {
              id: "p_me",
              login: "reviewer",
              permissions: [],
              role: { id: "staff", name: "Staff" },
              admission: "member",
            },
          }),
          secretScanner: Effect.succeed(builtInSecrets),
          signedChat: () =>
            Effect.succeed({
              status: 200,
              etag: undefined,
              bytes: new Uint8Array(),
              body: { items: [ask], nextCursor: null },
            }),
        },
        gitHub({
          withVerifiedCredential: (ref, use) => {
            refs.push(ref);
            return use({ viewer: "reviewer", accountId: "account", credentialFingerprint: "pin" });
          },
          getChangeRequest: () =>
            Effect.succeed({ state: "open", headSha } as ProviderChangeRequestDetail),
          submitReview: submit,
        }),
        ask.id,
      ).pipe(Effect.map((result) => ({ result, submit, refs })));
    };
    const here = yield* run(askOn("github", "github.com"));
    expect(here.result.ok).toBe(true);
    expect(here.refs).toEqual([
      expect.objectContaining({ host: "github.com", repository: "group/sub/app" }),
    ]);
    for (const [tracker, host] of [
      ["github", "ghe.example.test"],
      ["github", "localhost:8080"],
      ["github", "github.com@evil.test"],
      ["gitlab", "gitlab.example.test"],
    ] as const) {
      const other = yield* run(askOn(tracker, host));
      expect(other.result.ok, host).toBe(false);
      expect(other.refs, host).toEqual([]);
      expect(other.submit, host).not.toHaveBeenCalled();
    }
  }),
);
