// Banneret Hub: the web side of the project orchestrator offer. One list per workspace, read from the
// machine again every 20 seconds while a view shows it, and after every answer.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD,
  type EnvironmentId,
  type ProjectId,
  type ProjectOrchestratorList,
  type ProjectOrchestratorRequest,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:project-orchestrators",
  tag: BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD,
});

const SEP = "\u0000";

export const projectOffersKey = (environmentId: EnvironmentId, workspaceId: string) =>
  `${environmentId}${SEP}${workspaceId}`;

/** The projects with offers off, as the last reply had them: a menu cannot wait for one. */
const neverFor = new Map<string, ReadonlyArray<ProjectId>>();
export const offersAreOff = (
  environmentId: EnvironmentId,
  workspaceId: string,
  project: ProjectId,
) => neverFor.get(projectOffersKey(environmentId, workspaceId))?.includes(project) ?? false;

/** The machine's list after the request, or null when it refused or could not be reached. */
export async function askProjectOrchestrators(
  environmentId: EnvironmentId,
  input: ProjectOrchestratorRequest,
): Promise<ProjectOrchestratorList | null> {
  const reply = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input },
    // A read that fails is silent; a refused answer is said on the card.
    { reportFailure: false, reportDefect: false },
  );
  if (reply._tag !== "Success") return null;
  neverFor.set(projectOffersKey(environmentId, input.workspaceId), reply.value.neverFor);
  return reply.value;
}

export const projectOffersAtom = Atom.family((key: string) => {
  const [environmentId, workspaceId] = key.split(SEP) as [EnvironmentId, string];
  return Atom.make(
    Effect.promise(() =>
      askProjectOrchestrators(environmentId, { kind: "list", workspaceId }),
    ).pipe(
      // A failed read keeps what is shown; the next one retries.
      Effect.flatMap(Effect.fromNullishOr),
    ),
  ).pipe(Atom.withRefresh("20 seconds"), Atom.withLabel(`banneret:project-offers:${workspaceId}`));
});

export const shownProjectOffers = <E>(
  result: AsyncResult.AsyncResult<ProjectOrchestratorList, E>,
): ProjectOrchestratorList | null => Option.getOrNull(AsyncResult.value(result));

/** The person's answer. False when the machine refused it, and then nothing changed. */
export async function answerProjectOffer(
  environmentId: EnvironmentId,
  input: Exclude<ProjectOrchestratorRequest, { kind: "list" }>,
): Promise<boolean> {
  const done = (await askProjectOrchestrators(environmentId, input)) !== null;
  appAtomRegistry.refresh(projectOffersAtom(projectOffersKey(environmentId, input.workspaceId)));
  return done;
}

/** "Offer a project orchestrator again", from a menu: turns offers back on in each place. */
export async function offerAgain(
  places: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly workspaceId: string;
    readonly projectId: ProjectId;
  }>,
) {
  const done = await Promise.all(
    places.map(({ environmentId, workspaceId, projectId }) =>
      answerProjectOffer(environmentId, { kind: "offersOn", workspaceId, projectId }),
    ),
  );
  if (done.includes(false))
    toastManager.add({
      type: "error",
      title: "Could not turn offers back on",
      description: "Nothing changed. Try again.",
    });
}
