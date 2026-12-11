// Banneret Hub: "Never for this project" is undone from the project's menu in the sidebar. The item is
// there only for a project whose offers are off.
import type {
  ContextMenuItem,
  ContextMenuSource,
  LocalApi,
  ProjectOrchestratorActInput,
} from "@t3tools/contracts";

import { toastManager } from "../components/ui/toast";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { readFeature } from "./featuresStore";
import { useOrchestrators } from "./orchestratorStore";
import { mainOrchestratorPlaces } from "./projectOffers.logic";
import { answerProjectOffer, askProjectOrchestrators, offersAreOff } from "./projectOffers";
import { projectSetupMenu } from "./setupSync/SidebarProjectSetupSync";
import { scopeOf } from "./threadMenu";

const OFFER_AGAIN = "banneret-offer-orchestrator-again";

/**
 * Where this project's offers are off, from what was last read, and a fresh read for the next time the
 * menu opens. Only a workspace with a main orchestrator is asked.
 */
function turnedOff(group: SidebarProjectSnapshot) {
  const places = mainOrchestratorPlaces(useOrchestrators.getState().byRelay, group.memberProjects);
  return places.flatMap(({ environmentId, relayOrigin, projectId }) => {
    const scope = scopeOf(environmentId, relayOrigin);
    if (!scope || !readFeature(environmentId, scope.workspaceId, "orchestrators")) return [];
    const workspaceId = scope.workspaceId ?? "personal";
    void askProjectOrchestrators(environmentId, { kind: "list", workspaceId });
    if (!offersAreOff(environmentId, workspaceId, projectId)) return [];
    const input: ProjectOrchestratorActInput = { kind: "offersOn", workspaceId, projectId };
    return [{ environmentId, input }];
  });
}

/** The project's menu: T3's items, ours, then "Offer a project orchestrator again" where it applies. */
export function projectMenu<T extends string>(
  api: LocalApi,
  group: SidebarProjectSnapshot,
  navigate: Parameters<typeof projectSetupMenu>[2],
) {
  return async (
    items: readonly ContextMenuItem<T>[],
    position: { x: number; y: number },
    source: ContextMenuSource,
  ): Promise<T | null> => {
    const off = turnedOff(group);
    const clicked = await projectSetupMenu<T | typeof OFFER_AGAIN>(api, group, navigate)(
      off.length === 0
        ? items
        : [...items, { id: OFFER_AGAIN, label: "Offer a project orchestrator again" }],
      position,
      source,
    );
    if (clicked !== OFFER_AGAIN) return clicked as T | null;
    const done = await Promise.all(
      off.map((place) => answerProjectOffer(place.environmentId, place.input)),
    );
    if (done.includes(false))
      toastManager.add({
        type: "error",
        title: "Could not turn offers back on",
        description: "Nothing changed. Try again.",
      });
    return null;
  };
}
