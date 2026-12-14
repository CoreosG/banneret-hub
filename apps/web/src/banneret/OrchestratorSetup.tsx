// Banneret Hub: the setup card for a main orchestrator. It opens from the sidebar row while no main
// orchestrator is set. Opening, Esc and the close
// button record nothing: a thread is made, or an answer saved, only by the card's own buttons.
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ChatWake,
  type ModelSelection,
  type ProjectId,
  type ServerSettings,
  type ThreadId,
  type ToolLevel,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { useEffect, useId, useState } from "react";

import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { providerInstanceEntriesFor } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../state/server";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { useChatRead, chatRpc } from "./chat/client";
import { WakeOptions, wakeValue } from "./chat/AgentSettings";
import { relayKey, useEnrolmentsRead, useEnrolmentView } from "./enrolmentStore";
import { readFeature, useFeature } from "./featuresStore";
import { memorySetting } from "./MemorySettings";
import { resolveNewThreadModel } from "./newThreadModel";
import { showModelSettings } from "./noModel";
import { callOrchestrator, useOrchestrators } from "./orchestratorStore";
import {
  closeSetupCard,
  lendSetupOpener,
  openSetupCard,
  useSetupCard,
  type SetupCard,
} from "./orchestratorSetupStore";
import { useEnvironmentFeed } from "./relayFeedStore";
import {
  askAboutRemoteMain,
  designateMain,
  designationsOf,
  pickableThreads,
  remoteMainOf,
  scopeOf,
  type Scope,
} from "./threadMenu";
import { QuietLine } from "./ui/QuietLine";
import { useRouteProject } from "./useRouteProject";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";
import { openWorkspaceDialog, useWorkspaces } from "./workspacesStore";
import {
  lendOrchestratorOpeningProject,
  showOrchestratorSetup,
} from "./orchestratorSurface/surface";
import { navigateToThread } from "./threadMoveStore";
import { SetupRow, TOOL_LEVELS } from "./orchestratorSurface/SetupRow";

type Wake = typeof ChatWake.Type;
const failureText = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Opens the card for a workspace: its setup while no main is set, its own setup after. */
export function openSetupFor(scope: Scope) {
  if (!readFeature(scope.target.environmentId, scope.workspaceId, "orchestrators")) return;
  const { main } = designationsOf(scope);
  if (!main) return openSetupCard({ kind: "setup", scope });
  const ref = { environmentId: scope.target.environmentId, threadId: main };
  showOrchestratorSetup(ref, scope.target);
  navigateToThread(ref);
}

