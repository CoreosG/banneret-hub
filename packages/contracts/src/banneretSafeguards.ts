/**
 * Safeguards a company turns on per role (docs/hub/map/safety.md#safeguards). The role stores them
 * (`GET /roles`, `PUT /roles/{id}`); each member reads their own role's, filled in, from
 * `workflow.safeguards` in the enrolled capabilities.
 */
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** `ask`: a call waits for the owner's card. `auto`: it runs on its own. */
export const BanneretSafeguardToolValue = Schema.Literals(["ask", "auto"]);
export type BanneretSafeguardToolValue = typeof BanneretSafeguardToolValue.Type;

export const BanneretSafeguardExpiryMinutes = Schema.Literals([2, 5, 10, 30]);
export type BanneretSafeguardExpiryMinutes = typeof BanneretSafeguardExpiryMinutes.Type;
export const defaultSafeguardExpiryMinutes: BanneretSafeguardExpiryMinutes = 10;

/** A built-in tool name, `mcp:<server>` or `mcp:<server>/<tool>`. */
const banneretSafeguardToolKey =
  /^(banneret_[a-z0-9_]{1,64}|mcp:[a-z0-9][a-z0-9_-]{0,63}(\/[A-Za-z0-9_.-]{1,128})?)$/;
const maxSafeguardTools = 256;

export const BanneretSafeguardTools = Schema.Record(
  Schema.String,
  BanneretSafeguardToolValue,
).check(
  Schema.makeFilter((tools) => {
    const keys = Object.keys(tools);
    return (
      keys.length <= maxSafeguardTools && keys.every((key) => banneretSafeguardToolKey.test(key))
    );
  }),
);
export type BanneretSafeguardTools = typeof BanneretSafeguardTools.Type;

/** The role field. Every key is optional, and everything absent is off. */
export const BanneretRoleSafeguards = Schema.Struct({
  approvals: Schema.optionalKey(
    Schema.Struct({
      expiryMinutes: Schema.optionalKey(BanneretSafeguardExpiryMinutes),
      tools: Schema.optionalKey(BanneretSafeguardTools),
    }),
  ),
  deviceConfirmation: Schema.optionalKey(Schema.Boolean),
  crossWorkspaceGrants: Schema.optionalKey(Schema.Boolean),
});
export type BanneretRoleSafeguards = typeof BanneretRoleSafeguards.Type;

/** The member's `workflow.safeguards`: their own role's, fully filled in. */
export const BanneretSafeguards = Schema.Struct({
  approvals: Schema.Struct({
    expiryMinutes: BanneretSafeguardExpiryMinutes,
    tools: BanneretSafeguardTools,
  }),
  deviceConfirmation: Schema.Boolean,
  crossWorkspaceGrants: Schema.Boolean,
});
export type BanneretSafeguards = typeof BanneretSafeguards.Type;

/** A tool as an agent calls it. `server` is set for an MCP server's tool, as the Hub lists it. */
export interface SafeguardedTool {
  readonly server?: string | undefined;
  readonly tool: string;
}

/** The most specific key wins; a tool no key matches runs on its own. */
export function safeguardToolValue(
  tools: BanneretSafeguardTools,
  { server, tool }: SafeguardedTool,
): BanneretSafeguardToolValue {
  const keys = server === undefined ? [tool] : [`mcp:${server}/${tool}`, `mcp:${server}`];
  const key = keys.find((candidate) => Object.hasOwn(tools, candidate));
  return key === undefined ? "auto" : tools[key]!;
}

export const safeguardAsksAnything = (safeguards: BanneretSafeguards) =>
  Object.values(safeguards.approvals.tools).includes("ask");

export const safeguardsOn = (safeguards: BanneretSafeguards) =>
  safeguards.deviceConfirmation ||
  safeguards.crossWorkspaceGrants ||
  safeguardAsksAnything(safeguards);

const decodeAdvertised = Schema.decodeUnknownOption(
  Schema.Struct({
    expiresAt: Schema.optionalKey(Schema.String),
    workflow: Schema.Struct({ safeguards: BanneretSafeguards }),
  }),
);

/**
 * `workflow.safeguards` from an enrolled capabilities answer. Undefined when it is absent, malformed
 * or expired: the caller then keeps what it last read, so a bad value never turns anything on.
 */
export function readBanneretSafeguards(
  body: unknown,
  nowMs: number,
): BanneretSafeguards | undefined {
  const decoded = decodeAdvertised(body);
  if (decoded._tag === "None") return undefined;
  const { expiresAt, workflow } = decoded.value;
  if (expiresAt === undefined) return workflow.safeguards;
  const expiry = DateTime.make(expiresAt);
  return Option.isSome(expiry) && DateTime.toEpochMillis(expiry.value) > nowMs
    ? workflow.safeguards
    : undefined;
}
