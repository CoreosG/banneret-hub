// Banneret Hub: a CLI session lives five minutes (the `shortLived` issue in EnvironmentAuth). The command moves
// it out each minute while it runs and revokes it when it ends, so a crashed command leaves at most five
// minutes behind, never a long-lived token. Where no session store is provided (tests with mocked auth), the
// session just ends on time.
import type { AuthSessionId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { SessionStore } from "../auth/SessionStore.ts";
import { bindLocalThreadCli } from "./localThreadCli.ts";

export const keepCliSessionAlive = (sessionId: AuthSessionId) =>
  bindLocalThreadCli(sessionId).pipe(
    Effect.andThen(Effect.serviceOption(SessionStore)),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (sessions) =>
          DateTime.now.pipe(
            Effect.flatMap((now) =>
              sessions.extend(sessionId, DateTime.add(now, { minutes: 5 }), Duration.seconds(30)),
            ),
            Effect.ignore,
            Effect.delay(Duration.minutes(1)),
            Effect.repeat(Schedule.forever),
            Effect.forkScoped,
          ),
      }),
    ),
  );
