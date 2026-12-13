// Banneret Hub: the workspaces that can hold orchestrators. Default always can; a company
// workspace can once it has a relay. A named Solo workspace cannot.
import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { enterpriseRelayOf, ownerOf, ownersByKey, type FactsProject } from "./relay/Facts.ts";
import * as Workspaces from "./Workspaces.ts";

/** The key under which `orchestrators.json` holds a person's Personal designations. */
export const PERSONAL_KEY = "personal";

export interface DesignationScope {
  readonly key: string;
  readonly name: string;
  /** Absent for Personal. */
  readonly relayOrigin: string | undefined;
  /** Whether a project belongs to this workspace. No project (scratch) is not asked here. */
  readonly contains: (project: FactsProject) => boolean;
}

const scopes = Effect.fn("BanneretOrchestrator.loadScopes")(function* (withSolo: boolean) {
  const { workspaces } = yield* Workspaces.list();
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const owners = ownersByKey(workspaces);
  const personal: DesignationScope = {
    key: PERSONAL_KEY,
    name: DEFAULT_WORKSPACE_LABEL,
    relayOrigin: undefined,
    contains: (project) => ownerOf(owners, project, environmentId) === undefined,
  };
  const companies = workspaces.flatMap((workspace): DesignationScope[] =>
    workspace.deleted || workspace.kind !== "enterprise" || !workspace.relay
      ? []
      : [
          {
            key: workspace.id,
            name: workspace.name,
            relayOrigin: workspace.relay.origin,
            contains: (project) =>
              enterpriseRelayOf({ workspaces, project, environmentId })?.origin ===
              workspace.relay?.origin,
          },
        ],
  );
  if (!withSolo) return [personal, ...companies];
  const solo = workspaces
    .filter((w) => !w.deleted && w.kind === "solo")
    .map((w): DesignationScope => ({
      key: w.id,
      name: w.name,
      relayOrigin: undefined,
      contains: (project) => ownerOf(owners, project, environmentId)?.id === w.id,
    }));
  return [personal, ...companies, ...solo];
});
// Named Solo workspaces can bind an account but cannot designate orchestrators.
export const loadScopes = () => scopes(false);
export const loadUsageScopes = () => scopes(true);
