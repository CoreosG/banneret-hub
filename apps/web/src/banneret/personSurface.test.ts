import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  migratePersistedRightPanelState,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { decodePersonSurface, personSurface, personTabTitle } from "./personSurface";

const where = { environmentId: "local", relayOrigin: "https://relay.example.com" };
const ref = scopeThreadRef(EnvironmentId.make("team-panel"), ThreadId.make("team-panel"));

const thread = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-A"));

// What the release before this one saved for a thread's panel: a task and the ports tab.
const PREVIOUS_RELEASE = {
  byThreadKey: {
    [scopedThreadKey(thread)]: {
      isOpen: true,
      activeSurfaceId: "task:local:https%3A%2F%2Frelay.example.com:t_1",
      surfaces: [
        { id: "ports", kind: "ports" },
        {
          id: "task:local:https%3A%2F%2Frelay.example.com:t_1",
          kind: "task",
          environmentId: "local",
          relayOrigin: "https://relay.example.com",
          task: {
            id: "t_1",
            title: "Guild invites",
            ref: {
              tracker: "github",
              host: "github.com",
              scope: "o/r",
              key: "42",
              url: "https://github.com/o/r/issues/42",
            },
          },
        },
      ],
    },
  },
  threadPanelVisibilityByThreadKey: {},
};

it("loads the previous release's saved panels unchanged", () => {
  const migrated = migratePersistedRightPanelState(structuredClone(PREVIOUS_RELEASE));
  expect(migrated.byThreadKey).toEqual(PREVIOUS_RELEASE.byThreadKey);
});

it("saves a person tab and loads it again, and a saved copy that is not one decodes to nothing", () => {
  const surface = personSurface(where, { id: "p_ada", name: "Ada Example" });
  const saved = JSON.parse(
    JSON.stringify({
      byThreadKey: {
        [scopedThreadKey(ref)]: { isOpen: true, activeSurfaceId: surface.id, surfaces: [surface] },
      },
      threadPanelVisibilityByThreadKey: {},
    }),
  );
  const migrated = migratePersistedRightPanelState(saved);
  const [loaded] = Object.values(migrated.byThreadKey)[0]!.surfaces;
  expect(decodePersonSurface(loaded)).toEqual(surface);
  expect(personTabTitle(loaded)).toBe("Ada Example");
  for (const broken of [null, {}, { ...surface, personId: "" }, { ...surface, name: 3 }])
    expect(decodePersonSurface(broken)).toBeNull();
  expect(personTabTitle({ ...surface, personId: "" })).toBe("Person");
});

it("opens one person at a time as the Team page does, and closing leaves no tab", () => {
  const store = useRightPanelStore.getState();
  store.closeAllSurfaces(ref);
  const ada = personSurface(where, { id: "p_ada", name: "Ada Example" });
  const bo = personSurface(where, { id: "p_bo", name: "Bo Example" });
  store.openBanneretPanel(ref, ada);
  store.closeAllSurfaces(ref);
  store.openBanneretPanel(ref, bo);
  const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  expect(state).toMatchObject({ isOpen: true, activeSurfaceId: bo.id });
  expect(state.surfaces).toEqual([bo]);
  store.closeAllSurfaces(ref);
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces,
  ).toEqual([]);
});
