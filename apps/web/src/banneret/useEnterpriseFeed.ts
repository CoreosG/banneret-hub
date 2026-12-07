// Banneret Hub: the Enterprise feed for the active workspace, when this environment has joined that
// workspace's company. Each Enterprise workspace has its own relay, so switching workspaces switches
// the feed. Rows and pages share it, so the feed stays followed while either is shown.
import {
  APPROVAL_REQUEST_NEEDS_KIND,
  approvalRequestFeatures,
  banneretFeatureForSection,
  type BanneretFeedNeedsItem,
  banneretNeedSourceFeatures,
  banneretNeedVisible,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { useWorkspaceFeatures } from "./featuresStore";
import { usePrimaryEnvironmentId } from "../state/environments";
import { type RelayTarget, useEnrolmentView } from "./enrolmentStore";
import { threadPlace } from "./orchestratorSurface/inWorkspace";
import { safeLinkOut } from "./relayFeed.logic";
import { type EnvironmentFeed, useEnvironmentFeed, watchFeed } from "./relayFeedStore";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { useWorkspaces, useWorkspacesStore } from "./workspacesStore";

export interface EnterpriseFeed {
  readonly environmentId: EnvironmentId;
  /** The active workspace's relay on this environment: what every read and lease call names. */
  readonly target: RelayTarget;
  readonly workspace: BanneretWorkspace;
  /** This environment's enrolment with that relay (configured). */
  readonly enrolment: BanneretEnrolmentView;
  readonly feed: EnvironmentFeed;
}

export function hasRelayPermission(
  me: BanneretEnrolmentView["me"] | undefined,
  permission: string,
) {
  return me?.permissions.includes(permission) ?? false;
}

export function offersPoolManagement({ enrolment: { me }, feed: { sections } }: EnterpriseFeed) {
  if (me === undefined) return false;
  if (me.namedPermissions?.includes("pool.manage")) {
    return me.permissions.includes("pool.manage") && sections.includes("pool_manage");
  }
  return me.permissions.includes("relay.admin") && sections.includes("pool");
}

export function useEnterpriseFeed(): EnterpriseFeed | null {
  const environmentId = usePrimaryEnvironmentId();
  const workspaces = useWorkspaces();
  const activeId = effectiveWorkspaceId(
    useWorkspacesStore((state) => state.activeId),
    workspaces,
  );
  const workspace = workspaces.find((candidate) => candidate.id === activeId) ?? null;
  const relayOrigin = workspace?.relay?.origin ?? null;
  const enrolment = useEnrolmentView(environmentId, relayOrigin);
  const enabled =
    environmentId !== null &&
    relayOrigin !== null &&
    enrolment?.state === "configured" &&
    enrolment.workspaceId === workspace?.id;
  const watchedOrigin = enabled ? relayOrigin : null;
  const target =
    environmentId === null || watchedOrigin === null
      ? null
      : { environmentId, relayOrigin: watchedOrigin };
  const feed = useEnvironmentFeed(target);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's relay feed while a configured Enterprise workspace is shown
  useEffect(() => {
    if (environmentId === null || watchedOrigin === null) return;
    return watchFeed({ environmentId, relayOrigin: watchedOrigin });
  }, [environmentId, watchedOrigin]);

  const featureOn = useWorkspaceFeatures(environmentId, activeId);
  const outside = enrolment?.me?.admission === "outside";
  const can = (permission: string) => hasRelayPermission(enrolment?.me, permission);
  const disabledSections = Object.entries(banneretFeatureForSection).flatMap(([kind, feature]) =>
    feature && !featureOn(feature) ? [kind] : [],
  );
  const allowedSections = feed.sections.filter(
    (section) =>
      !disabledSections.includes(section) &&
      (!["team", "health", "pool"].includes(section) || can("hub." + section)),
  );
  const hiddenChatFlags = [
    ...(outside ? ["group_dms"] : []),
    ...(!featureOn("pinnedChats") ? ["pins"] : []),
    ...(!featureOn("asks") ? ["agent_asks"] : []),
    ...(!featureOn("reviewRequests") ? ["reviews"] : []),
    ...(!featureOn("reviewRequests") || !featureOn("providerIntegrations") ? ["promote"] : []),
    ...(!featureOn("handoffs") ? ["handoffs"] : []),
    ...(!featureOn("tasksAndLeases") ? ["task_links"] : []),
  ];
  const needsYou = featureOn("needsYou");
  const approvals = feed.approvalRequests === true && approvalRequestFeatures.every(featureOn);
  const health = featureOn("health") && can("hub.health");
  const teamChat = featureOn("teamChat");
  const sourceOn: typeof featureOn = (feature) =>
    feature === "health" ? health : featureOn(feature);
  const sameWorkspace = (item: BanneretFeedNeedsItem) => {
    const link = item.deepLink;
    if (!link?.threadId) {
      if (item.kind === "thread_approval") return !link && safeLinkOut(item.url) !== null;
      return item.kind !== "thread_question";
    }
    return (
      link.environmentId === environmentId &&
      threadPlace(link.environmentId, link.threadId, activeId) === "here"
    );
  };
  const visible = (item: BanneretFeedNeedsItem) =>
    sameWorkspace(item) &&
    (item.kind === APPROVAL_REQUEST_NEEDS_KIND ? approvals : banneretNeedVisible(item, sourceOn));
  const needs = needsYou ? (feed.needs?.filter(visible) ?? null) : null;
  const today = feed.today && {
    ...feed.today,
    needsYou: needsYou
      ? {
          ...feed.today.needsYou,
          items: feed.today.needsYou.items.filter(visible),
        }
      : { state: "off", items: [], nextCursor: null, notMeasured: [] },
  };
  return target === null || workspace === null || enrolment === null
    ? null
    : {
        environmentId: target.environmentId,
        target,
        workspace,
        enrolment,
        feed: {
          ...feed,
          today,
          approvalRequests: approvals,
          approvalReceiptItems: approvals && needsYou ? feed.approvalReceiptItems : undefined,
          chatFlags: teamChat
            ? feed.chatFlags?.filter((flag) => !hiddenChatFlags.includes(flag))
            : [],
          sectionsKnown: outside || feed.sectionsKnown || !can("hub.team"),
          sections: allowedSections,
          disabledSections,
          team: can("hub.team") ? feed.team : null,
          board: featureOn("boards") ? feed.board : null,
          map: featureOn("maps") ? feed.map : null,
          activity: featureOn("feed") ? feed.activity : null,
          graveyard: featureOn("feed") ? feed.graveyard : null,
          needsCount:
            needsYou &&
            banneretNeedSourceFeatures.every(sourceOn) &&
            (feed.needs === null || feed.needs.every(sameWorkspace))
              ? feed.needsCount
              : null,
          needs,
        },
      };
}

export function approvalReceiptItems(
  items: ReadonlyArray<BanneretFeedNeedsItem>,
  feed: EnvironmentFeed,
) {
  const ids = new Set(items.map(({ id }) => id));
  return feed.approvalReceiptItems?.filter(({ id }) => !ids.has(id)) ?? [];
}
