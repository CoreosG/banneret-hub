// Banneret Hub: the pure parts of the project orchestrator offer.
import type {
  EnvironmentId,
  OrchestratorDesignations,
  ProjectId,
  ProjectOrchestratorList,
  ProjectOrchestratorOffer,
} from "@t3tools/contracts";

import { relayKey } from "./enrolmentStore";

/** The relays (Personal is one) where a machine has a main orchestrator: only those can offer. */
export function relaysWithMain(
  byRelay: Readonly<Record<string, OrchestratorDesignations>>,
  environmentId: EnvironmentId,
) {
  const prefix = relayKey({ environmentId, relayOrigin: "" });
  return Object.entries(byRelay)
    .filter(([key, designations]) => key.startsWith(prefix) && designations.main !== null)
    .map(([key]) => key.slice(prefix.length));
}

/** The workspaces with a main orchestrator on each machine the project is on. */
export function mainOrchestratorPlaces(
  byRelay: Readonly<Record<string, OrchestratorDesignations>>,
  members: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ProjectId }>,
) {
  return members.flatMap((member) =>
    relaysWithMain(byRelay, member.environmentId).map((relayOrigin) => ({
      environmentId: member.environmentId,
      relayOrigin,
      projectId: member.id,
    })),
  );
}

/** What an answered card shrinks to. */
export const offerAnswer = (status: Exclude<ProjectOrchestratorOffer["status"], "open">) =>
  status === "designated" ? "created" : status === "not_now" ? "notNow" : "never";

/**
 * The demote suggestions to show: one for each project orchestrator the machine found quiet, with why.
 * `ago` words the time of its last report.
 */
export const demoteSuggestions = (
  orchestrators: ProjectOrchestratorList["orchestrators"],
  ago: (at: string) => string,
) =>
  orchestrators
    .filter((row) => row.suggestDemote)
    .map((row) => ({
      project: row.project,
      projectName: row.projectName,
      reasons: [
        "No agents running",
        row.lastReportAt === null ? "No report yet" : `Last report ${ago(row.lastReportAt)}`,
      ],
    }));
