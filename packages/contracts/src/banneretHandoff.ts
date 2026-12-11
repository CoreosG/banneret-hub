import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The destination that means the receiving machine's own No project, whose id the sender can't name. */
export const HANDOFF_NO_PROJECT = ProjectId.make("banneret:no-project");

const NEW_PROJECT = "banneret:new-project:";

/** The destination that means a project the receiving machine makes for the thread, called `name`. */
export const handoffNewProjectId = (name: string) =>
  ProjectId.make(`${NEW_PROJECT}${name.slice(0, 128).trim() || "project"}`);

/** The name such a destination asks for; null for any other project id. */
export const handoffNewProjectName = (projectId: string) =>
  projectId.startsWith(NEW_PROJECT)
    ? projectId.slice(NEW_PROJECT.length).slice(0, 128).trim() || "project"
    : null;

const bounded = (length: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(length));

/**
 * The sending Hub's signed word that a moved Default thread is its project orchestrator, so the role can
 * follow it where there is no relay to ask. The receiver checks it against the key the link proved.
 */
export const HandoffRoleStatement = Schema.Struct({
  claims: bounded(1024),
  signature: bounded(128),
});
export type HandoffRoleStatement = typeof HandoffRoleStatement.Type;

/**
 * What the sending Hub found about a moved thread's owner. `workspaceId` is the company it belongs to,
 * or null when it is the person's own (Default or a Solo workspace). Absent means nobody decided, which
 * a receiver that has a company refuses. A person's own thread in a project also names its folder and
 * repository there, for the receiver to check against its copy of the company claims.
 */
export const HandoffSourceFields = {
  workspaceId: Schema.optional(Schema.NullOr(bounded(128))),
  folder: Schema.optional(bounded(4096)),
  repository: Schema.optional(bounded(2048)),
  defaultProjectRole: Schema.optional(HandoffRoleStatement),
};
