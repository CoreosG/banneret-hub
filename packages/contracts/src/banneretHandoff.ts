import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The company workspace a moved thread belongs to on the sender. Absent is null: the person's own. */
export const HandoffSourceFields = {
  workspaceId: Schema.optional(
    Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  ),
};
