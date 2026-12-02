// Banneret Hub: which setup card is open. The card is a view of two things the server holds, the
// designation and the person's answer (`choice`), and of the values the person is editing. Opening
// it records nothing: only its buttons do.
import type { ProjectId } from "@t3tools/contracts";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import type { RelayTarget } from "./enrolmentStore";
import type { Scope } from "./threadMenu";

export type SetupCard =
  | {
      /** First setup: no main orchestrator is set. */
      readonly kind: "setup";
      readonly scope: Scope;
      /** The picker for a project's orchestrator opens here instead of the main's. */
      readonly project?: { readonly id: ProjectId; readonly title: string };
    }
  /** The main orchestrator's own setup, reopened from its thread menu. */
  | { readonly kind: "edit"; readonly scope: Scope };

export const useSetupCard = create<{ card: SetupCard | null }>(() => ({ card: null }));

export const openSetupCard = (card: SetupCard) => useSetupCard.setState({ card });
export const closeSetupCard = () => useSetupCard.setState({ card: null });

// Toasts are raised from stores, which have no card to open. The mounted card host lends its opener.
let openFor: ((target: RelayTarget) => void) | null = null;
export const lendSetupOpener = (open: typeof openFor) => {
  openFor = open;
};

/** "Taken. No orchestrator to send it to." with the way to set one up. */
export function showNoOrchestratorToast(target: RelayTarget) {
  const id = toastManager.add({
    type: "info",
    title: "Taken. No orchestrator to send it to.",
    actionProps: {
      children: "Set up orchestrator",
      onClick: () => {
        toastManager.close(id);
        openFor?.(target);
      },
    },
  });
}
