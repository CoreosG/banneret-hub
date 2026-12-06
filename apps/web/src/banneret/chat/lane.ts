// Banneret Hub: the agent lane beside a channel or DM (PRD-ORCH-thread-header, part J). The relay offers it
// with the chat flag `agent_lane`; without the flag nothing here shows. What a person chose for the layout
// (the split, collapsed or not) stays on this device; the view choice is theirs on the relay.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_LANE_WS_METHODS,
  type BanneretLaneBrief,
  type BanneretLaneDraftInput,
  type ChatConversation,
  type ChatLaneView,
  type ChatMember,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { RelayTarget } from "../enrolmentStore";

const LANE_FLAG = "agent_lane";
export const laneOffered = (flags: readonly string[]) => flags.includes(LANE_FLAG);

/** The person's view of this conversation: Separate until they pick Combined. */
export const laneViewOf = (channel: ChatConversation): ChatLaneView =>
  channel.me.laneView ?? "separate";

export type SubscribedAgent = Extract<ChatMember, { kind: "agent" }> & { agentLane: true };
export const subscribedAgents = (members: readonly ChatMember[]): SubscribedAgent[] =>
  members.filter((m): m is SubscribedAgent => m.kind === "agent" && m.agentLane === true);

/** The description other people's agents read, 1 to 240 characters, as the relay accepts it. */
export { LANE_DESCRIPTION_MAX_CHARACTERS as DESCRIPTION_MAX } from "@t3tools/contracts";
export { LANE_BRIEF_MAX_CHARACTERS as BRIEF_MAX } from "@t3tools/contracts";

export const LANE_MIN_WIDTH = 320;
const LANE_DEFAULT_WIDTH = 420;
const LAYOUT_KEY = "banneret:agent-lane-layout";
export interface LaneLayout {
  readonly width: number;
  readonly collapsed: boolean;
}
/** A width the column can have inside `available` pixels: never under the minimum, never over 60%. */
export const clampLaneWidth = (width: number, available: number) =>
  Math.round(Math.max(LANE_MIN_WIDTH, Math.min(width, Math.max(LANE_MIN_WIDTH, available * 0.6))));

export function readLaneLayout(): LaneLayout {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");
    if (stored !== null && typeof stored === "object") {
      const { width, collapsed } = stored as { width?: unknown; collapsed?: unknown };
      return {
        width:
          typeof width === "number" && Number.isFinite(width) && width >= LANE_MIN_WIDTH
            ? width
            : LANE_DEFAULT_WIDTH,
        collapsed: collapsed === true,
      };
    }
  } catch {
    // Storage can be unavailable or hold something else: the default layout is fine.
  }
  return { width: LANE_DEFAULT_WIDTH, collapsed: false };
}
export function writeLaneLayout(layout: LaneLayout) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Not kept on this device; the layout still works for now.
  }
}

const briefsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:lane-briefs",
  tag: BANNERET_LANE_WS_METHODS.briefs,
});
const setBriefCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:lane-brief-set",
  tag: BANNERET_LANE_WS_METHODS.setBrief,
});
const failure = (cause: Cause.Cause<unknown>, fallback: string) => {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message ? error.message : fallback;
};

/** The briefs this person wrote on this machine, for this relay. They never come from the relay. */
export async function laneBriefs({
  environmentId,
  relayOrigin,
}: RelayTarget): Promise<readonly BanneretLaneBrief[]> {
  const reply = await runAtomCommand(appAtomRegistry, briefsCommand, {
    environmentId,
    input: { relayOrigin },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not read the briefs."));
  return reply.value;
}

/** An empty brief removes it. */
export async function saveLaneBrief(
  { environmentId, relayOrigin }: RelayTarget,
  conversationId: string,
  handleId: string,
  brief: string,
) {
  const reply = await runAtomCommand(appAtomRegistry, setBriefCommand, {
    environmentId,
    input: { relayOrigin, conversationId, handleId, brief },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not save the brief."));
}

const draftCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret:lane-draft",
  tag: BANNERET_LANE_WS_METHODS.draft,
});

export async function draftLaneField(
  { environmentId, relayOrigin }: RelayTarget,
  handleId: string,
  field: BanneretLaneDraftInput["field"],
  words: string,
) {
  const reply = await runAtomCommand(appAtomRegistry, draftCommand, {
    environmentId,
    input: { relayOrigin, handleId, field, words },
  });
  if (reply._tag !== "Success") throw new Error(failure(reply.cause, "Could not draft this."));
  return reply.value;
}
