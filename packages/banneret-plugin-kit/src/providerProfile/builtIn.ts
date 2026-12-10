// The built-in profile data, with no validator: the Hub server bundles this file, and its
// single executable cannot load zod. The conformance tests check this data against the schema.
//
// This list is the profile half of the provider integration registry. The other half, what a
// client needs to know, is in contracts/src/banneretProviderIntegration.ts. A test keeps both in step.
import antigravity from "./profiles/antigravity.json" with { type: "json" };
import claudeAgent from "./profiles/claudeAgent.json" with { type: "json" };
import codex from "./profiles/codex.json" with { type: "json" };
import cursor from "./profiles/cursor.json" with { type: "json" };
import opencode from "./profiles/opencode.json" with { type: "json" };
import type { ProviderProfile } from "./schema.ts";

// JSON imports widen literals. The profile checker validates this data.
export const builtInProfileData = [
  claudeAgent,
  codex,
  cursor,
  opencode,
  antigravity,
] as unknown as ReadonlyArray<ProviderProfile>;
