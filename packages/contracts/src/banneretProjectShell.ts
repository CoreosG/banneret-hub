import * as Schema from "effect/Schema";
import { OrchestrationProjectShell as BaseProjectShell } from "./orchestrationProject.ts";

export const OrchestrationProjectShell = Schema.Struct({
  ...BaseProjectShell.fields,
  legacyScratch: Schema.optional(Schema.Literal(true)),
});
export type OrchestrationProjectShell = typeof OrchestrationProjectShell.Type;
