// Banneret Hub: after an update, once, tells a person who has paired devices that are not confirmed yet
// that they can't approve or change settings, with a way to the list. It asks the machine; nothing is kept
// on a server.
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { useAccessEnvironment } from "../components/settings/useAccessEnvironment";
import { askDevices } from "./PairedDevices";
import { FIRST_DEVICE_COMMAND, useFirstDeviceStatus } from "./firstDeviceStatus";
import type { EnvironmentId } from "@t3tools/contracts";
import { settingsScopeEnvironmentLabel } from "../components/settings/settingsScopeAxis";

export const UNCONFIRMED_NOTICE_KEY = "banneret.unconfirmedDevicesNotice.v2";

const seen = () => {
  try {
    return globalThis.localStorage?.getItem(UNCONFIRMED_NOTICE_KEY) === "1";
  } catch {
    return false;
  }
};
const markSeen = () => {
  try {
    globalThis.localStorage?.setItem(UNCONFIRMED_NOTICE_KEY, "1");
  } catch {
    // The notice may show again; nothing else depends on it.
  }
};

const notified = new Set<string>();

function FirstDeviceNotice({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const confirmedAt = useFirstDeviceStatus(environmentId)?.confirmedAt;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- identify an existing bearer pairing on reconnect
  useEffect(() => {
    if (seen()) void askDevices(environmentId, { action: "list" });
  }, [environmentId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- show the server's first-device confirmation notice
  useEffect(() => {
    if (!confirmedAt || Date.now() - confirmedAt > 5 * 60 * 1000) return;
    const event = `${environmentId}:${confirmedAt}`;
    if (notified.has(event)) return;
    notified.add(event);
    toastManager.add({ type: "success", title: `Device confirmed on ${label}` });
  }, [confirmedAt, environmentId, label]);
  return null;
}

export function UnconfirmedDevicesNotice() {
  // The environments Settings → Access manages: the notice looks where that page does, and opens it there.
  const { candidates } = useAccessEnvironment(null);
  const navigate = useNavigate();
  const connected = candidates
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  const key = connected.join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks each machine once whether any paired device waits
  useEffect(() => {
    if (key === "" || seen()) return;
    let current = true;
    void (async () => {
      for (const environmentId of key.split(",") as typeof connected) {
        const states = await askDevices(environmentId, { action: "list" });
        if (!current) return;
        if (seen() || states === null || (states.unconfirmed === 0 && !states.firstDeviceAvailable))
          continue;
        if (states.firstDeviceAvailable) {
          const label =
            candidates.find((candidate) => candidate.environmentId === environmentId)?.label ??
            "this machine";
          markSeen();
          toastManager.add({
            type: "warning",
            title: `No confirmed device on ${label}.`,
            description: `Run \`${FIRST_DEVICE_COMMAND}\` on that machine.`,
            actionProps: {
              children: "Copy command",
              onClick: () => void navigator.clipboard.writeText(FIRST_DEVICE_COMMAND),
            },
          });
          continue;
        }
        markSeen();
        const id = toastManager.add({
          type: "warning",
          title: "Some paired devices aren't confirmed",
          description: "Until you confirm them, they can't approve or change settings.",
          actionProps: {
            children: "Review devices",
            onClick: () => {
              toastManager.close(id);
              void navigate({
                to: "/settings/access",
                // Every axis is named, so the settings scope kept from an earlier visit cannot win.
                search: { project: undefined, machine: environmentId, checkout: undefined },
                hash: "paired-devices-to-confirm",
              });
            },
          },
        });
      }
    })();
    return () => {
      current = false;
    };
  }, [key, navigate, candidates]);
  return connected.map((environmentId) => {
    const environment = candidates.find((candidate) => candidate.environmentId === environmentId);
    return (
      <FirstDeviceNotice
        key={environmentId}
        environmentId={environmentId}
        label={
          environment ? settingsScopeEnvironmentLabel(environment, candidates) : "this machine"
        }
      />
    );
  });
}
