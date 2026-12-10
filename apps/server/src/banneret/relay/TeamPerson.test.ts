import { describe, expect, it } from "@effect/vitest";
import type { ChannelAction, ChannelResult, TeamPersonAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { RelayCallError } from "./RelayClient.ts";
import {
  roleMaySeeUsage,
  roleMayWake,
  runTeamPerson,
  TEAM_WAKE_MESSAGE,
  teamPersonOffer,
} from "./TeamPerson.ts";

const on = {
  teamFlags: ["presence", "wake", "usage"],
  teamOffice: true,
  agentMessages: true,
  usageDisplay: true,
};

const all = ["agents.dm", "agents.wakeOthers", "usage.seeShared"];
const me = (permissions: string[] = all) => ({ id: "u_me", permissions });
const usage = [{ provider: "claude", window: "5h", usedPercent: 42.5, resetsAt: null }];
const colleague = { id: "u_ada", wake: { handleId: "h_ada" }, usage };

/** A relay that answers with `person`, and records what it is asked. */
function relay(person: unknown = colleague, chatReplies: ChannelResult[] = []) {
  const reads: string[] = [];
  const sent: ChannelAction[] = [];
  const run = (
    action: TeamPersonAction,
    {
      offer = teamPersonOffer(on),
      viewer = me(),
      status,
    }: {
      offer?: ReturnType<typeof teamPersonOffer>;
      viewer?: ReturnType<typeof me>;
      status?: number;
    } = {},
  ) =>
    runTeamPerson({
      action,
      offer,
      me: viewer,
      get: (path) => {
        reads.push(path);
        return status === undefined
          ? Effect.succeed({ body: person })
          : Effect.fail(
              new RelayCallError({
                status,
                code: status === 404 ? "not_found" : "unavailable",
                message: "The relay refused.",
                retryable: status !== 404,
              }),
            );
      },
      chat: (chatAction) =>
        Effect.sync(() => {
          sent.push(chatAction);
          return chatReplies.shift() ?? { ok: true, value: { id: "c_dm" } };
        }),
    });
  return { run, reads, sent };
}

const read = { kind: "read", personId: "u_ada" } as const;
const wake = { kind: "wake", personId: "u_ada", key: "k_1" } as const;

describe("teamPersonOffer", () => {
  it("offers each control only with its relay flag", () => {
    expect(teamPersonOffer(on)).toEqual({ wake: true, usage: true });
    expect(teamPersonOffer({ ...on, teamFlags: ["wake"] })).toEqual({ wake: true, usage: false });
    expect(teamPersonOffer({ ...on, teamFlags: ["usage"] })).toEqual({ wake: false, usage: true });
  });

  it("offers neither on a relay without the flags, without a team section, or with Team off", () => {
    const none = { wake: false, usage: false };
    expect(
      teamPersonOffer({ ...on, teamFlags: ["presence", "status", "sharing", "meeting_links"] }),
    ).toEqual(none);
    expect(teamPersonOffer({ ...on, teamFlags: null })).toEqual(none);
    expect(teamPersonOffer({ ...on, teamOffice: false })).toEqual(none);
  });

  it("follows the workspace's own switches", () => {
    expect(teamPersonOffer({ ...on, agentMessages: false })).toEqual({ wake: false, usage: true });
    expect(teamPersonOffer({ ...on, usageDisplay: false })).toEqual({ wake: true, usage: false });
  });
});

describe("roleMayWake", () => {
  it("needs both permissions for another person's agent", () => {
    expect(roleMayWake(me(), "u_ada")).toBe(true);
    expect(roleMayWake(me(["agents.dm"]), "u_ada")).toBe(false);
    expect(roleMayWake(me(["agents.wakeOthers"]), "u_ada")).toBe(false);
    expect(roleMayWake(me([]), "u_ada")).toBe(false);
    expect(roleMayWake(undefined, "u_ada")).toBe(false);
  });

  it("needs none for one's own", () => {
    expect(roleMayWake(me([]), "u_me")).toBe(true);
  });
});

describe("roleMaySeeUsage", () => {
  it("needs usage.seeShared for another person, nothing for oneself", () => {
    expect(roleMaySeeUsage(me(), "u_ada")).toBe(true);
    expect(roleMaySeeUsage(me(["agents.dm", "agents.wakeOthers"]), "u_ada")).toBe(false);
    expect(roleMaySeeUsage(me([]), "u_me")).toBe(true);
    expect(roleMaySeeUsage(undefined, "u_ada")).toBe(false);
  });
});

describe("runTeamPerson", () => {
  it.effect("asks the relay nothing when it offers neither control", () =>
    Effect.gen(function* () {
      const { run, reads, sent } = relay();
      const offer = { wake: false, usage: false };
      expect(yield* run(read, { offer })).toEqual({ kind: "controls", canWake: false });
      expect(yield* run(wake, { offer })).toMatchObject({ code: "wake_unavailable" });
      expect(reads).toEqual([]);
      expect(sent).toEqual([]);
    }),
  );

  it.effect("reads one person's controls", () =>
    Effect.gen(function* () {
      const { run, reads, sent } = relay();
      expect(yield* run(read)).toEqual({ kind: "controls", canWake: true, usage });
      expect(reads).toEqual(["/relay/v1/team/people/u_ada"]);
      expect(sent).toEqual([]);
    }),
  );

  it.effect("drops a control the relay sends without its flag", () =>
    Effect.gen(function* () {
      const { run } = relay();
      expect(yield* run(read, { offer: { wake: true, usage: false } })).toEqual({
        kind: "controls",
        canWake: true,
      });
      expect(yield* run(read, { offer: { wake: false, usage: true } })).toEqual({
        kind: "controls",
        canWake: false,
        usage,
      });
    }),
  );

  it.effect("refuses a role that may not wake others, whatever the relay says", () =>
    Effect.gen(function* () {
      const { run, sent } = relay();
      const viewer = me(["agents.dm", "usage.seeShared"]);
      expect(yield* run(read, { viewer })).toEqual({ kind: "controls", canWake: false, usage });
      expect(yield* run(wake, { viewer })).toMatchObject({ code: "wake_unavailable" });
      expect(sent).toEqual([]);
    }),
  );

  it.effect("keeps usage from a role that may not see it", () =>
    Effect.gen(function* () {
      const { run, reads } = relay();
      const viewer = me(["agents.dm", "agents.wakeOthers"]);
      expect(yield* run(read, { viewer })).toEqual({ kind: "controls", canWake: true });
      expect(yield* run(read, { viewer: me([]) })).toEqual({ kind: "controls", canWake: false });
      // A role that may do neither costs the relay no call.
      expect(reads).toHaveLength(1);
    }),
  );

  it.effect("refuses a person the relay does not let the viewer wake", () =>
    Effect.gen(function* () {
      const { run, sent } = relay({ id: "u_ada" });
      expect(yield* run(read)).toEqual({ kind: "controls", canWake: false });
      expect(yield* run(wake)).toMatchObject({ code: "wake_unavailable" });
      expect(sent).toEqual([]);
    }),
  );

  it.effect("wakes by direct message to the person's orchestrator", () =>
    Effect.gen(function* () {
      const { run, sent } = relay();
      expect(yield* run(wake)).toEqual({ kind: "sent" });
      expect(sent).toEqual([
        { kind: "dm", members: ["h_ada"] },
        { kind: "post", id: "c_dm", text: TEAM_WAKE_MESSAGE, key: "k_1" },
      ]);
    }),
  );

  it.effect("passes on a refusal from chat and posts nothing", () =>
    Effect.gen(function* () {
      const { run, sent } = relay(colleague, [
        { ok: false, code: "chat_dm_restricted", message: "No direct messages." },
      ]);
      expect(yield* run(wake)).toEqual({
        kind: "refused",
        code: "chat_dm_restricted",
        message: "No direct messages.",
      });
      expect(sent).toHaveLength(1);
    }),
  );

  it.effect("hides both for a person the relay does not show, and reports other failures", () =>
    Effect.gen(function* () {
      const { run } = relay();
      expect(yield* run(read, { status: 404 })).toEqual({ kind: "controls", canWake: false });
      expect(yield* run(read, { status: 503 })).toMatchObject({
        kind: "refused",
        code: "unavailable",
      });
    }),
  );

  it.effect("rejects an answer about a different person", () =>
    Effect.gen(function* () {
      const { run, sent } = relay({ ...colleague, id: "u_other" });
      expect(yield* run(wake)).toMatchObject({ kind: "refused" });
      expect(sent).toEqual([]);
    }),
  );
});
