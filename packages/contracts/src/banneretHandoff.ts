import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The workspace a moved thread belongs to on the sender; null for the person's own. */
export const HandoffSourceFields = {
  workspaceId: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
};
