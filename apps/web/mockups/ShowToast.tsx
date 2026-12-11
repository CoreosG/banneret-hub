import { useEffect, useEffectEvent } from "react";

import { toastManager } from "~/components/ui/toast";

/** Raises a toast for as long as the state is on screen. */
export function ShowToast({ toast }: { readonly toast: Parameters<typeof toastManager.add>[0] }) {
  // Scenes build the object afresh on every render; the state raises it once.
  const raise = useEffectEvent(() => toastManager.add(toast));
  useEffect(() => {
    const id = raise();
    return () => toastManager.close(id);
  }, []);
  return null;
}
