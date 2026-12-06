// Banneret Hub: the Team page's person panel. A `person` tab of RightPanelTabs, set up as the Issues
// page sets up its shared panel (one fixed sentinel ref, every add control off). Docked beside the page
// above the right panel's own breakpoint, a sheet below it. One person at a time: choosing another
// replaces the tab.
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useState, type ReactNode } from "react";
import { ChatRightPanel } from "../../components/chat/ChatRightPanel";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { useRightPanelStore, type RightPanelSurface } from "../../rightPanelStore";
import { primaryServerKeybindingsAtom } from "../../state/server";
import type { RelayTarget } from "../enrolmentStore";
import { decodePersonSurface, personSurface } from "../personSurface";
import { personName } from "./office/rooms";
import type { Person } from "./office/layout";

const TEAM_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("team-panel"),
  ThreadId.make("team-panel"),
);
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_RECORD = {} as const;
const EMPTY_MAP = new Map<string, string>();

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

/**
 * The panel's state, and `aside`, which wraps the person's body in the panel. A tab whose person is gone
 * from the team, or belongs to another company, is not shown.
 */
export function useTeamDock(args: { target: RelayTarget; people: readonly Person[] }) {
  const { target, people } = args;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const narrow = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const { durationMs } = usePanelAnimationSettings();
  const [layout, setLayout] = useState<HTMLElement | null>(null);
  const state = useRightPanelStore((s) => s.byThreadKey[scopedThreadKey(TEAM_PANEL_REF)]);
  const surfaces = state?.surfaces ?? [];
  const active = surfaces.find((s) => s.id === state?.activeSurfaceId) ?? null;
  const surface = decodePersonSurface(active);
  const person =
    surface &&
    surface.environmentId === target.environmentId &&
    surface.relayOrigin === target.relayOrigin
      ? people.find((p) => p.id === surface.personId)
      : undefined;
  const open = !!person && state?.isOpen === true;
  const store = useRightPanelStore.getState;
  // Closing from inside the panel unmounts the focused control, so focus goes back to the person's label
  // (Office) or row (List) once the panel is gone.
  const close = () => {
    const id = person?.id;
    store().closeAllSurfaces(TEAM_PANEL_REF);
    if (id)
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-person-target="${CSS.escape(id)}"]`)
          ?.focus({ preventScroll: true }),
      );
  };
  const select = (next: Person) => {
    store().closeAllSurfaces(TEAM_PANEL_REF);
    store().openBanneretPanel(
      TEAM_PANEL_REF,
      personSurface(target, { id: next.id, name: personName(next) }),
    );
  };
  const tabs = {
    open,
    keybindings,
    getShortcutContext,
    surfaces: surface ? [active as RightPanelSurface] : [],
    environmentId: null,
    activeSurfaceId: active?.id ?? null,
    pendingSurfaceIds: EMPTY_SET,
    previewSessions: EMPTY_RECORD,
    desktopByTabId: EMPTY_RECORD,
    terminalLabelsById: EMPTY_MAP,
    onActivate: () => undefined,
    onCloseSurface: close,
    onCloseSelectedSurfaces: close,
    onCloseOtherSurfaces: () => undefined,
    onCloseSurfacesToRight: () => undefined,
    onCloseAllSurfaces: close,
    onCopyFilePath: () => undefined,
    onAddBrowser: () => undefined,
    onAddBrowserInProfile: () => undefined,
    onAddTerminal: () => undefined,
    onAddDiff: () => undefined,
    onAddFiles: () => undefined,
    onAddPullRequest: () => undefined,
    onAddPullRequests: () => undefined,
    onAddDevice: () => undefined,
    browserAvailable: false,
    terminalAvailable: false,
    diffAvailable: false,
    filesAvailable: false,
    pullRequestAvailable: false,
    pullRequestsAvailable: false,
    deviceAvailable: false,
  } as const;
  const aside = (body: ReactNode) => (
    <div
      ref={setLayout as never}
      className="contents"
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <ChatRightPanel
        {...tabs}
        sheet={narrow}
        maximized={false}
        workspaceLayoutElement={layout}
        widthStorageKey="banneret:team-panel-width"
        sheetAnimationDurationMs={durationMs}
        onCloseSheet={close}
      >
        {body}
      </ChatRightPanel>
    </div>
  );
  return { person: open ? person : undefined, select, close, aside };
}
