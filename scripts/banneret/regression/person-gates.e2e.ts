// Person gates, against the real server: an approval, a memory confirmation and a cross-workspace grant are the
// person's. A CLI-issued session and a paired device nobody confirmed are refused on each; the person's own
// session is not (it reaches the handler, which then finds nothing to act on).
import { ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { test, WEB } from "./hub.ts";
import { cliClient, pairedClient, personClient } from "./sessions.ts";
import { runPromise } from "../../scenarios/t3.ts";

const PERSON_ONLY = /only (a|the) (confirmed device|person)/i;
const thread = ThreadId.make("regression-no-such-thread");

test(
  "A CLI session and an unconfirmed pairing are refused on approve, confirm and grant",
  WEB,
  async ({ app }) => {
    const origin = app.baseUrl ?? "";
    const answers = await runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sessions = {
            person: yield* personClient(origin),
            cli: yield* cliClient(origin),
            paired: yield* pairedClient(origin),
          };
          const answer = <A, E>(call: Effect.Effect<A, E>) =>
            call.pipe(
              Effect.as("reached"),
              Effect.catch((error) =>
                Effect.succeed(String((error as { message?: string }).message)),
              ),
            );
          const run = (client: (typeof sessions)[keyof typeof sessions]) =>
            Effect.all({
              approve: answer(client["plugins.decide"]({ id: "none", choice: "once", reason: "" })),
              confirm: answer(
                client["memory.confirmProposals"]({ threadId: thread, confirmationId: "none" }),
              ),
              grant: answer(
                client["server.banneretPeerGrantAct"]({
                  kind: "decide",
                  id: "none",
                  decision: "confirm",
                  action: "grant",
                  threadId: thread,
                  linkId: null,
                }),
              ),
            });
          return {
            person: yield* run(sessions.person),
            cli: yield* run(sessions.cli),
            paired: yield* run(sessions.paired),
          };
        }),
      ),
    );
    for (const refused of [answers.cli, answers.paired])
      for (const message of Object.values(refused)) expect(message).toMatch(PERSON_ONLY);
    // The person gets past the gate: whatever they hear is about the missing item, not about who they are.
    for (const message of Object.values(answers.person)) expect(message).not.toMatch(PERSON_ONLY);
  },
);
