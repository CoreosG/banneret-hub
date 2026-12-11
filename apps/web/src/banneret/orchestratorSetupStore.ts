// Banneret Hub: which setup card is open. The card is a view of two things the server holds, the
// designation and the person's answer (`choice`), and of the values the person is editing. Opening
// it records nothing: only its buttons do.
import type { ProjectId } from "@t3tools/contracts";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import type { RelayTarget } from "./enrolmentStore";
import type { Scope } from "./threadMenu";

export interface SetupCard {
  readonly kind: "setup";
  readonly scope: Scope;
  readonly project?: { readonly id: ProjectId; readonly title: string };
}

export const useSetupCard = create<{ card: SetupCard | null }>(() => ({ card: null }));

export const openSetupCard = (card: SetupCard) => useSetupCard.setState({ card });
export const closeSetupCard = () => useSetupCard.setState({ card: null });

// Toasts are raised from stores, which have no card to open. The mounted card host lends its opener.
let openFor: ((target: RelayTarget) => void) | null = null;
export const lendSetupOpener = (open: typeof openFor) => {
  openFor = open;
};

/** Says there is no orchestrator, with the way to set one up. The default title is for a claimed task. */
export function showNoOrchestratorToast(
  target: RelayTarget,
  title = "Taken. No orchestrator to send it to.",
) {
  const id = toastManager.add({
    type: "info",
    title,
    actionProps: {
      children: "Set up orchestrator",
      onClick: () => {
        toastManager.close(id);
        openFor?.(target);
      },
    },
  });
}
