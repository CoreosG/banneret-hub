import { RelayCallError, secretRefusal } from "../relay/RelayClient.ts";
import type { ChatAsks, ChannelResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import {
  asSignedIn,
  type FindTracker,
  isNamedHost,
  isRepositoryPath,
  TrackerSignInError,
} from "../trackers.ts";
import { readAsks } from "./lenient.ts";

const isSignInError = Schema.is(TrackerSignInError);
const isRelayCallError = Schema.is(RelayCallError);
const decodeAsks = (body: unknown) => readAsks(body).pipe(Effect.map((r) => r.page));

// Channel RPC only. Resolve text, repository and head from the signed owner's relay. The pull request's
// tracker and host come from another agent, so the write goes only through the driver of that tracker, and
// only after the person's own login on that host proves to be the person responsible for the reviewing agent: no credential is used
// on a host where the person has no login of their own.
export const postReview = Effect.fn("Chat.postReview")(function (
  relay: Pick<RelayEnrolment, "status" | "signedChat" | "secretScanner">,
  find: FindTracker | undefined,
  id: string,
): Effect.Effect<ChannelResult> {
  return Effect.gen(function* () {
    const viewer = (yield* relay.status).me?.login;
    if (!viewer) return yield* Effect.fail("Join the company on this machine to post.");
    let cursor: string | null = null;
    do {
      const page: ChatAsks = yield* relay
        .signedChat(
          "GET",
          "asks?role=owner&state=answered&limit=100" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        )
        .pipe(Effect.flatMap((r) => decodeAsks(r.body)));
      const ask = page.items.find(
        (a) =>
          a.id === id &&
          a.kind === "review" &&
          a.state === "answered" &&
          a.to.kind === "agent" &&
          a.to.owner.login === viewer,
      );
      if (
        ask?.answerMessageId &&
        ask.answer?.verdict &&
        ask.pr &&
        ask.answer.headSha === ask.pr.headSha
      ) {
        const { pr, answer, answerMessageId } = ask;
        const body = answer.verdict + "\n\nReviewed commit: " + pr.headSha + "\n\n" + answer.text;
        if ((yield* relay.secretScanner).has(body)) return yield* secretRefusal();
        const driver = find?.(pr.tracker);
        const api = driver?.pullRequests;
        if (driver === undefined || !api)
          return yield* Effect.fail(
            `Posting a review to ${driver?.name ?? pr.tracker} is not supported here.`,
          );
        if (!isNamedHost(pr.host) || !isRepositoryPath(pr.repo))
          return yield* Effect.fail("The review names a pull request this Hub cannot address.");
        const ref = { cwd: "/", host: pr.host, repository: pr.repo, number: pr.number };
        yield* asSignedIn(driver, ref, (login) =>
          Effect.gen(function* () {
            if (login.toLowerCase() !== viewer.toLowerCase())
              return yield* Effect.fail(
                `Sign in to ${driver.name} on ${pr.host} as the person responsible for the reviewing agent.`,
              );
            const current = yield* api.getChangeRequest(ref);
            if (current.state !== "open" || current.headSha !== pr.headSha)
              return yield* Effect.fail("The pull request changed. Request a fresh review.");
            yield* relay.signedChat(
              "POST",
              "messages/" + encodeURIComponent(answerMessageId) + "/promote",
            );
            yield* api.submitReview({
              ...ref,
              verdict: "comment",
              body,
              comments: [],
              expectedHeadSha: pr.headSha,
            });
          }),
        ).pipe(Effect.catchIf(isSignInError, (error) => Effect.fail(error.message)));
        return `Posted to ${driver.name}`;
      }
      cursor = page.nextCursor;
    } while (cursor);
    return yield* Effect.fail(
      "Only the person responsible for the reviewing agent can post the result.",
    );
  }).pipe(
    Effect.match({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (e): ChannelResult =>
        isRelayCallError(e) &&
        (e.code === "secret_detected" || e.code === "secret_patterns_unavailable")
          ? { ok: false as const, code: e.code, message: e.message }
          : {
              ok: false as const,
              message:
                typeof e === "string" ? e : "Could not post the review. Check the pull request.",
            },
    }),
  );
});
