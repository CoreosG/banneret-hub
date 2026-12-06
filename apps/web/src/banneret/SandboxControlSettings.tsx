import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_WS_METHODS,
  poolControlModes,
  type EnvironmentId,
  type PoolControlMode,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../components/ui/select";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentSessionId } from "../state/session";
import { askDevices } from "./PairedDevices";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Sandbox control mode",
  tag: BANNERET_RELAY_WS_METHODS.sandboxControl,
});

export const sandboxControlLabel = {
  inside: "Inside sandbox",
  outside: "From this machine",
} as const;

export function useSandboxControlPerson(environmentId: EnvironmentId | null, enabled: boolean) {
  const sessionId = useEnvironmentSessionId(environmentId);
  const [verified, setVerified] = useState<{ environmentId: EnvironmentId; sessionId: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read verification for the active server session
  useEffect(() => {
    if (!enabled || environmentId === null || sessionId === null) return;
    let live = true;
    void askDevices(environmentId, { action: "list" }).then(
      (result) => {
        if (live) setVerified(result?.canConfirm ? { environmentId, sessionId } : undefined);
      },
      () => {
        if (live) setVerified(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, environmentId, sessionId]);
  return enabled && verified?.environmentId === environmentId && verified?.sessionId === sessionId;
}

export function useSandboxControlDefault(environmentId: EnvironmentId, enabled = true) {
  const [mode, setMode] = useState<PoolControlMode>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the server's preference for this machine
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void runAtomCommand(appAtomRegistry, command, { environmentId, input: { kind: "read" } }).then(
      (result) => {
        if (live && result._tag === "Success") setMode(result.value);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [enabled, environmentId]);
  return [mode, setMode] as const;
}

export function SandboxControlSelect(props: {
  readonly label: string;
  readonly describedBy?: string;
  readonly mode: PoolControlMode | undefined;
  readonly offered: readonly PoolControlMode[];
  readonly disabled?: boolean;
  readonly onChange: (mode: PoolControlMode) => void;
}) {
  return (
    <Select
      value={props.mode ?? null}
      disabled={props.disabled ?? false}
      onValueChange={(value) => {
        if (value === "inside" || value === "outside") props.onChange(value);
      }}
    >
      <SelectTrigger
        size="sm"
        className="w-auto max-w-full"
        aria-label={props.label}
        aria-describedby={props.describedBy}
      >
        {props.mode ? sandboxControlLabel[props.mode] : "Unavailable"}
      </SelectTrigger>
      <SelectPopup>
        {props.offered.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {sandboxControlLabel[mode]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function SandboxControlSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const writable = useAtomValue(command.permissionAtom(environmentId));
  const [mode, setMode] = useSandboxControlDefault(environmentId, writable);
  const verified = useSandboxControlPerson(environmentId, writable);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState(false);

  async function save(control: PoolControlMode) {
    setSaving(true);
    try {
      const result = await runAtomCommand(appAtomRegistry, command, {
        environmentId,
        input: { kind: "set", control },
      });
      setProblem(result._tag !== "Success");
      if (result._tag === "Success") setMode(result.value);
    } catch {
      setProblem(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title="Sandboxes">
      <SettingsRow
        title="Default sandbox control mode"
        description="Applies to new sandbox bookings from this machine."
        control={
          verified ? (
            <SandboxControlSelect
              label="Default sandbox control mode"
              mode={mode}
              offered={poolControlModes}
              disabled={!mode || saving}
              onChange={(control) => void save(control)}
            />
          ) : (
            <span className="text-sm">{mode ? sandboxControlLabel[mode] : "Unavailable"}</span>
          )
        }
      />
      <SettingsRow
        title="Providers that support outside control"
        control={<span className="text-sm">Claude</span>}
      />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          Could not save the sandbox control mode.
        </p>
      )}
    </SettingsSection>
  );
}
