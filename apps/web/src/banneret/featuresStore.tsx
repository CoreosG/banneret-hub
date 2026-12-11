import { featureSection } from "./featureRows";
import { PolicyRefusedPage } from "./MachinePolicyControls";
import { policyRefusal } from "./machinePolicy.logic";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "../rightPanelStore";
import { readProject, readThreadShell, useProject, useQuietThreadShell } from "../state/entities";
import { openPortsDialog, portsDialogEnvironmentAtom } from "../state/banneretPorts";
import { openTaskDialog, useTaskDialogStore } from "./taskStore";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  banneretFeatureEnabled,
  banneretFeatureValue,
  banneretProjectBoardFeatures,
  BanneretFeature,
  type BanneretFeaturePolicy,
  type BanneretFeatureSettings,
  type BanneretFeatureChoice,
  type ScopedThreadRef,
  EnvironmentId,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { create } from "zustand";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { type RelayTarget, useEnrolmentStore } from "./enrolmentStore";
import { effectiveWorkspaceId, type WorkspaceBinding } from "./workspaces.logic";
import { currentWorkspaces, useWorkspaces } from "./workspacesStore";
import { readScopedWorkspaceChoice, useScopedWorkspaceChoice } from "./workspaceScope";

const watch = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "banneret:features:watch",
  tag: "server.banneretFeaturesWatch",
});

export const setFeatureCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:features:set",
  tag: "server.banneretFeaturesSet",
});

export const useFeatureChoices = create<
  Record<string, ReadonlyArray<BanneretFeatureChoice> | undefined>
>(() => ({}));

export const useFeaturePolicies = create<
  Record<string, Readonly<Record<string, BanneretFeaturePolicy>> | undefined>
>(() => ({}));

export const useFeatureProblems = create<Record<string, string | undefined>>(() => ({}));

export async function saveFeature(environmentId: EnvironmentId, input: BanneretFeatureChoice) {
  const result = await runAtomCommand(appAtomRegistry, setFeatureCommand, { environmentId, input });
  return result._tag === "Success";
}

function enabled(
  choices: ReadonlyArray<BanneretFeatureChoice> | undefined,
  workspaceId: string | null,
  feature: BanneretFeature,
) {
  return banneretFeatureEnabled(
    feature,
    (key) =>
      choices?.find((choice) => choice.workspaceId === workspaceId && choice.feature === key)
        ?.enabled,
  );
}

export { enabled as featureEnabled };

const pageFeatures = new Map<string, BanneretFeature>([
  ["/today", "today"],
  ["/team", "teamOffice"],
  ["/board", "boards"],
  ["/map", "maps"],
  ["/needs", "needsYou"],
  ["/feed", "feed"],
  ["/graveyard", "feed"],
  ["/pool", "sharedMachines"],
  ["/offer-machine", "sharedMachines"],
  ["/chats", "teamChat"],
]);

