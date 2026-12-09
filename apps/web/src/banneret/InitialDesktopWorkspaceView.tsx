import { useAtomValue } from "@effect/atom-react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { allReachableShellsLiveAtom, expectsPrimaryEnvironment } from "../state/shell";
import { workspaceRouteForRestart } from "./tabs/workspaceTabsActions";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

const STARTUP_SHELL_WAIT_MS = 5_000;

function RestoreWorkspace({ onSettled }: { readonly onSettled: () => void }) {
  const router = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const connected = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  const shellsReady = useAtomValue(allReachableShellsLiveAtom);
  const workspacesReady = useWorkspacesStore((state) =>
    connected.every((id) => Object.hasOwn(state.byEnvironment, id)),
  );
  const expectsPrimary = expectsPrimaryEnvironment();
  const hasNoEnvironments = isReady && environments.length === 0 && !expectsPrimary;
  const [shellWaitExpired, setShellWaitExpired] = useState(false);
  const shellWaitSettled = shellsReady || hasNoEnvironments || shellWaitExpired;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a slow machine's shell cannot hold the Home view indefinitely
  useEffect(() => {
    if (shellWaitSettled) return;
    const timer = setTimeout(() => setShellWaitExpired(true), STARTUP_SHELL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [shellWaitSettled]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resumes the desktop view on the first Home load
  useEffect(() => {
    if (href !== "/") {
      onSettled();
      return;
    }
    if (!isReady || (expectsPrimary && primary === null) || !shellWaitSettled || !workspacesReady)
      return;
    let active = true;
    const savedId = useWorkspacesStore.getState().activeId;
    const id = effectiveWorkspaceId(savedId, currentWorkspaces());
    const stillAtHome = () =>
      active && router.history.location.href === "/" && router.state.location.href === "/";
    const finish = () => {
      if (active) onSettled();
    };
    void workspaceRouteForRestart(id, { primary, connected })
      .then((route) => {
        if (!stillAtHome() || useWorkspacesStore.getState().activeId !== savedId) return;
        if (effectiveWorkspaceId(savedId, currentWorkspaces()) !== id) return;
        if (route !== null) return router.navigate({ href: route, replace: true });
      })
      .then(finish, finish);
    return () => {
      active = false;
    };
  }, [
    connected,
    expectsPrimary,
    href,
    isReady,
    onSettled,
    primary,
    router,
    shellWaitSettled,
    workspacesReady,
  ]);

  return null;
}

export function InitialDesktopWorkspaceView({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const [restoring, setRestoring] = useState(() => router.history.location.href === "/");
  const settle = useStableCallback(() => setRestoring(false));
  return restoring ? <RestoreWorkspace onSettled={settle} /> : children;
}
