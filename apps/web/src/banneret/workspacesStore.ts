// Banneret Hub: workspaces state. Each environment keeps a copy on its server; this client merges
// the copies (newest `updatedAt` wins per workspace), writes every change to each environment, and
// brings an environment that is behind up to date when it loads. The active workspace is this
// device's own choice, so it lives in local storage.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  mergeBanneretWorkspaces,
  type BanneretWorkspace,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds, useEnvironments } from "../state/environments";
import { useEnrolmentStore } from "./enrolmentStore";
import {
  enrolledCopies,
  homeWorkspacesSettled,
  resolveAllWorkspaces,
  resolveJoinedWorkspaces,
  staleOnEnvironment,
  writableOnEnvironment,
  type ActiveWorkspaceId,
  type EnvironmentWorkspaces,
} from "./workspaces.logic";

const listCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-workspaces:list",
  tag: BANNERET_WORKSPACES_WS_METHODS.list,
});

const putCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-workspaces:put",
  tag: BANNERET_WORKSPACES_WS_METHODS.put,
});

// An environment that never answers must not hold the switcher up.
const RPC_TIMEOUT_MS = 10_000;
const LIST_RETRIES = 3;
/** A machine whose server has no workspaces method: it answers, with no workspaces. */
export const UNSUPPORTED = "unsupported";

const unsupported = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  const message = typeof error === "object" && error !== null && "message" in error;
  return String(message ? error.message : error).includes("Unknown request tag");
};

async function settle<T>(
  run: Promise<{ _tag: string; value?: T; cause?: Cause.Cause<unknown> }>,
): Promise<T | typeof UNSUPPORTED | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RPC_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([run.catch(() => null), timeout]);
    if (result === null) return null;
    if (result._tag === "Success") return result.value as T;
    return result.cause && unsupported(result.cause) ? UNSUPPORTED : null;
  } finally {
    clearTimeout(timer);
  }
}

type Listed = { readonly workspaces: ReadonlyArray<BanneretWorkspace> };
export const workspacesRpc = {
  /** null when the environment cannot answer in time. */
  list: (environmentId: EnvironmentId) =>
    settle<Listed>(runAtomCommand(appAtomRegistry, listCommand, { environmentId, input: {} })),
  put: async (environmentId: EnvironmentId, workspaces: ReadonlyArray<BanneretWorkspace>) => {
    const stored = await settle<Listed>(
      runAtomCommand(appAtomRegistry, putCommand, { environmentId, input: { workspaces } }),
    );
    return stored === UNSUPPORTED ? null : stored;
  },
};

const ACTIVE_KEY = "banneret:active-workspace";

