import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ChatWake,
  type ModelSelection,
  type ScopedThreadRef,
  type ToolLevel,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";

import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import { Button } from "../../components/ui/button";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { WakeOptions, wakeValue } from "../chat/AgentSettings";
import { chatRpc, useChatRead } from "../chat/client";
import { memorySetting } from "../MemorySettings";
import { showModelSettings } from "../noModel";
import { openSetupCard } from "../orchestratorSetupStore";
import { callOrchestrator } from "../orchestratorStore";
import { useEnvironmentFeed } from "../relayFeedStore";
import type { Scope } from "../threadMenu";
import { toolLevelCommands } from "../toolLevelCommands";
import { isWorkspaceScratch, workspaceIdForProject } from "../workspaces.logic";
import { useWorkspaces } from "../workspacesStore";
import { SetupRow, TOOL_LEVELS } from "./SetupRow";
import { useSurfaceState } from "./surfaceState";
import { openingProjectKey } from "./surface";

type Wake = typeof ChatWake.Type;
const decodeWake = Schema.decodeUnknownOption(ChatWake);
const selectClass = "max-w-full rounded-md border bg-background px-2 py-1 text-sm";
const failureMessage = (failure: unknown) =>
  failure instanceof Error ? failure.message : "The settings could not be saved.";

// useChatRead retains its previous result during a refresh. After a successful
// write, compare edits with the acknowledged value until the new read arrives.
function useSavedSetting<T>(load: () => Promise<T>, key: string) {
  const [saved, setSaved] = useState<{ revision: number; value: T }>();
  const revision = saved?.revision ?? 0;
  const read = useChatRead(async () => ({ revision, value: await load() }), key + ":" + revision);
  const value = saved && saved.revision !== read.value?.revision ? saved.value : read.value?.value;
  const confirm = (next: T) =>
    setSaved((previous) => ({ revision: (previous?.revision ?? 0) + 1, value: next }));
  return { value, error: read.error, confirm };
}

