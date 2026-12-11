// Banneret Hub: the pure parts of the project orchestrator offer.
import type {
  EnvironmentId,
  OrchestratorDesignations,
  ProjectId,
  ProjectOrchestratorOffer,
} from "@t3tools/contracts";

import { relayKey } from "./enrolmentStore";

/** The workspaces with a main orchestrator on each machine the project is on: only those can offer. */
export function mainOrchestratorPlaces(
  byRelay: Readonly<Record<string, OrchestratorDesignations>>,
  members: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
) {
  return members.flatMap((member) => {
    const prefix = relayKey({ environmentId: member.environmentId, relayOrigin: "" });
    return Object.entries(byRelay)
      .filter(([key, designations]) => key.startsWith(prefix) && designations.main !== null)
      .map(([key]) => ({
        environmentId: member.environmentId,
        relayOrigin: key.slice(prefix.length),
        projectId: member.id,
      }));
  });
}

/** What an answered card shrinks to. */
export const offerAnswer = (status: Exclude<ProjectOrchestratorOffer["status"], "open">) =>
  status === "designated" ? "created" : status === "not_now" ? "notNow" : "never";
