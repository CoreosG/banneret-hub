import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The destination that means the receiving machine's own No project, whose id the sender can't name. */
export const HANDOFF_NO_PROJECT = ProjectId.make("banneret:no-project");

const bounded = (length: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(length));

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
};