export function OrchestratorSetupHost() {
  const card = useSetupCard((state) => state.card);
  const enabled = useFeature(
    card?.scope.target.environmentId,
    card?.scope.workspaceId ?? null,
    "orchestrators",
  );
  const navigate = useNavigate();
  const project = useRouteProject()?.project;
  const projectId = project?.id;
  const projectEnvironment = project?.environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- menu actions capture the route before navigating to the orchestrator
  useEffect(
    () =>
      lendOrchestratorOpeningProject(
        projectEnvironment && projectId ? { environmentId: projectEnvironment, projectId } : null,
      ),
    [projectEnvironment, projectId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lends the card to toasts raised from stores
  useEffect(() => {
    lendSetupOpener((target) => {
      const scope = scopeOf(target.environmentId, target.relayOrigin);
      if (scope) openSetupFor(scope);
    });
    return () => lendSetupOpener(null);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- close an open setup when the owning workspace switches it off
  useEffect(() => {
    if (card !== null && !enabled) closeSetupCard();
  }, [card, enabled]);
  if (card === null || !enabled) return null;
  return (
    <SetupDialog
      key={`${card.kind}:${relayKey(card.scope.target)}`}
      card={card}
      open={(thread) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: card.scope.target.environmentId, threadId: thread },
        })
      }
    />
  );
}

function SetupDialog({ card, open }: { card: SetupCard; open: (thread: ThreadId) => void }) {
  const { scope } = card;
  const { target } = scope;
  const { environmentId } = target;
  const company = target.relayOrigin !== "";
  const navigate = useNavigate();
  const archivedLocally =
    useOrchestrators((s) => s.byRelay[relayKey(target)]?.mainArchivedLocally) === true;
  const id = useId();
  const [view, setView] = useState<"form" | "pick">(card.project ? "pick" : "form");
  const [project, setProject] = useState<{ id: ProjectId; title: string } | null>(
    card.project ?? null,
  );
  const [picked, setPicked] = useState<ThreadId | null>(null);
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [wake, setWake] = useState<Wake | null>(null);
  const [level, setLevel] = useState<ToolLevel | null>(null);
  const [memory, setMemory] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // What failed (a lead-in for the action) and why.
  const [error, setError] = useState<{ readonly lead: string; readonly text: string } | null>(null);

  const enrolment = useEnrolmentView(environmentId, company ? target.relayOrigin : null);
  const enrolmentRead = useEnrolmentsRead(environmentId);
  const unjoined = company && enrolmentRead && enrolment?.state !== "configured";
  const feed = useEnvironmentFeed(company ? target : null);
  const wakeOffered = company && feed.chatFlags?.includes("agents") === true;

  // The model: what the person picked, else what the thread has, else what a new thread starts with.
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(environmentId);
  const [now] = useState(() => Date.now());
  const scratch = readProjects().find((p) => p.environmentId === environmentId && p.isScratch);
  const fresh = resolveNewThreadModel({
    providers,
    settings: settings as ServerSettings,
    projectId: (scratch?.id ?? "scratch") as ProjectId,
    now,
  });
  const shown = model ?? fresh;
  const entries = providerInstanceEntriesFor(providers, settings, null);

  const memoryNow = useChatRead(async () => {
    const result = await runAtomCommand(appAtomRegistry, memorySetting.read, {
      environmentId,
      input: {},
    });
    return result._tag === "Success" ? result.value : null;
  }, `memory:${environmentId}`);

  const levelShown = level ?? "read_write";
  const wakeShown: Wake = wake ?? "owner";
  const memoryShown = memory ?? memoryNow.value ?? false;
  const noModel = shown === null;
  const base = { relayOrigin: target.relayOrigin } as const;
  const leave = () => {
    if (busy === null) closeSetupCard();
  };
  const fail = (lead: string, cause: Cause.Cause<unknown>) => {
    setError({ lead, text: failureText(cause) });
    setBusy(null);
  };

  async function create(replace?: "settle" | "keep") {
    setBusy("create");
    setError(null);
    const made = await callOrchestrator(target, {
      ...base,
      action: "create",
      ...(replace ? { replace } : {}),
      ...(model ? { model } : {}),
      toolLevel: levelShown,
    });
    if (!made.ok) {
      // Another window may have set one up meanwhile: bring the sidebar up to date.
      void callOrchestrator(target, { ...base, action: "get" });
      return fail("Could not create the main orchestrator.", made.cause);
    }
    const thread = made.value.main;
    // The thread stands whatever the rest does: each of these is its own setting, kept elsewhere.
    const missed: string[] = [];
    if (thread && wakeOffered)
      await chatRpc
        .run(target, { kind: "threadChat", thread, settings: { name: "", wake: wakeShown } })
        .catch(() => missed.push("who can wake it"));
    if (memory !== null && memory !== memoryNow.value) {
      const saved = await runAtomCommand(appAtomRegistry, memorySetting.write, {
        environmentId,
        input: { enabled: memory },
      });
      if (saved._tag !== "Success") missed.push("memory");
    }
    closeSetupCard();
    toastManager.add({
      type: "success",
      title: "Main orchestrator ready",
      description: "Change its setup from its menu: Orchestrator setup…",
    });
    if (missed.length > 0)
      toastManager.add({
        type: "warning",
        title: `Could not save ${missed.join(" and ")}`,
        description: "Change it from Orchestrator setup….",
      });
    if (thread) open(thread);
  }

  function requestCreate() {
    const remote = remoteMainOf(scope);
    return remote ? askAboutRemoteMain(remote, create) : create();
  }

  async function answer(choice: "deferred" | "declined") {
    setBusy(choice);
    setError(null);
    const saved = await callOrchestrator(target, { ...base, action: "choose", choice });
    if (!saved.ok) return fail("Could not save your answer.", saved.cause);
    closeSetupCard();
    if (choice === "declined")
      toastManager.add({
        type: "success",
        title: "No main orchestrator for now",
        description: "The sidebar row reads Set up orchestrator whenever you want one.",
      });
  }

  async function pickThread() {
    if (!picked) return;
    setBusy("pick");
    setError(null);
    await designateMain(scope, { environmentId, threadId: picked }, project?.id);
    const now = designationsOf(scope);
    const done = project ? now.projects[project.id] === picked : now.main === picked;
    setBusy(null);
    if (!done) return;
    closeSetupCard();
    open(picked);
  }

  // The card's project section: only a project of this workspace that is open now.
  const workspaces = useWorkspaces();
  const route = useRouteProject();
  const here =
    route?.project &&
    !isWorkspaceScratch(route.project) &&
    workspaceIdForProject(route.project, workspaces) === scope.workspaceId
      ? route.project
      : null;

  const title = `Set up your main orchestrator for ${scope.name}`;
  return (
    <Dialog open onOpenChange={(next) => !next && leave()}>
      <DialogPopup className="max-w-xl" data-testid="orchestrator-setup">
        {view === "pick" ? (
          <Picker
            scope={scope}
            project={project}
            picked={picked}
            setPicked={setPicked}
            busy={busy !== null}
            onBack={() => {
              setView("form");
              setProject(null);
              setPicked(null);
            }}
            onUse={() => void pickThread()}
            onCreateInstead={() => {
              setView("form");
              setPicked(null);
            }}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                <span className="block wrap-anywhere">{title}</span>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                {error ? (
                  <p role="alert" className="text-destructive-foreground text-sm">
                    <span className="font-medium">{error.lead} </span>
                    {error.text}
                  </p>
                ) : null}

                {unjoined ? (
                  <QuietLine
                    fact="Could not make this an orchestrator."
                    hint="Join this company on this machine first."
                    action={
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          closeSetupCard();
                          openWorkspaceDialog({ kind: "enterprise", origin: target.relayOrigin });
                        }}
                      >
                        Join on this machine…
                      </Button>
                    }
                  />
                ) : (
                  <>
                    {archivedLocally ? (
                      <QuietLine
                        className="max-sm:flex-col max-sm:items-start"
                        fact="Your previous main orchestrator is archived."
                        hint="Unarchive it in Settings to use it again."
                        action={
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              closeSetupCard();
                              void navigate({ to: "/settings/archived" });
                            }}
                          >
                            Go to Settings → Archived
                          </Button>
                        }
                      />
                    ) : null}
                    <p className="text-muted-foreground text-sm">
                      Your main orchestrator coordinates your project orchestrators, receives the
                      tasks you hand it, and keeps your memory and rules.
                    </p>
                    <div className="rounded-lg border px-3">
                      <SetupRow
                        id={`${id}-model`}
                        title="Model"
                        hint="The model new threads start with."
                        control={
                          shown === null ? (
                            <span className="text-muted-foreground text-xs">Checking…</span>
                          ) : (
                            <ProviderModelPicker
                              environmentId={environmentId}
                              activeInstanceId={shown.instanceId}
                              model={shown.model}
                              lockedProvider={null}
                              instanceEntries={entries}
                              modelOptionsByInstance={getCustomModelOptionsByInstance(
                                settings,
                                providers,
                                shown.instanceId,
                                shown.model,
                              )}
                              triggerAriaLabel="Model"
                              triggerClassName="w-full max-w-56 shrink"
                              disabled={busy !== null}
                              onInstanceModelChange={(instanceId, next) =>
                                setModel({ instanceId, model: next })
                              }
                            />
                          )
                        }
                      />
                      {wakeOffered ? (
                        <SetupRow
                          id={`${id}-wake`}
                          title="Who can wake it"
                          control={
                            <select
                              id={`${id}-wake`}
                              className="max-w-full rounded-md border bg-background px-2 py-1 text-sm"
                              value={wakeShown}
                              disabled={busy !== null}
                              onChange={(event) => setWake(wakeValue(event.currentTarget.value))}
                            >
                              <WakeOptions />
                            </select>
                          }
                        />
                      ) : null}
                      <SetupRow
                        id={`${id}-level`}
                        title="Tool access"
                        hint="Needed for routing and memory"
                        control={
                          <select
                            id={`${id}-level`}
                            className="max-w-full rounded-md border bg-background px-2 py-1 text-sm"
                            value={levelShown}
                            disabled={busy !== null}
                            onChange={(event) => setLevel(event.currentTarget.value as ToolLevel)}
                          >
                            {TOOL_LEVELS.map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        }
                      />
                      <SetupRow
                        id={`${id}-memory`}
                        title="Memory"
                        hint="Banneret memory for this whole machine. Your agents' own memory is not touched."
                        control={
                          <Switch
                            id={`${id}-memory`}
                            aria-label="Use Banneret memory on this machine"
                            checked={memoryShown}
                            disabled={busy !== null || memoryNow.value === undefined}
                            onCheckedChange={(next) => setMemory(Boolean(next))}
                          />
                        }
                      />
                    </div>
                    <Button
                      variant="outline"
                      size="multiline"
                      className="flex-wrap justify-between text-start"
                      disabled={busy !== null}
                      onClick={() => setView("pick")}
                    >
                      <span>Use an existing thread…</span>
                      <span className="text-muted-foreground text-xs">
                        It keeps its own model and settings
                      </span>
                    </Button>
                    <div className="grid gap-1 rounded-lg border px-3 py-2 text-xs">
                      <p className="font-medium text-sm">Also check: Project orchestrator</p>
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <p className="min-w-0 text-muted-foreground">
                          Each project can have its own orchestrator.
                        </p>
                        {here ? (
                          <Button
                            size="xs"
                            variant="link"
                            className="min-w-0 shrink"
                            onClick={() => {
                              setProject({ id: here.id, title: here.title });
                              setView("pick");
                            }}
                          >
                            <span className="truncate">Designate one for {here.title}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {noModel ? (
                      <QuietLine
                        fact="No model is available on this machine."
                        action={
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => showModelSettings(environmentId)}
                          >
                            Choose a model
                          </Button>
                        }
                      />
                    ) : null}
                  </>
                )}
              </div>
            </DialogPanel>
            <DialogFooter className="flex-wrap">
              {unjoined ? (
                <Button variant="outline" disabled={busy !== null} onClick={leave}>
                  Close
                </Button>
              ) : (
                <>
                  <Button
                    variant="ghost-muted"
                    className="me-auto"
                    disabled={busy !== null}
                    onClick={() => void answer("declined")}
                  >
                    I don't want one
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void answer("deferred")}
                  >
                    Not now
                  </Button>
                  <Button disabled={busy !== null || noModel} onClick={() => void requestCreate()}>
                    Create my main orchestrator
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function Picker(props: {
  readonly scope: Scope;
  readonly project: { id: ProjectId; title: string } | null;
  readonly picked: ThreadId | null;
  readonly setPicked: (id: ThreadId) => void;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onUse: () => void;
  readonly onCreateInstead: () => void;
}) {
  const { scope, project } = props;
  const threads = pickableThreads(scope.target.environmentId, scope, project?.id ?? null);
  const label = project
    ? "Use as this project's orchestrator"
    : `Make my main orchestrator for ${scope.name}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span className="block wrap-anywhere">
            {project ? `Pick the orchestrator of ${project.title}` : "Use an existing thread"}
          </span>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-2">
          {threads.length === 0 ? (
            <QuietLine
              fact={
                project ? "No active threads in this project yet." : "No active threads here yet."
              }
              {...(project
                ? {}
                : {
                    action: (
                      <Button size="xs" variant="outline" onClick={props.onCreateInstead}>
                        Create one instead
                      </Button>
                    ),
                  })}
            />
          ) : (
            <>
              <ul className="grid gap-1" aria-label="Active threads">
                {threads.map((thread) => (
                  <li key={thread.id}>
                    <button
                      type="button"
                      aria-pressed={props.picked === thread.id}
                      className="w-full truncate rounded-md border px-3 py-2 text-start text-sm aria-pressed:border-primary aria-pressed:bg-primary/8"
                      onClick={() => props.setPicked(thread.id)}
                    >
                      {thread.title}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground text-xs">
                The thread keeps its own model, tool access and wake setting.
                {project ? "" : " A thread from another workspace is reached from its own menu."}
              </p>
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={props.busy} onClick={props.onBack}>
          Back
        </Button>
        {threads.length === 0 ? null : (
          <Button disabled={props.busy || props.picked === null} onClick={props.onUse}>
            {label}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
