// Banneret Hub: the toast for a thread the machine has no model to start, and its way to Settings.
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";

// Toasts are raised from stores, which have no router. The mounted app lends its own.
let openModelSettings: ((environmentId: EnvironmentId) => void) | null = null;

export function NoModelNavigation() {
  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a registry entry held until unmount: lends the router to toasts
  useEffect(() => {
    openModelSettings = (environmentId) =>
      void navigate({
        to: "/settings/threads",
        // Every axis is named, so the settings scope kept from an earlier visit cannot win.
        search: { project: undefined, machine: environmentId, checkout: undefined },
        hash: "default-model",
      });
    return () => {
      openModelSettings = null;
    };
  }, [navigate]);
  return null;
}

/** Opens Settings, Threads, Model for a machine. */
export const showModelSettings = (environmentId: EnvironmentId) =>
  openModelSettings?.(environmentId);

export function showNoModelToast(environmentId: EnvironmentId) {
  const id = toastManager.add({
    type: "error",
    title: "No model is available on this machine.",
    actionProps: {
      children: "Choose a model",
      onClick: () => {
        toastManager.close(id);
        openModelSettings?.(environmentId);
      },
    },
  });
}
