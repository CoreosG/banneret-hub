import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type ProjectId,
  SetupSyncError,
  setupSyncMethod,
  setupSyncThreadPrefix,
  ThreadId,
  type EnvironmentId,
  type SetupSyncInput,
  type SetupSyncView,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../../components/settings/SettingsScopeContext";
import { projectScopeMenuGroups } from "../../components/settings/settingsScopeAxis";
import { useComposerDraftStore } from "../../composerDraftStore";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useScratchProject } from "../../hooks/useScratchProject";
import { newDraftId, newThreadId } from "../../lib/utils";
import {
  providerInstanceEntriesFor,
  getDefaultProviderInstanceModel,
} from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProject } from "../../state/entities";
import {
  readEnvironmentProviders,
  useEnvironment,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { CompanySkillsSettings } from "./CompanySkillsSettings";
import { SetupSyncPanel, reasons } from "./Panel";
import { proposalTarget } from "./labels.logic";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:agent-setup-sync",
  tag: setupSyncMethod,
});
const setupChanged = new EventTarget();
const initial: SetupSyncView = {
  enabled: false,
  supported: true,
  instructions: [],
  batchMinutes: 5,
  status: "synced",
  deadline: null,
  preview: null,
  conflicts: [],
  hooks: [],
  skips: [],
  outcomes: [],
  canUndo: false,
};

const isSetupSyncError = Schema.is(SetupSyncError);

export function useSetupSync(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  includeInstructions = false,
) {
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const [view, setView] = useState<SetupSyncView | null>(null);
  const [instructionSkips, setInstructionSkips] = useState<SetupSyncView["skips"]>([]);
  const [readState, setReadState] = useState<"loading" | "failed" | undefined>("loading");
  const retryKey = JSON.stringify(["retry", environmentId, projectId]);
  async function send(action: SetupSyncInput["action"]) {
    if (!permitted) return null;
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      {
        environmentId,
        input: { projectId, action },
      },
      { reportFailure: false, reportDefect: false },
    );
    if (result._tag !== "Success") {
      const error = Cause.squash(result.cause);
      return isSetupSyncError(error) && error.reason === "stale" ? ("stale" as const) : null;
    }
    if (action.kind === "status" && action.includeInstructions)
      setInstructionSkips(result.value.skips.filter(({ id }) => id === "instructions"));
    setView((previous) => ({
      ...result.value,
      instructions:
        action.kind === "status" && action.includeInstructions
          ? result.value.instructions
          : (previous?.instructions ?? []),
    }));
    if (view?.enabled !== result.value.enabled && action.kind !== "status")
      setupChanged.dispatchEvent(new Event("change"));
    return result.value;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the dialog and countdown current as the machine watches setup
  useEffect(() => {
    if (!permitted) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    let request = 0;
    async function refresh(readInstructions = false) {
      clearTimeout(timeout);
      request += 1;
      const current = request;
      const result = await runAtomCommand(
        appAtomRegistry,
        command,
        {
          environmentId,
          input: { projectId, action: { kind: "status", includeInstructions: readInstructions } },
        },
        { reportFailure: false, reportDefect: false },
      ).catch(() => null);
      if (!active || current !== request) return;
      if (result?._tag === "Success") {
        if (readInstructions)
          setInstructionSkips(result.value.skips.filter(({ id }) => id === "instructions"));
        setView((previous) => ({
          ...result.value,
          instructions: readInstructions
            ? result.value.instructions
            : (previous?.instructions ?? []),
        }));
        if (result.value.enabled) timeout = setTimeout(() => void refresh(), 2500);
      }
      setReadState(result?._tag === "Success" ? undefined : "failed");
    }
    const changed = () => void refresh();
    setupChanged.addEventListener("change", changed);
    // Retry the matching sidebar and settings readers without refreshing unrelated checkouts.
    const retry = () => {
      setReadState("loading");
      void refresh(includeInstructions);
    };
    setupChanged.addEventListener(retryKey, retry);
    void refresh(includeInstructions);
    return () => {
      active = false;
      setupChanged.removeEventListener(retryKey, retry);
      clearTimeout(timeout);
      setupChanged.removeEventListener("change", changed);
    };
  }, [environmentId, includeInstructions, projectId, permitted, retryKey]);
  return {
    view: view && {
      ...view,
      skips: [...view.skips.filter(({ id }) => id !== "instructions"), ...instructionSkips],
    },
    readState: permitted ? readState : ("denied" as const),
    retry: () => setupChanged.dispatchEvent(new Event(retryKey)),
    send,
  };
}

