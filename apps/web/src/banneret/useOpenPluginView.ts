import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { workspaceViewAllowed } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { RelayTarget } from "./enrolmentStore";

const viewCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Open workspace plugin",
  tag: "plugins.view",
});

/** Only open the exact view the current Hub still lists for this workspace. */
export function useOpenPluginView({ environmentId, relayOrigin }: RelayTarget, stale: boolean) {
  const active = useRef<(RelayTarget & { pending: boolean }) | null>(null);
  const [error, setError] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending external launch belongs to this connected relay only until it changes or unmounts
  useEffect(() => {
    if (stale) return;
    active.current = { environmentId, relayOrigin, pending: false };
    return () => {
      active.current = null;
    };
  }, [environmentId, relayOrigin, stale]);

  async function open(id: string, url: string) {
    const scope = active.current;
    if (!scope || scope.pending || stale || !workspaceViewAllowed(url)) return;
    scope.pending = true;
    setError(false);
    try {
      const allowed = await runAtomCommand(appAtomRegistry, viewCommand, {
        environmentId: scope.environmentId,
        input: { relayOrigin: scope.relayOrigin, id, url },
      });
      if (active.current !== scope) return;
      const api = readLocalApi();
      if (!api || allowed._tag !== "Success" || allowed.value !== url) {
        setError(true);
        return;
      }
      await api.shell.openExternal(url);
    } catch {
      if (active.current === scope) setError(true);
    } finally {
      scope.pending = false;
    }
  }
  return { open, error };
}
