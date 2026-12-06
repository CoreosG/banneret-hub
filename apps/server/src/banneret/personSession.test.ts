import { expect, it } from "@effect/vitest";
import type { AuthClientSession } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { isVerifiedPersonSession } from "./personSession.ts";

const sessionOf = (subject: string, deviceType: string) =>
  isVerifiedPersonSession(
    { sessionId: "s1" as never },
    {
      listClientSessions: () =>
        Effect.succeed([
          { current: true, subject, client: { deviceType } } as unknown as AuthClientSession,
        ]),
    },
  );

it.effect("a session counts as a person's only by the subject the server gave it", () =>
  Effect.gen(function* () {
    for (const subject of ["desktop-bootstrap", "one-time-token", "cloud-connect"])
      expect(yield* sessionOf(subject, "desktop")).toBe(true);
    // Whatever device type a client claims, an agent's own paths are never a person.
    for (const subject of ["cli-issued-session", "mcp-client", "peer-link:full-access"])
      for (const deviceType of ["bot", "desktop", "mobile"])
        expect(yield* sessionOf(subject, deviceType)).toBe(false);
  }),
);

it.effect("an unreadable session list is no person", () =>
  Effect.gen(function* () {
    const unreadable = yield* isVerifiedPersonSession(
      { sessionId: "s1" as never },
      { listClientSessions: () => Effect.fail("down") as never },
    );
    expect(unreadable).toBe(false);
  }),
);