function readActive(): ActiveWorkspaceId {
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export type WorkspaceDialogState =
  | { readonly kind: "create" }
  | {
      readonly kind: "manage";
      readonly workspaceId: string | null;
      /** Opens the Claude section for a send held on this machine. */
      readonly claudeOn?: EnvironmentId;
    }
  /** The Enterprise setup wizard, optionally for a relay already known (Join again). */
  | {
      readonly kind: "enterprise";
      readonly environmentId?: EnvironmentId;
      readonly origin?: string;
    }
  /** The Machines list and Leave act on one Enterprise workspace's relay. */
  | { readonly kind: "machines"; readonly origin: string }
  | {
      readonly kind: "leave";
      readonly switchAccount?: boolean;
      readonly environmentId?: EnvironmentId;
      readonly origin: string;
    }
  | null;

interface WorkspacesState {
  /** Each environment's last known copy; empty until it first answers. */
  readonly byEnvironment: EnvironmentWorkspaces;
  /** This client's own writes, merged in until every environment has them. */
  readonly local: ReadonlyArray<BanneretWorkspace>;
  readonly activeId: ActiveWorkspaceId;
  readonly dialog: WorkspaceDialogState;
}

export const useWorkspacesStore = create<WorkspacesState>(() => ({
  byEnvironment: {},
  local: [],
  activeId: readActive(),
  dialog: null,
}));

export function setActiveWorkspace(activeId: ActiveWorkspaceId) {
  useWorkspacesStore.setState({ activeId });
  try {
    if (activeId === null) localStorage.removeItem(ACTIVE_KEY);
    else localStorage.setItem(ACTIVE_KEY, activeId);
  } catch {
    // Private windows keep working, just without remembering.
  }
}

export function openWorkspaceDialog(dialog: WorkspaceDialogState) {
  useWorkspacesStore.setState({ dialog });
}

/** Every copy that counts: this client's writes and each environment's enrolled copy. */
function allCopies(state: WorkspacesState) {
  return [
    state.local,
    ...Object.values(enrolledCopies(state.byEnvironment, useEnrolmentStore.getState().views)),
  ];
}

/** Every live entry, merged across environments, including Enterprise ones never joined. */
export function useAllWorkspaces(): BanneretWorkspace[] {
  const byEnvironment = useWorkspacesStore((state) => state.byEnvironment);
  const local = useWorkspacesStore((state) => state.local);
  const views = useEnrolmentStore((state) => state.views);
  const copies = enrolledCopies(byEnvironment, views);
  return resolveAllWorkspaces([local, ...Object.values(copies)], views, copies);
}

/** The workspaces the person is in, merged across environments: what every scope reads. */
export function useWorkspaces(): BanneretWorkspace[] {
  const local = useWorkspacesStore((state) => state.local);
  const byEnvironment = useWorkspacesStore((state) => state.byEnvironment);
  const views = useEnrolmentStore((state) => state.views);
  const copies = enrolledCopies(byEnvironment, views);
  return resolveJoinedWorkspaces([local, ...Object.values(copies)], views, copies);
}

/** {@link useWorkspaces} outside React. */
export function currentWorkspaces(state = useWorkspacesStore.getState()): BanneretWorkspace[] {
  const { views } = useEnrolmentStore.getState();
  const copies = enrolledCopies(state.byEnvironment, views);
  return resolveJoinedWorkspaces([state.local, ...Object.values(copies)], views, copies);
}

/** Whether this environment's workspaces have settled: an answer, or an empty list after a timeout. */
export function useWorkspacesLoaded(environmentId: EnvironmentId | null): boolean {
  return useWorkspacesStore((state) =>
    environmentId === null ? false : Object.hasOwn(state.byEnvironment, environmentId),
  );
}

/** Whether every connected environment's workspaces have settled, so the active one is known. */
export function useConnectedWorkspacesLoaded(): boolean {
  const connected = useConnectedEnvironmentIds();
  return useWorkspacesStore((state) =>
    connected.every((id) => Object.hasOwn(state.byEnvironment, id)),
  );
}

/** {@link homeWorkspacesSettled}: what Home waits for before it opens a draft. */
export function useHomeWorkspacesLoaded(): boolean {
  const connected = useConnectedEnvironmentIds();
  const known = useEnvironments().environments.map(({ environmentId }) => environmentId);
  return useWorkspacesStore((state) =>
    homeWorkspacesSettled(connected, state.byEnvironment, known, state.activeId),
  );
}

function storeEnvironmentCopy(
  environmentId: EnvironmentId,
  workspaces: ReadonlyArray<BanneretWorkspace>,
) {
  useWorkspacesStore.setState((state) => ({
    byEnvironment: { ...state.byEnvironment, [environmentId]: workspaces },
  }));
}

/**
 * Reads one environment's copy, then sends it whatever it is missing. A machine without the method
 * has no workspaces. No answer keeps the last copy, or settles on none so its threads still show,
 * and asks again a few times.
 */
export async function loadEnvironmentWorkspaces(
  environmentId: EnvironmentId,
  attempt = 0,
  ready = new Set<EnvironmentId>(),
  connected?: ReadonlySet<EnvironmentId>,
) {
  if (connected && !connected.has(environmentId)) return;
  ready.delete(environmentId);
  const listed = await workspacesRpc.list(environmentId);
  if (connected && !connected.has(environmentId)) return;
  if (listed === null || listed === UNSUPPORTED) {
    if (!Object.hasOwn(useWorkspacesStore.getState().byEnvironment, environmentId))
      storeEnvironmentCopy(environmentId, []);
    if (listed === null && attempt < LIST_RETRIES)
      setTimeout(
        () => void loadEnvironmentWorkspaces(environmentId, attempt + 1, ready, connected),
        RPC_TIMEOUT_MS,
      );
    return;
  }
  storeEnvironmentCopy(environmentId, listed.workspaces);
  // A peer that answered first may lack a newer claim (or release) in this answer.
  // Only revisit successful reads. An empty timeout placeholder could hide a company tombstone.
  ready.add(environmentId);
  const state = useWorkspacesStore.getState();
  const copies = allCopies(state);
  await Promise.all(
    Array.from(ready, async (id) => {
      const copy = state.byEnvironment[id];
      if (!copy) return;
      const stale = staleOnEnvironment(copies, copy);
      if (!stale.length) return;
      const stored = await workspacesRpc.put(id, stale);
      if (stored !== null && useWorkspacesStore.getState().byEnvironment[id] === copy)
        storeEnvironmentCopy(id, stored.workspaces);
    }),
  );
}

/**
 * Records changed workspaces here at once, then on every known environment, except a live company
 * row on a machine that left it ({@link writableOnEnvironment}).
 */
export async function saveWorkspaces(changed: ReadonlyArray<BanneretWorkspace>) {
  useWorkspacesStore.setState((state) => ({
    local: mergeBanneretWorkspaces(state.local, changed),
  }));
  const { byEnvironment } = useWorkspacesStore.getState();
  await Promise.all(
    (Object.entries(byEnvironment) as [EnvironmentId, ReadonlyArray<BanneretWorkspace>][]).map(
      async ([environmentId, copy]) => {
        const rows = writableOnEnvironment(changed, copy);
        if (rows.length === 0) return;
        const stored = await workspacesRpc.put(environmentId, rows);
        if (stored !== null) storeEnvironmentCopy(environmentId, stored.workspaces);
      },
    ),
  );
}
