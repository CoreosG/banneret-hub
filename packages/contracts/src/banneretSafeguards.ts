/**
 * Safeguards a company turns on per role (docs/hub/map/safety.md#safeguards). The role stores them
 * (`GET /roles`, `PUT /roles/{id}`); each member reads their own role's, filled in, from
 * `workflow.safeguards` in the enrolled capabilities.
 */
import * as Schema from "effect/Schema";

/** `ask`: a call waits for the owner's card. `auto`: it runs on its own. */
export const BanneretSafeguardToolValue = Schema.Literals(["ask", "auto"]);
export type BanneretSafeguardToolValue = typeof BanneretSafeguardToolValue.Type;

export const BanneretSafeguardExpiryMinutes = Schema.Literals([2, 5, 10, 30]);
export type BanneretSafeguardExpiryMinutes = typeof BanneretSafeguardExpiryMinutes.Type;
export const defaultSafeguardExpiryMinutes: BanneretSafeguardExpiryMinutes = 10;

/** A built-in tool name, `mcp:<server>` or `mcp:<server>/<tool>`. */
export const banneretSafeguardToolKey =
  /^(banneret_[a-z0-9_]{1,64}|mcp:[a-z0-9][a-z0-9_-]{0,63}(\/[A-Za-z0-9_.-]{1,128})?)$/;
export const maxSafeguardTools = 256;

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