export function MainOrchestratorSettings({
  threadRef,
  scope,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly scope: Scope;
}) {
  const { environmentId, threadId } = threadRef;
  const { relayOrigin } = scope.target;
  const id = useId();
  const shell = useQuietThreadShell(threadRef);
  const openingProject = useSurfaceState(
    (state) => state.openingProjects[openingProjectKey(threadRef, relayOrigin)] ?? null,
  );
  const project = useProject(openingProject);
  const workspaces = useWorkspaces();
  const here =
    project &&
    !isWorkspaceScratch(project) &&
    workspaceIdForProject(project, workspaces) === scope.workspaceId
      ? project
      : null;
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(environmentId);
  const feed = useEnvironmentFeed(relayOrigin ? scope.target : null);
  const wakeOffered = Boolean(relayOrigin && feed.chatFlags?.includes("agents"));

  const [model, setModel] = useState<ModelSelection | null>(null);
  const [level, setLevel] = useState<ToolLevel | null>(null);
  const [wake, setWake] = useState<Wake | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const levelNow = useSavedSetting(async () => {
    const result = await runAtomCommand(appAtomRegistry, toolLevelCommands.list, {
      environmentId,
      input: { threadId },
    });
    return result._tag === "Success"
      ? (result.value.find((row) => row.source === "banneret")?.level ?? "read_write")
      : null;
  }, `level:${threadId}`);
  const handle = useSavedSetting(async () => {
    if (!wakeOffered) return null;
    const value = (await chatRpc.run(scope.target, { kind: "threadChat", thread: threadId })) as {
      wake?: unknown;
      shortName?: unknown;
    } | null;
    const saved = decodeWake(value?.wake);
    return {
      wake: saved._tag === "Some" ? saved.value : ("owner" as const),
      name: typeof value?.shortName === "string" ? value.shortName : "",
    };
  }, `wake:${threadId}:${wakeOffered}`);
  const memory = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, memorySetting.read, {
      environmentId,
      input: {},
    });
    return result._tag === "Success" ? result.value : null;
  }, `memory:${environmentId}`);
  const shown = model ?? shell?.modelSelection;

  async function save() {
    setSaving(true);
    setError(null);
    const toolLevel = level !== levelNow.value ? level : null;
    try {
      if (model || toolLevel) {
        const changed = await callOrchestrator(scope.target, {
          relayOrigin,
          action: "configure",
          ...(model ? { model } : {}),
          ...(toolLevel ? { toolLevel } : {}),
        });
        if (!changed.ok) {
          setError(failureMessage(Cause.squash(changed.cause)));
          setSaving(false);
          return;
        }
        setModel(null);
        setLevel(null);
        if (toolLevel) levelNow.confirm(toolLevel);
      }
      if (wakeOffered && wake && handle.value && wake !== handle.value.wake) {
        await chatRpc.run(scope.target, {
          kind: "threadChat",
          thread: threadId,
          settings: { name: handle.value.name, wake },
        });
        setWake(null);
        handle.confirm({ ...handle.value, wake });
      }
    } catch (failure) {
      setError(failureMessage(failure));
    }
    setSaving(false);
  }

  return (
    <div className="px-1">
      <SetupRow
        id={`${id}-model`}
        title="Model"
        control={
          shown ? (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={shown.instanceId}
              model={shown.model}
              lockedProvider={null}
              instanceEntries={providerInstanceEntriesFor(providers, settings, null)}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                shown.instanceId,
                shown.model,
              )}
              triggerAriaLabel="Model"
              triggerClassName="w-full max-w-56 shrink"
              disabled={saving}
              onInstanceModelChange={(instanceId, next) => setModel({ instanceId, model: next })}
            />
          ) : (
            <Button size="xs" variant="outline" onClick={() => showModelSettings(environmentId)}>
              Choose a model
            </Button>
          )
        }
      />
      <SetupRow
        id={`${id}-tools`}
        title="Tool access"
        hint="Needed for routing and memory"
        control={
          <select
            id={`${id}-tools`}
            className={selectClass}
            value={level ?? levelNow.value ?? ""}
            disabled={saving || !levelNow.value}
            onChange={(event) => setLevel(event.currentTarget.value as ToolLevel)}
          >
            {!levelNow.value ? <option value="">Unavailable</option> : null}
            {TOOL_LEVELS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        }
      />
      {wakeOffered && handle.value ? (
        <SetupRow
          id={`${id}-wake`}
          title="Who can wake it"
          control={
            <select
              id={`${id}-wake`}
              className={selectClass}
              value={wake ?? handle.value.wake}
              disabled={saving}
              onChange={(event) => setWake(wakeValue(event.currentTarget.value))}
            >
              <WakeOptions />
            </select>
          }
        />
      ) : null}
      {(error ?? handle.error ?? levelNow.error) ? (
        <p role="alert" className="py-1 text-destructive-foreground text-xs">
          {error ?? handle.error ?? levelNow.error}
        </p>
      ) : null}
      <div className="flex justify-end pb-2">
        <Button
          size="xs"
          disabled={
            saving ||
            !(
              model ||
              (level && level !== levelNow.value) ||
              (wakeOffered && wake && handle.value && wake !== handle.value.wake)
            )
          }
          onClick={() => void save()}
        >
          Save changes
        </Button>
      </div>
      {typeof memory.value === "boolean" ? (
        <SetupRow
          id={`${id}-memory`}
          title="Memory"
          control={null}
          hint={
            <>
              Banneret memory is {memory.value ? "on" : "off"} for this machine.{" "}
              <Link
                className="underline"
                to="/settings/chat"
                hash="banneret-memory"
                hashScrollIntoView={false}
              >
                Change it in Settings
              </Link>
              .
            </>
          }
        />
      ) : null}
      <SetupRow
        id={`${id}-project`}
        title="Project orchestrators"
        control={null}
        hint={
          <>
            Each project can have its own orchestrator.
            {here ? (
              <Button
                size="xs"
                variant="link"
                className="block h-auto max-w-full whitespace-normal text-start"
                onClick={() =>
                  openSetupCard({
                    kind: "setup",
                    scope: { ...scope, target: { relayOrigin, environmentId: here.environmentId } },
                    project: { id: here.id, title: here.title },
                  })
                }
              >
                Designate one for {here.title}
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}
