// Joins this computer to Northstar, as the browser tests do: the stores a relay would fill.
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  type BanneretEnrolmentView,
  type BanneretFeature,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { worktreeDiskRpc } from "~/banneret/WorktreeDiskLine";
import { enrolmentRpc, storeEnrolmentView } from "~/banneret/enrolmentStore";
import { feedRpc } from "~/banneret/relayFeedStore";
import { setActiveWorkspace } from "~/banneret/workspacesStore";
import { answerRpc } from "../test/fakeEnvironment";
import { MACHINE, northstar, NORTHSTAR_ID, RELAY } from "./world";

export function joinCompany(
  options: {
    readonly admin?: boolean;
    readonly off?: ReadonlyArray<BanneretFeature>;
  } = {},
) {
  answerRpc("banneretWorkspaces.list", () => Effect.succeed({ workspaces: [northstar] }));
  answerRpc("banneretWorkspaces.put", () => Effect.succeed({ workspaces: [northstar] }));
  answerRpc("server.banneretFeaturesWatch", () =>
    Stream.concat(
      Stream.succeed({
        choices: (options.off ?? []).map((feature) => ({
          workspaceId: NORTHSTAR_ID,
          feature,
          enabled: false,
        })),
      }),
      Stream.never,
    ),
  );
  // An empty chat list, so the sidebar's chats settle instead of loading.
  answerRpc(BANNERET_RELAY_FEED_WS_METHODS.chat, () =>
    Effect.succeed({ ok: true, value: { items: [], nextCursor: null } }),
  );
  setActiveWorkspace(NORTHSTAR_ID);
  const enrolment: BanneretEnrolmentView = {
    state: "configured",
    relayOrigin: RELAY,
    workspaceId: NORTHSTAR_ID,
    displayName: "Northstar",
    machineId: "m_this",
    label: "This computer",
    me: {
      id: "p_me",
      login: "member",
      admission: "member",
      permissions: options.admin
        ? ["relay.admin", "hub.team", "hub.pool", "hub.health"]
        : ["hub.team", "hub.pool", "hub.health"],
      role: options.admin ? { id: "founder", name: "Admin" } : { id: "member", name: "Member" },
    },
  };
  storeEnrolmentView(MACHINE, enrolment);
  // Answered too, so a page that reads the enrolment again finds the same one.
  worktreeDiskRpc.disk = async () => ({
    ok: true,
    value: { measuring: false, worktreesBytes: 3_400_000_000, freeBytes: 182_000_000_000 } as never,
  });
  enrolmentRpc.status = async () => ({
    ok: true,
    value: {
      enrolments: [enrolment],
      machine: { label: "This computer", kind: "laptop" } as never,
    },
  });
  feedRpc.subscribe = (_, onState) => {
    onState({
      joined: true,
      live: true,
      since: null,
      sectionsKnown: true,
      revision: 1,
      sections: [
        "board",
        "map",
        "needs",
        "feed",
        "chat",
        "team",
        "pool",
        "today",
        "health",
        "usage",
      ],
      chatFlags: ["channels", "agents", "agent_asks", "handoffs", "reviews"],
      board: null,
      map: null,
      feed: null,
      graveyard: null,
      team: null,
      needsCount: null,
    });
    return () => {};
  };
}