export function featureForPage(href: string) {
  const path = href.split(/[?#]/, 1)[0];
  if (path?.startsWith("/channels/")) return "teamChat";
  return pageFeatures.get(path ?? "") ?? null;
}

export function useFeaturePages() {
  const machine = usePrimaryEnvironmentId();
  const choices = useFeatureChoices((state) => (machine ? state[machine] : undefined));
  return (href: string, workspaceId: string | null) => {
    if (workspaceId === null && href.split(/[?#]/, 1)[0] === "/pool") return true;
    const feature = featureForPage(href);
    return feature === null || enabled(choices, workspaceId, feature);
  };
}

export function readFeature(
  environmentId: EnvironmentId,
  workspaceId: string | null,
  feature: BanneretFeature,
) {
  return enabled(useFeatureChoices.getState()[environmentId], workspaceId, feature);
}

function waitingForPolicy(
  advertised: BanneretFeaturePolicy | undefined,
  snapshot: BanneretFeaturePolicy | undefined,
) {
  return snapshot === null || (snapshot === undefined && advertised !== undefined);
}

export function readRelayFeature(
  environmentId: EnvironmentId,
  relayOrigin: string,
  feature: BanneretFeature,
) {
  const view = useEnrolmentStore
    .getState()
    .views[environmentId]?.find((view) => view.relayOrigin === relayOrigin);
  return (
    view === undefined ||
    (!waitingForPolicy(
      view.featurePolicy,
      useFeaturePolicies.getState()[environmentId]?.[view.workspaceId],
    ) &&
      readFeature(environmentId, view.workspaceId, feature))
  );
}

export function useFeature(
  environmentId: EnvironmentId | null | undefined,
  workspaceId: string | null,
  feature: BanneretFeature,
) {
  return useFeatureChoices((state) =>
    enabled(environmentId ? state[environmentId] : undefined, workspaceId, feature),
  );
}

export function useRelayFeature(
  environmentId: string | null | undefined,
  origin: string | null | undefined,
  feature: BanneretFeature | readonly BanneretFeature[],
) {
  return useRelayFeatureState(environmentId, origin, feature) === "on";
}

/** Like {@link useRelayFeature}, but tells a feature that is off from a company policy not read yet. */
export function useRelayFeatureState(
  environmentId: string | null | undefined,
  origin: string | null | undefined,
  feature: BanneretFeature | readonly BanneretFeature[],
): "waiting" | "on" | "off" {
  const features = typeof feature === "string" ? [feature] : feature;
  const view = useEnrolmentStore((state) =>
    environmentId
      ? state.views[EnvironmentId.make(environmentId)]?.find((view) => view.relayOrigin === origin)
      : undefined,
  );
  const policy = useFeaturePolicies((state) =>
    environmentId && view ? state[environmentId]?.[view.workspaceId] : undefined,
  );
  return useFeatureChoices((state) =>
    waitingForPolicy(view?.featurePolicy, policy)
      ? "waiting"
      : features.every((feature) =>
            enabled(
              environmentId ? state[environmentId] : undefined,
              view?.workspaceId ?? null,
              feature,
            ),
          )
        ? "on"
        : "off",
  );
}

export function useProjectBoardActions(target: RelayTarget | null | undefined) {
  return useRelayFeature(target?.environmentId, target?.relayOrigin, banneretProjectBoardFeatures);
}

export function useWorkspaceFeatures(
  environmentId: EnvironmentId | null | undefined,
  workspaceId: string | null,
) {
  const choices = useFeatureChoices((state) => (environmentId ? state[environmentId] : undefined));
  return (key: BanneretFeature) => enabled(choices, workspaceId, key);
}

/** {@link useActiveWorkspaceId} outside React, for the caller's binding. */
export function readActiveWorkspaceId(binding: WorkspaceBinding) {
  return effectiveWorkspaceId(readScopedWorkspaceChoice(binding), currentWorkspaces());
}

export function useThreadWorkspaceId(ref: ScopedThreadRef | null, fallback: string | null = null) {
  const thread = useQuietThreadShell(ref);
  const project = useProject(
    ref && thread ? { environmentId: ref.environmentId, projectId: thread.projectId } : null,
  );
  const workspaces = useWorkspaces();
  return project && !isWorkspaceScratch(project)
    ? (workspaceIdForProject(project, workspaces) ?? null)
    : fallback;
}

/** The active workspace, or the one a popped-out thread is bound to. */
export function useActiveWorkspaceId() {
  const workspaces = useWorkspaces();
  const activeId = useScopedWorkspaceChoice();
  return effectiveWorkspaceId(activeId, workspaces);
}

export function useActiveFeature(feature: BanneretFeature) {
  const machine = usePrimaryEnvironmentId();
  return useFeature(machine, useActiveWorkspaceId(), feature);
}

function closeUnavailablePanels(id: EnvironmentId) {
  // The right panel and these dialogs are the main window's.
  const active = readActiveWorkspaceId(undefined);
  if (
    appAtomRegistry.get(portsDialogEnvironmentAtom) === id &&
    !readFeature(id, active, "portsPanel")
  )
    openPortsDialog(null);
  const task = useTaskDialogStore.getState().surface;
  if (task?.environmentId === id && !readRelayFeature(id, task.relayOrigin, "tasksAndLeases"))
    openTaskDialog(null);
  const panels = useRightPanelStore.getState();
  const workspaces = currentWorkspaces();
  for (const [key, panel] of Object.entries(panels.byThreadKey)) {
    const ref = parseScopedThreadKey(key);
    if (!ref) continue;
    for (const surface of panel.surfaces) {
      if (
        surface.kind === "task" &&
        surface.environmentId === id &&
        !readRelayFeature(id, surface.relayOrigin, "tasksAndLeases")
      ) {
        panels.closeSurface(ref, surface.id);
      }
      if (surface.kind !== "ports" || ref.environmentId !== id) continue;
      const thread = readThreadShell(ref);
      const project = thread
        ? readProject({ environmentId: id, projectId: thread.projectId })
        : null;
      const workspace = project ? workspaceIdForProject(project, workspaces) : active;
      if (workspace === undefined || !readFeature(id, workspace, "portsPanel"))
        panels.closeSurface(ref, surface.id);
    }
  }
}

export function storeFeatureSettings(id: EnvironmentId, settings: BanneretFeatureSettings) {
  const { choices, policies } = settings;
  const effective = choices.filter(
    ({ workspaceId, feature }) =>
      workspaceId === null ||
      banneretFeatureValue(feature, policies?.[workspaceId], undefined) === undefined,
  );
  for (const [workspaceId, policy] of Object.entries(policies ?? {})) {
    for (const feature of BanneretFeature.literals) {
      const enabled = banneretFeatureValue(feature, policy, undefined);
      if (enabled !== undefined) effective.push({ workspaceId, feature, enabled });
    }
  }
  useFeatureChoices.setState({ [id]: effective });
  useFeaturePolicies.setState({ [id]: policies });
  useFeatureProblems.setState({ [id]: settings.problem });
}

function FeatureFollower({ id }: { id: EnvironmentId }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shares this machine's server subscription with the fork's entry points
  useEffect(
    () =>
      appAtomRegistry.subscribe(
        watch({ environmentId: id, input: {} }),
        (result) => {
          if (AsyncResult.isSuccess(result)) {
            storeFeatureSettings(id, result.value);
            closeUnavailablePanels(id);
          }
        },
        { immediate: true },
      ),
    [id],
  );
  return null;
}

function FeaturePageFallback() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const workspaceId = useActiveWorkspaceId();
  const choices = useFeatureChoices((state) => (environmentId ? state[environmentId] : undefined));
  const feature = featureForPage(pathname);
  const available = feature && choices ? enabled(choices, workspaceId, feature) : undefined;
  const previous = useRef<{ key: string; available: boolean } | null>(null);
  const key = JSON.stringify([environmentId, workspaceId, pathname]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leave a page invalidated while it was open, including under Settings
  useEffect(() => {
    if (
      pathname.startsWith("/settings") ||
      pathname === "/usage" ||
      (workspaceId === null && pathname === "/pool")
    )
      return;
    if (previous.current?.key === key && previous.current.available && available === false) {
      void navigate({ to: "/", replace: true });
    }
    previous.current = available === undefined ? null : { key, available };
  }, [available, key, navigate, pathname, workspaceId]);
  return null;
}

export function WorkspaceFeaturePage({
  feature,
  children,
}: {
  feature: BanneretFeature;
  children: ReactNode;
}) {
  const environmentId = usePrimaryEnvironmentId();
  const workspaceId = useActiveWorkspaceId();
  const choices = useFeatureChoices((state) => (environmentId ? state[environmentId] : undefined));
  const policy = useFeaturePolicies((state) =>
    environmentId && workspaceId ? state[environmentId]?.[workspaceId] : undefined,
  );
  const view = useEnrolmentStore((state) =>
    environmentId && workspaceId
      ? state.views[environmentId]?.find((view) => view.workspaceId === workspaceId)
      : undefined,
  );
  // A refused machine policy leaves the feature policy unreadable, which would read as loading.
  const refusal = policyRefusal(view?.machinePolicy);
  if (view && refusal) return <PolicyRefusedPage feature={feature} view={view} refusal={refusal} />;
  const advertised = view?.featurePolicy;
  if (waitingForPolicy(advertised, policy))
    return (
      <p className="p-6 text-sm" role="status">
        Loading workspace settings…
      </p>
    );
  return enabled(choices, workspaceId, feature) ? (
    children
  ) : (
    <main className="p-6 text-sm">
      {policy?.[feature]?.enabled === false ? (
        <p>Locked by your company</p>
      ) : (
        <>
          <p>This feature is off in this workspace.</p>
          <Link to="/settings/banneret" hash={featureSection(feature)} className="underline">
            Open Banneret settings
          </Link>
        </>
      )}
    </main>
  );
}

export function FeaturesHost() {
  const connected = useConnectedEnvironmentIds();
  return (
    <>
      {connected.map((id) => (
        <FeatureFollower key={id} id={id} />
      ))}
      <FeaturePageFallback />
    </>
  );
}
