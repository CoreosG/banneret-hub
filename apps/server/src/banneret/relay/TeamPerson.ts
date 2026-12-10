// The Team person panel's two controls (PRD-UI-team R9, R13): waking a person's main orchestrator, and the
// share of their provider usage windows. Both need a relay flag; without it the Hub asks the relay nothing.
//
// Waking adds no path of its own. It is a direct message to the agent, so the relay decides whether it
// wakes (the owner's wake setting, the roles, pause), as for any other message to an agent.

import {
  type ChannelAction,
  type ChannelResult,
  type RelayMe,
  TEAM_USAGE_FLAG,
  TEAM_WAKE_FLAG,
  type TeamPersonAction,
  TeamPersonAgents,
  type TeamPersonResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { RelayCallError } from "./RelayClient.ts";

/** The whole text of a wake. It carries nothing the person typed. */
export const TEAM_WAKE_MESSAGE =
  "Wake: please check what is waiting for you and continue your work.";

type Viewer = Pick<(typeof RelayMe)["Type"], "id" | "permissions">;

const decodePerson = Schema.decodeUnknownOption(TeamPersonAgents);
const decodeConversation = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

export interface TeamPersonOffer {
  readonly wake: boolean;
  readonly usage: boolean;
}

/** What this Hub may offer at all: the relay's flag and the workspace's own switches both have to allow it. */
export function teamPersonOffer(input: {
  /** The team section's flags; null when the relay advertises no team section. */
  readonly teamFlags: ReadonlyArray<string> | null;
  readonly teamOffice: boolean;
  /** The relay's chat reaches agents by direct message, and Team chat is on in this workspace. */
  readonly agentMessages: boolean;
  readonly usageDisplay: boolean;
}): TeamPersonOffer {
  const flags = input.teamOffice ? (input.teamFlags ?? []) : [];
  return {
    wake: input.agentMessages && flags.includes(TEAM_WAKE_FLAG),
    usage: input.usageDisplay && flags.includes(TEAM_USAGE_FLAG),
  };
}

/**
 * Whether the viewer's role lets them wake this person's agent. One's own needs no permission. For anyone
 * else the role must allow both messaging another's agent and waking it. The relay checks again.
 */
export function roleMayWake(me: Viewer | undefined, personId: string): boolean {
  if (me === undefined) return false;
  if (me.id === personId) return true;
  return me.permissions.includes("agents.dm") && me.permissions.includes("agents.wakeOthers");
}

/** Whether the viewer's role lets them see this person's usage. One's own needs no permission. */
export function roleMaySeeUsage(me: Viewer | undefined, personId: string): boolean {
  if (me === undefined) return false;
  return me.id === personId || me.permissions.includes("usage.seeShared");
}

const NOTHING = { kind: "controls", canWake: false } as const;
const CANNOT_WAKE = {
  kind: "refused",
  code: "wake_unavailable",
  message: "You can't wake this person's orchestrator right now.",
} as const;

const refused = (result: Extract<ChannelResult, { ok: false }>): TeamPersonResult => ({
  kind: "refused",
  message: result.message,
  ...(result.code !== undefined && { code: result.code }),
});

export const runTeamPerson = Effect.fn("BanneretTeamPerson.run")(function* (input: {
  readonly action: TeamPersonAction;
  readonly offer: TeamPersonOffer;
  readonly me: Viewer | undefined;
  readonly get: (path: string) => Effect.Effect<{ readonly body: unknown }, RelayCallError>;
  readonly chat: (action: ChannelAction) => Effect.Effect<ChannelResult>;
}): Effect.fn.Return<TeamPersonResult> {
  const { action, offer } = input;
  const mayWake = offer.wake && roleMayWake(input.me, action.personId);
  const maySeeUsage = offer.usage && roleMaySeeUsage(input.me, action.personId);
  if (action.kind === "wake" && !mayWake) return CANNOT_WAKE;
  if (!mayWake && !maySeeUsage) return NOTHING;

  const reply = yield* input
    .get("/relay/v1/team/people/" + encodeURIComponent(action.personId))
    .pipe(Effect.result);
  if (Result.isFailure(reply)) {
    // The relay does not show this viewer this person.
    if (reply.failure.status === 404) return action.kind === "wake" ? CANNOT_WAKE : NOTHING;
    return { kind: "refused", code: reply.failure.code, message: reply.failure.message };
  }
  const person = Option.getOrUndefined(decodePerson(reply.success.body));
  if (person?.id !== action.personId)
    return { kind: "refused", message: "The relay's answer could not be read." };
  const handle = mayWake ? person.wake?.handleId : undefined;

  if (action.kind === "read")
    return {
      kind: "controls",
      canWake: handle !== undefined,
      ...(maySeeUsage && person.usage !== undefined && { usage: person.usage }),
    };

  if (handle === undefined) return CANNOT_WAKE;
  const opened = yield* input.chat({ kind: "dm", members: [handle] });
  if (!opened.ok) return refused(opened);
  const conversation = Option.getOrUndefined(decodeConversation(opened.value));
  if (conversation === undefined)
    return { kind: "refused", message: "The relay's answer could not be read." };
  const posted = yield* input.chat({
    kind: "post",
    id: conversation.id,
    text: TEAM_WAKE_MESSAGE,
    key: action.key,
  });
  return posted.ok ? { kind: "sent" } : refused(posted);
});
