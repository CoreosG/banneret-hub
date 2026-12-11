// Banneret Hub: what the Orchestrator surface remembers on this device: for each person the inner tab
// and the folded sections, and for each orchestrator thread whether its Needs you strip is folded.
// Nothing goes to a relay. The panel's width is the right panel's own.
import type { ScopedProjectRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";

export const SURFACE_TABS = ["work", "memory", "setup"] as const;
export type SurfaceTab = (typeof SURFACE_TABS)[number];

interface Remembered {
  readonly tab: SurfaceTab;
  readonly folded: ReadonlyArray<string>;
}
const FRESH: Remembered = { tab: "work", folded: [] };

interface SurfaceStateStore {
  readonly byPerson: Readonly<Record<string, Remembered>>;
  readonly openingProjects: Readonly<Record<string, ScopedProjectRef | null>>;
  /** Scoped keys of the threads whose Needs you strip is folded. A strip starts open. */
  readonly foldedStrips: ReadonlyArray<string>;
  readonly toggleStrip: (threadKey: string) => void;
  readonly setOpeningProject: (key: string, project: ScopedProjectRef | null) => void;
  readonly setTab: (key: string, tab: SurfaceTab) => void;
  readonly toggleFolded: (key: string, section: string) => void;
}

/** One person in one workspace: the relay origin (empty for Personal) and the signed-in login. */
export const personKey = (relayOrigin: string, login: string | undefined) =>
  `${relayOrigin || "personal"}\u0000${login?.toLowerCase() ?? ""}`;

export const useSurfaceState = create<SurfaceStateStore>()(
  persist(
    (set) => ({
      byPerson: {},
      openingProjects: {},
      foldedStrips: [],
      toggleStrip: (key) =>
        set((s) => ({
          foldedStrips: s.foldedStrips.includes(key)
            ? s.foldedStrips.filter((x) => x !== key)
            : [...s.foldedStrips, key],
        })),
      setOpeningProject: (key, project) =>
        set((s) => ({ openingProjects: { ...s.openingProjects, [key]: project } })),
      setTab: (key, tab) =>
        set((s) => ({
          byPerson: { ...s.byPerson, [key]: { ...(s.byPerson[key] ?? FRESH), tab } },
        })),
      toggleFolded: (key, section) =>
        set((s) => {
          const was = s.byPerson[key] ?? FRESH;
          const folded = was.folded.includes(section)
            ? was.folded.filter((x) => x !== section)
            : [...was.folded, section];
          return { byPerson: { ...s.byPerson, [key]: { ...was, folded } } };
        }),
    }),
    {
      name: "banneret:orchestrator-surface",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (s) => ({ byPerson: s.byPerson, foldedStrips: s.foldedStrips }),
    },
  ),
);

export function useRemembered(key: string): Remembered {
  const tab = useSurfaceState((s) => s.byPerson[key]?.tab ?? FRESH.tab);
  const folded = useSurfaceState((s) => s.byPerson[key]?.folded ?? FRESH.folded);
  return { tab: SURFACE_TABS.includes(tab) ? tab : "work", folded };
}

export const useStripFolded = (threadKey: string) =>
  useSurfaceState((s) => s.foldedStrips.includes(threadKey));

/** Plain calls for components, which must not hold the store hook as a value. */
export const toggleStrip = (threadKey: string) => useSurfaceState.getState().toggleStrip(threadKey);
export const setSurfaceTab = (key: string, tab: SurfaceTab) =>
  useSurfaceState.getState().setTab(key, tab);
export const toggleSurfaceFolded = (key: string, section: string) =>
  useSurfaceState.getState().toggleFolded(key, section);
