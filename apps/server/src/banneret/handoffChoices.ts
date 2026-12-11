// Banneret Hub: which destinations on another machine keep a thread in its workspace. The picker lists
// only these, and the sender's check (`handoffGuard.ts`) refuses the others by the same rules.
import {
  HANDOFF_NO_PROJECT,
  handoffNewProjectName,
  type BanneretWorkspace,
  type EnvironmentId,
  type RepositoryIdentity,
  type ThreadHandoffOption,
} from "@t3tools/contracts";

import { ownerOf, ownersByKey } from "./relay/Facts.ts";

/** The thread's workspace; none for a Default thread. */
type Owner = Pick<BanneretWorkspace, "id" | "kind" | "name"> | null | undefined;

/** No project keeps every workspace's thread but a Solo one's, which only a project there can keep. */
export const noProjectKeeps = (owner: Owner) => owner?.kind !== "solo";

/** A project made there belongs to no workspace, so only a Default thread can go into one. */
export const newProjectKeeps = (owner: Owner) => !owner;

export const projectKeeps = (
  owners: ReturnType<typeof ownersByKey>,
  owner: Owner,
  environmentId: EnvironmentId,
  project: Parameters<typeof ownerOf>[1],
) => (ownerOf(owners, project, environmentId)?.id ?? null) === (owner?.id ?? null);

/** A machine's destination list less what the move would be refused for. */
export const offeredDestinations = (
  option: ThreadHandoffOption,
  owners: ReturnType<typeof ownersByKey>,
  owner: Owner,
  repositoryIdentity: RepositoryIdentity | null,
): ThreadHandoffOption => {
  const listed = option.projectChoices;
  if (listed === undefined) return option;
  const projectChoices = listed.filter(({ id, workspaceRoot }) => {
    if (id === HANDOFF_NO_PROJECT) return noProjectKeeps(owner);
    if (handoffNewProjectName(id) !== null) return newProjectKeeps(owner);
    return projectKeeps(owners, owner, option.environmentId, {
      id,
      workspaceRoot: workspaceRoot ?? "",
      repositoryIdentity,
    });
  });
  // A Default thread may also go to a project only the app knows there, unless some were left out.
  if (!owner && projectChoices.length === listed.length) return option;
  const narrowed = { ...option, projectChoices, projectChoicesComplete: true };
  if (projectChoices.length > 0) return narrowed;
  return {
    ...narrowed,
    projectSelectionRequired: false,
    reason: owner
      ? `None of the projects there is in ${owner.name}. Add one to that workspace first.`
      : "Every project there for this thread belongs to another workspace.",
  };
};
