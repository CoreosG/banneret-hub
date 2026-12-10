import type { EnvironmentId, McpGatewayServer, McpServerConfig } from "@t3tools/contracts";
import { requestGuarded } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { useMessages } from "gt-react";
import { useId, useState } from "react";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { mcpAutoCopy, mcpAutoDescription } from "../i18n/translations/banneret";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";

const queryAuto = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "MCP server Auto setting",
  execute: (input: { readonly server: string }) =>
    requestGuarded("server.banneretMcpAutoStatus", input),
});
const setAuto = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: "server.banneretMcpAuto",
  label: "Change Auto for an MCP server",
});

export function McpAutoControl(props: {
  readonly environmentId: EnvironmentId;
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig | undefined;
  readonly canEdit: boolean;
  readonly lockedReason: string | undefined;
}) {
  return props.canEdit &&
    props.lockedReason === undefined &&
    props.config?.transport.type === "http" ? (
    <McpAutoSwitch environmentId={props.environmentId} server={props.server.name} />
  ) : null;
}

function McpAutoSwitch({
  environmentId,
  server,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: string;
}) {
  const messages = useMessages();
  const state = useEnvironmentQuery(queryAuto({ environmentId, input: { server } }), messages);
  const save = useAtomCommand(setAuto, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const descriptionId = useId();
  if (!state.data?.canChange) return null;
  const [label, confirmation] = mcpAutoCopy();

  const change = async (allowAuto: boolean) => {
    setPending(true);
    const result = await save({ environmentId, input: { server, allowAuto } });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, messages),
      });
    }
    state.refresh();
  };

  return (
    // A full-width line under the server row in the Tools table.
    <label className="flex items-center gap-2 px-4 pb-2 text-sm @min-[42rem]/tools-table:col-span-full">
      <Switch
        aria-label={label}
        aria-describedby={descriptionId}
        checked={state.data.allowAuto}
        disabled={pending}
        onCheckedChange={(on) => void change(on)}
      />
      <span>
        {pending ? confirmation : label}
        <span id={descriptionId} className="text-muted-foreground block text-xs">
          {mcpAutoDescription()}
        </span>
      </span>
    </label>
  );
}
