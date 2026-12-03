// The built-in profile data, with no validator: the Hub server bundles this file, and its
// single executable cannot load zod. The conformance tests check this data against the schema.
import claudeAgent from "./profiles/claudeAgent.json" with { type: "json" };
import codex from "./profiles/codex.json" with { type: "json" };
import cursor from "./profiles/cursor.json" with { type: "json" };
import type { ProviderProfile } from "./schema.ts";

// JSON imports widen literals. The profile checker validates this data.
export const builtInProfileData = [
  claudeAgent,
  codex,
  cursor,
] as unknown as ReadonlyArray<ProviderProfile>;
