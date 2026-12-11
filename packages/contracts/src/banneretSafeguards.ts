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

/**
 * A built-in tool name (the Hub's own or one it inherits, such as `t3_mcp_server_update`),
 * `mcp:<server>` or `mcp:<server>/<tool>`. The relay checks the same shapes.
 */
export const banneretSafeguardToolKey =
  /^([a-z][a-z0-9_]{0,79}|mcp:[a-z0-9][a-z0-9_-]{0,63}(\/[A-Za-z0-9_.-]{1,128})?)$/;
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

/**
 * How an MCP server's call reaches the Hub. `upstream`: one of the member's own servers, through T3's
 * MCP gateway. `plugin`: through the Hub's plugin proxy, a company's server or a plugin.
 */
export type SafeguardServerSurface = "upstream" | "plugin";

/**
 * A tool as an agent calls it: one of the Hub's own, or an MCP server's. `server` and `tool` are the
 * server's configured name and the bare MCP tool name, never a provider's prefixed form.
 */
export type SafeguardedTool =
  | { readonly tool: string; readonly server?: undefined }
  | { readonly tool: string; readonly server: string; readonly surface: SafeguardServerSurface };

/**
 * The names the list may know a server by. The `co-` prefix is the company's: its server runs as
 * `co-<id>` behind the plugin proxy and is listed as `mcp:<id>`. A member's own server called
 * `co-<id>` is not that one, though at its address it still asks.
 */
export function safeguardServerNames(
  server: string,
  surface: SafeguardServerSurface,
): ReadonlyArray<string> {
  const name = server.toLowerCase();
  return surface === "plugin" && name.startsWith("co-") ? [name.slice(3), name] : [name];
}

/**
 * The list key of an MCP server, or of one of its tools, as every gate matches a call. Null when it
 * cannot be one: a tool whose name holds a `/` is covered only by its server's key.
 */
export function safeguardMcpKey(server: string, tool?: string): string | null {
  const key = `mcp:${server.toLowerCase()}${tool === undefined ? "" : `/${tool}`}`;
  return banneretSafeguardToolKey.test(key) ? key : null;
}

const toolValue = (tools: BanneretSafeguardTools, keys: ReadonlyArray<string | null>) => {
  const key = keys.find((candidate) => candidate !== null && Object.hasOwn(tools, candidate));
  return key == null ? undefined : tools[key];
};

/**
 * Whether the list holds this call. For each name a server goes by, the most specific key wins; the
 * call asks when any of them says so. A tool no key matches runs on its own. `otherNames` are the
 * names listed for the same server address.
 */
export function safeguardAsksFirst(
  tools: BanneretSafeguardTools,
  called: SafeguardedTool,
  otherNames: ReadonlyArray<string> = [],
): boolean {
  const { tool } = called;
  if (called.server === undefined) return toolValue(tools, [tool]) === "ask";
  return [...safeguardServerNames(called.server, called.surface), ...otherNames].some(
    (name) => toolValue(tools, [safeguardMcpKey(name, tool), safeguardMcpKey(name)]) === "ask",
  );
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
