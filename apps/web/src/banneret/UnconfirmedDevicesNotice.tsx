// Banneret Hub: after an update, once, tells a person who has paired devices that are not confirmed yet
// that they can't approve or change settings, with a way to the list. It asks the machine; nothing is kept
// on a server.
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { usePrimaryEnvironmentId } from "../state/environments";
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
  const environmentId = usePrimaryEnvironmentId();
  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the machine once whether any paired device waits
  useEffect(() => {
    if (environmentId === null || seen()) return;
    let current = true;
    void askDevices(environmentId, { action: "list" }).then((states) => {
      if (!current || states === null || seen()) return;
      if (!states.devices.some((device) => device.confirmable)) return;
      markSeen();
      const id = toastManager.add({
        type: "warning",
        title: "Some paired devices aren't confirmed",
        description: "Until you confirm them, they can't approve or change settings.",
        actionProps: {
          children: "Review devices",
          onClick: () => {
            toastManager.close(id);
            void navigate({ to: "/settings/access", hash: "paired-devices-to-confirm" });
          },
        },
      });
    });
    return () => {
      current = false;
    };
  }, [environmentId, navigate]);
  return null;
}
