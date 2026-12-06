// Banneret Hub: after an update, once, tells a person who has paired devices that are not confirmed yet
// that they can't approve or change settings, with a way to the list. It asks the machine; nothing is kept
// on a server.
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { useAccessEnvironment } from "../components/settings/useAccessEnvironment";
import { askDevices } from "./PairedDevices";

export const UNCONFIRMED_NOTICE_KEY = "banneret.unconfirmedDevicesNotice.v1";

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
        if (!current || seen()) return;
        if (states === null || states.unconfirmed === 0) continue;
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
        return;
      }
    })();
    return () => {
      current = false;
    };
  }, [key, navigate]);
  return null;
}