function ScopePanel({
  environmentId,
  projectId,
  details,
  showProjectPicker,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  details: boolean;
  showProjectPicker: boolean;
}) {
  const { view, readState, retry, send } = useSetupSync(environmentId, projectId, true);
  const env = useEnvironment(environmentId);
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const navigate = useNavigate();
  const scratch = useScratchProject();
  async function fix(skip: SetupSyncView["skips"][number]): Promise<boolean | "unavailable"> {
    const settings = env?.serverConfig?.settings;
    const available = readEnvironmentProviders(environmentId) ?? [];
    if (!settings || !skip.source) return false;
    const driver = skip.provider === "claudeCode" ? "claudeAgent" : "codex";
    const instance = providerInstanceEntriesFor(available, settings, projectId).find(
      (entry) => entry.driverKind === driver && entry.enabled && entry.isAvailable,
    );
    const model = instance && getDefaultProviderInstanceModel(available, instance.instanceId);
    if (!instance || !model) return "unavailable";
    const target = projectId ?? (await scratch.openScratchProject(environmentId))?.id;
    if (!target) return false;
    const composer = useComposerDraftStore.getState();
    const draftId = newDraftId();
    composer.setLogicalProjectDraftThreadId(
      `setup-sync:${draftId}`,
      scopeProjectRef(environmentId, target),
      draftId,
      {
        threadId: ThreadId.make(setupSyncThreadPrefix + newThreadId()),
        envMode: "local",
        runtimeMode: "approval-required",
        interactionMode: "plan",
      },
    );
    composer.setModelSelection(
      draftId,
      { instanceId: instance.instanceId, model },
      { replaceOptions: true },
    );
    composer.setPrompt(
      draftId,
      [
        `Propose the closest working equivalent for this agent setup item in ${proposalTarget(skip.provider, instance.displayName)}.`,
        `Item: ${skip.id}.`,
        `Reason: ${reasons[skip.reason]}`,
        "Return one JSON object. Use {text} for a prompt or skill, {event, command} for a hook, or {url} / {command, args} for an MCP server. Do not include surrounding prose, credentials, or file paths.",
        'If a prompt has no native equivalent, you can propose a skill with {"kind":"skill","text":"…"} instead.',
        "The person will paste this proposal into Sync details to review it. Do not edit or run the setup.",
        skip.source,
      ].join("\n\n"),
    );
    await navigate({ to: "/draft/$draftId", params: { draftId } });
    return true;
  }
  if (projectId && !project)
    return <p className="text-sm text-muted-foreground">This checkout is unavailable.</p>;
  return (
    <SetupSyncPanel
      view={view ?? initial}
      machine={env?.label ?? "This machine"}
      project={project?.title ?? null}
      disabled={readState !== undefined || view === null}
      readState={readState}
      onRetry={retry}
      initialDetails={details}
      showProjectPicker={showProjectPicker}
      send={send}
      fix={fix}
    />
  );
}

export function SetupSyncSettings() {
  const { syncDetails } = useSearch({ from: "/_chat/settings/agent-setup-sync" });
  const primary = usePrimaryEnvironmentId();
  const scope = useOptionalSettingsScope();
  const { environments } = useEnvironments();
  const navigate = useNavigate();
  const picked = scope?.search.machine;
  const target = scope?.scope;
  const isProject = target?.kind === "project" || target?.kind === "checkout";
  const checkout =
    target?.kind === "checkout"
      ? target.checkout
      : isProject && target.members.length === 1
        ? target.members[0]
        : undefined;
  const environmentId = isProject
    ? checkout?.environmentId
    : picked
      ? environments.find((entry) => entry.environmentId === picked)?.environmentId
      : (scope?.environment?.environmentId ?? primary);
  const project = checkout?.id ?? null;
  const showProjectPicker =
    scope !== null && projectScopeMenuGroups(scope.groups, scope.search).length > 0;
  if (target?.kind === "unavailable") return null;
  return (
    <SettingsPageContainer>
      {!isProject && environments.length > 1 && (
        <SettingsSection title="Machine" hideTitle>
          <SettingsRow
            title="Machine"
            description="Sync applies to setup on the selected machine."
            control={
              <select
                className="max-w-48 rounded-md border bg-background p-1.5 text-sm"
                aria-label="Machine"
                value={environmentId ?? ""}
                onChange={(event) =>
                  void navigate({
                    to: "/settings/agent-setup-sync",
                    search: {
                      project: undefined,
                      checkout: undefined,
                      machine: event.target.value,
                    },
                  })
                }
              >
                <option value="" disabled>
                  Choose a machine
                </option>
                {environments.map((entry) => (
                  <option key={entry.environmentId} value={entry.environmentId}>
                    {entry.label}
                  </option>
                ))}
              </select>
            }
          />
        </SettingsSection>
      )}
      {environmentId && !isProject ? (
        <CompanySkillsSettings key={environmentId} environmentId={environmentId} />
      ) : null}
      {environmentId ? (
        <ScopePanel
          key={`${environmentId}:${project}:${syncDetails}`}
          environmentId={environmentId}
          projectId={project}
          details={syncDetails === true}
          showProjectPicker={!isProject && showProjectPicker}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {isProject
            ? "Choose an environment and checkout to sync this project separately."
            : "Choose a connected machine to manage setup sync."}
        </p>
      )}
    </SettingsPageContainer>
  );
}
