import "@fontsource-variable/inter";
import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createRoot } from "react-dom/client";

import { AppRoot } from "~/AppRoot";
import { startAppServices } from "~/appInit";
import { toastManager } from "~/components/ui/toast";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { whenLocaleReady } from "~/i18n/runtime";
import { useRightPanelStore } from "~/rightPanelStore";
import { Route as ChatRoute } from "~/routes/_chat";
import { MOCKUP_SCREENS } from "./manifest";
import type { Scene } from "./scene";
import { MACHINE, THREADS } from "./world";

const scenes = import.meta.glob<{ readonly default: Scene }>("./scenes/*.tsx");

/** The fake environment leaves unused requests unanswered, which the app would warn about. */
function muteSlowRequestToast() {
  const add = toastManager.add.bind(toastManager);
  toastManager.add = (toast) =>
    toast.title === "Some requests are slow" ? "mockup-muted" : add(toast);
}

export async function start(screenId: string, requested: string | null) {
  muteSlowRequestToast();
  const screen = MOCKUP_SCREENS.find((entry) => entry.id === screenId);
  const load = scenes[`./scenes/${screenId}.tsx`];
  if (!screen || !load) {
    document.body.textContent = `No mockup "${screenId}". Screens: ${MOCKUP_SCREENS.map((entry) => entry.id).join(", ")}`;
    return;
  }
  const state = requested ?? screen.states[0]![0];
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // The floating details card would cover the pieces the mockups add to a chat.
  for (const thread of Object.values(THREADS))
    useRightPanelStore
      .getState()
      .setThreadPanelOpen(scopeThreadRef(MACHINE, thread.id), "inline", false);
  const { default: scene } = await load();
  await scene.setup?.(state);

  const Layout = ChatRoute.options.component!;
  ChatRoute.update({
    component: function MockupLayout() {
      return (
        <>
          <Layout />
          {scene.Layer && <scene.Layer state={state} />}
          <span data-mockup-mounted hidden />
        </>
      );
    },
  });
  window.history.replaceState(null, "", scene.path(state));
  // Mounted as the browser tests mount it: without StrictMode's double effects, which the
  // composer's editor does not survive.
  const router = startAppServices();
  await router.load();
  await whenLocaleReady();
  createRoot(document.getElementById("root")!).render(<AppRoot router={router} />);
}
