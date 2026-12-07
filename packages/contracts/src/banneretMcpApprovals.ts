import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { McpServerName } from "./agentTools.ts";

export const mcpAutoMethod = "server.banneretMcpAuto";
export const mcpAutoStatusMethod = "server.banneretMcpAutoStatus";
const StatusInput = Schema.Struct({ server: McpServerName });
const ChangeInput = Schema.Struct({ ...StatusInput.fields, allowAuto: Schema.Boolean });
const Access = Schema.Struct({ allowAuto: Schema.Boolean, canChange: Schema.Boolean });
export type McpAutoInput = typeof StatusInput.Type | typeof ChangeInput.Type;

export const mcpAutoRpc = Rpc.make(mcpAutoMethod, {
  payload: ChangeInput,
  success: Access,
  error: EnvironmentAuthorizationError,
});
export const mcpAutoStatusRpc = Rpc.make(mcpAutoStatusMethod, {
  payload: StatusInput,
  success: Access,
  error: EnvironmentAuthorizationError,
});
