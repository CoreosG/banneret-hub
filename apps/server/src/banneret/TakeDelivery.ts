import { VerifiedInputAuthor } from "./messageProvenance.ts";
// Banneret Hub: what a take does with the task once it is claimed (docs/hub/prd/PRD-ORCH-thread-header.md,
// "Take options"). `planTake` refuses before anything is written; `routeTake` runs after the claim. A choice
// that opens a chat starts it on the machine that wrote the claim, in a project of the task's own workspace.
import {
  CommandId,
  ProjectId,
  repositoryGroupingKeyOf,
  TaskLeaseError,
  withWorkspaceClaims,
  type OrchestrationProjectShell,
  type TakeChoice,
  type TakeDestination,
  type TakePlace,
  type TaskLeaseResult,
  type TaskLeaseTakeInput,
} from "@t3tools/contracts";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import {
  launchThread,
  modelForNewThread,
  resolveOrchestrator,
  sendTask,
  sendTaskMessage,
  type TaskHandoff,
} from "./Orchestrator.ts";
import { loadScopes, type DesignationScope } from "./OrchestratorScope.ts";
import { ownersByKey, projectPathKey } from "./relay/Facts.ts";
import { relayHash } from "./relay/Enrolment.ts";
import { lastTakeChoice, rememberTakeChoice } from "./TakeChoiceStore.ts";
import * as Workspaces from "./Workspaces.ts";

type TakeInput = Pick<
  TaskLeaseTakeInput,
  "host" | "scope" | "key" | "relayOrigin" | "handoffTaskId" | "choice"
>;
const isTaskLeaseError = Schema.is(TaskLeaseError);
export const isNoPlace = (
  error: unknown,
): error is TaskLeaseError & { readonly reason: "no_place" } =>
  isTaskLeaseError(error) && error.reason === "no_place";

const refuse = (reason: TaskLeaseError["reason"], detail: string) =>
  new TaskLeaseError({ reason, detail });

/** The choices that send the task somewhere once it is claimed. */
export const delivers = (choice: TakeChoice | undefined) =>
  choice !== undefined && choice.kind !== "claim_only";

const resolvePlace = Effect.fn("TakeDelivery.resolvePlace")(function* (
  scope: DesignationScope,
  place: TakePlace,
) {
  const projects = yield* ProjectService;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const { workspaces } = yield* Workspaces.list();
  const owners = ownersByKey(workspaces);
  const belongsHere = Effect.fn("TakeDelivery.belongsHere")(function* (
    project: OrchestrationProjectShell,
  ) {
    if (yield* (yield* ManagedProjectFolders).isScratchProject(project.id))
      return yield* refuse("invalid", "Choose a project or a folder, not No project.");
    if (!scope.contains(project))
      return yield* refuse(
        "refused",
        "That project is not in this task's workspace. A company task opens only in the company's own projects.",
      );
    return { kind: "project", project } as const;
  });
  const openProject = Effect.fn(function* (projectId: ProjectId) {
    const shell = Option.getOrUndefined(yield* projects.getShell(projectId));
    if (!shell) return yield* refuse("invalid", "That project is not on this machine.");
    return yield* belongsHere(shell);
  });
  const ours = (key: string) =>
    !owners.contested.has(key) && (owners.get(key)?.id ?? scope.key) === scope.key;
  // A claimed folder as the disk would have it, also while its last parts are not there.
  const onDisk = Effect.fn("TakeDelivery.onDisk")(function* (folder: string) {
    const missing: string[] = [];
    for (let there = folder; ; there = path.dirname(there)) {
      const real = yield* fs.realPath(there).pipe(Effect.option);
      if (Option.isSome(real)) return path.join(real.value, ...missing);
      if (path.dirname(there) === there) return folder;
      missing.unshift(path.basename(there));
    }
  });
  // Every folder claimed on this machine. A claim keeps the path its project was added by, which may
  // reach the folder through a link, so each one is also given as the disk has it.
  const claimedHere = Effect.fn("TakeDelivery.claimedHere")(function* () {
    const prefix = `path:${environmentId}:`;
    return yield* Effect.forEach(
      [...owners.keys()].filter((key) => key.startsWith(prefix)),
      (key) => onDisk(key.slice(prefix.length)).pipe(Effect.map((folder) => ({ key, folder }))),
    );
  });
  // A folder may join this workspace, also as a new checkout of its own repository, unless another
  // workspace claims the folder or the repository.
  const freeToClaim = Effect.fn("TakeDelivery.freeToClaim")(function* (root: string) {
    const identity = yield* (yield* ProjectEnrichmentService).readRepositoryIdentity(root);
    const folder = projectPathKey(environmentId, root);
    const aliases = (yield* claimedHere()).filter(
      (claim) => projectPathKey(environmentId, claim.folder) === folder,
    );
    return [
      folder,
      ...aliases.map(({ key }) => key),
      ...(identity ? [`repo:${repositoryGroupingKeyOf(identity)}`] : []),
    ].every(ours);
  });
  // A folder not there yet is judged by the folder it is made in, by every claim on it or inside it,
  // and by the nearest claimed folder above it, however the claim spells the way there.
  const freeToMake = Effect.fn("TakeDelivery.freeToMake")(function* (root: string, parent: string) {
    const claims = yield* claimedHere();
    const above = claims.filter(({ folder }) => isSameOrInsideProjectPath(folder, root));
    // All of them lead to the same place, so the longest is the nearest.
    const nearest = Math.max(...above.map(({ folder }) => folder.length));
    return (
      (yield* freeToClaim(parent)) &&
      [
        ...above.filter(({ folder }) => folder.length === nearest),
        ...claims.filter(({ folder }) => isSameOrInsideProjectPath(root, folder)),
      ].every(({ key }) => ours(key))
    );
  });
  // The folder as the disk has it: ownership is judged on this path, never on an alias of it, and the
  // folder itself may not be a link.
  const canonical = Effect.fn("TakeDelivery.canonical")(function* (given: string, what: string) {
    if (!path.isAbsolute(given))
      return yield* refuse("invalid", `Choose ${what} by its full path.`);
    const resolved = path.resolve(given);
    const linked = yield* fs.readLink(resolved).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (linked)
      return yield* refuse("invalid", "A linked folder cannot be used. Choose the real one.");
    const real = yield* fs
      .realPath(resolved)
      .pipe(Effect.mapError(() => refuse("invalid", `${what} does not exist on this machine.`)));
    const info = yield* fs.stat(real).pipe(Effect.orElseSucceed(() => undefined));
    if (info?.type !== "Directory")
      return yield* refuse("invalid", `${what} does not exist on this machine.`);
    return real;
  });
  // A project already on this folder, found through any path that leads to it.
  const projectAt = Effect.fn("TakeDelivery.projectAt")(function* (real: string) {
    for (const shell of yield* projects.listShells()) {
      const there = yield* fs.realPath(shell.workspaceRoot).pipe(Effect.orElseSucceed(() => ""));
      if (there === real) return shell;
    }
    return undefined;
  });
  if (place.kind === "project") return yield* openProject(place.projectId);
  if (place.kind === "folder") {
    const real = yield* canonical(place.path, "The folder");
    const existing = yield* projectAt(real);
    if (existing) return yield* belongsHere(existing);
    if (!(yield* freeToClaim(real)))
      return yield* refuse("refused", "That folder belongs to another workspace.");
    return { kind: "create", root: real, title: path.basename(real), named: false } as const;
  }
  if (place.name === "." || place.name === "..")
    return yield* refuse("invalid", "Give the new folder a name.");
  if (place.parent === undefined)
    return { kind: "create", root: place.name, title: place.name, named: true } as const;
  const parent = yield* canonical(place.parent, "The folder to create it in");
  const root = path.join(parent, place.name);
  // The project lookup refuses a folder that is not there yet, so ask the disk first.
  if (yield* fs.exists(root).pipe(Effect.orElseSucceed(() => true))) {
    const existing = yield* projectAt(yield* canonical(root, "The folder"));
    if (existing) return yield* belongsHere(existing);
    return yield* refuse("invalid", "A folder with that name already exists there.");
  }
  if (!(yield* freeToMake(root, parent)))
    return yield* refuse("refused", "That folder belongs to another workspace.");
  return { kind: "create", root, title: place.name, named: false, fresh: true } as const;
});

const scopeOf = Effect.fn("TakeDelivery.scopeOf")(function* (relayOrigin: string) {
  const scope = (yield* loadScopes()).find((candidate) => candidate.relayOrigin === relayOrigin);
  if (!scope) return yield* refuse("unavailable", "Join this company on this machine first.");
  return scope;
});

/**
 * Everything that can be refused before the claim is written: no orchestrator, no model, a place outside the
 * task's workspace or a machine other than this one. Nothing is written here.
 */
const plan = Effect.fn("TakeDelivery.plan")(function* (input: TakeInput) {
  const { choice } = input;
  if (!delivers(choice)) return;
  if (!input.handoffTaskId)
    return yield* refuse("invalid", "Sending a task needs the board task it belongs to.");
  if (choice.kind === "send_to_orchestrator") {
    const { parent } = yield* resolveOrchestrator(input);
    if (choice.newThread) yield* modelForNewThread(parent.projectId);
    return;
  }
  if (choice.kind !== "start_here") return;
  if (choice.machine !== undefined) {
    const here = yield* (yield* ServerEnvironment).getEnvironmentId;
    if (choice.machine !== here)
      return yield* refuse("invalid", "Send this to the machine that will take the task.");
  }
  const place = yield* resolvePlace(yield* scopeOf(input.relayOrigin), choice.place);
  yield* modelForNewThread(
    place.kind === "project" ? place.project.id : ProjectId.make("take-place"),
    choice.model,
  );
});

export const planTake = (input: TakeInput) =>
  plan(input).pipe(
    Effect.mapError((error) =>
      isTaskLeaseError(error)
        ? error
        : refuse("unavailable", `Could not check where the task goes. ${error.message}`),
    ),
  );

const claimInto = Effect.fn("TakeDelivery.claimInto")(function* (
  scope: DesignationScope,
  root: string,
) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const { workspaces } = yield* Workspaces.list();
  const workspace = workspaces.find(
    (candidate) => candidate.id === scope.key && !candidate.deleted,
  );
  if (!workspace) return yield* refuse("no_place", "This task's workspace is not on this machine.");
  yield* Workspaces.put({
    workspaces: [
      withWorkspaceClaims(
        workspace,
        new Map([[projectPathKey(environmentId, root), false]]),
        DateTime.formatIso(yield* DateTime.now),
      ),
    ],
  });
});

const startHere = Effect.fn("TakeDelivery.startHere")(function* (
  input: TakeInput,
  task: TaskHandoff,
  choice: Extract<TakeChoice, { kind: "start_here" }>,
) {
  const scope = yield* scopeOf(input.relayOrigin);
  // Whatever the place is by now, a refusal here means nothing can be made: the claim stands.
  const place = yield* resolvePlace(scope, choice.place).pipe(
    Effect.mapError((error) =>
      isTaskLeaseError(error) ? refuse("no_place", error.detail) : error,
    ),
  );
  const projects = yield* ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const key = relayHash([input.relayOrigin, task.url, task.claim].join("\n"));
  const project =
    place.kind === "project"
      ? place.project
      : yield* Effect.gen(function* () {
          if (!place.named && "fresh" in place) {
            yield* fs.makeDirectory(place.root);
            // Made inside the parent that was checked, and nothing swapped in for it.
            if ((yield* fs.realPath(place.root)) !== place.root)
              return yield* refuse("no_place", "The new folder did not stay where it was made.");
          }
          const created = place.named
            ? yield* (yield* ManagedProjectFolders).createNamedProject({ name: place.title })
            : yield* projects.create({
                commandId: CommandId.make("take-project-" + key),
                projectId: ProjectId.make("take-project-" + key),
                title: place.title,
                workspaceRoot: place.root,
              });
          const id = "projectId" in created ? created.projectId : created.id;
          const root = "workspaceRoot" in created ? created.workspaceRoot : place.root;
          yield* claimInto(scope, root);
          const shell = Option.getOrUndefined(yield* projects.getShell(id));
          if (!shell)
            return yield* refuse("no_place", "The new folder's project could not be opened.");
          return shell;
        }).pipe(
          Effect.mapError((error) =>
            isTaskLeaseError(error)
              ? error
              : refuse("no_place", `Could not make the folder. ${error.message}`),
          ),
        );
  const thread = yield* launchThread(
    project.id,
    task.title,
    CommandId.make("start-here-thread-" + key),
    choice.model,
    (yield* VerifiedInputAuthor) === "user" ? "person" : "agent",
  );
  yield* sendTaskMessage(
    input,
    task,
    { id: thread.threadId, projectId: project.id },
    "banneret_start_task",
  );
  return {
    kind: "started",
    threadId: thread.threadId,
    title: task.title,
    projectId: project.id,
    projectTitle: project.title,
  } satisfies TakeDestination;
});

/** Carries out a claimed task's choice. Fails with the reason nothing received it. */
export const deliverTake = Effect.fn("TakeDelivery.deliverTake")(function* (
  input: TakeInput,
  task: TaskHandoff,
) {
  const { choice } = input;
  if (choice === undefined || choice.kind === "claim_only")
    return { kind: "claimed" } satisfies TakeDestination;
  if (choice.kind === "start_here") return yield* startHere(input, task, choice);
  const thread = yield* sendTask(
    { ...input, ...task.ref },
    choice.newThread ? { ...task, newThread: true } : task,
  );
  return { kind: "sent", threadId: thread.id, title: thread.title } satisfies TakeDestination;
});

/** What the person is shown to come back to: a chat just started is remembered as that project. */
export const rememberedChoice = (choice: TakeChoice, destination: TakeDestination): TakeChoice =>
  choice.kind === "start_here" && destination.kind === "started"
    ? { ...choice, place: { kind: "project", projectId: destination.projectId } }
    : choice;

/** The take's answer after the claim: where the task went, or why nothing received it. */
export const routeTake = (input: TakeInput, handoff: TaskHandoff, answer: TaskLeaseResult) =>
  deliverTake(input, handoff).pipe(
    Effect.match({
      onSuccess: (destination): TaskLeaseResult => ({
        ...answer,
        destination,
        detail: [
          answer.detail,
          destination.kind === "started"
            ? `Taken. Started in ${destination.projectTitle}.`
            : destination.kind === "sent"
              ? `Taken. Sent to ${destination.title}.`
              : "Taken.",
        ]
          .filter(Boolean)
          .join(" "),
      }),
      onFailure: (error): TaskLeaseResult => {
        const reason = isTaskLeaseError(error) ? error.reason : undefined;
        return {
          ...answer,
          ...((reason === "no_orchestrator" || reason === "no_model" || reason === "no_place") && {
            handoffFailure: reason,
          }),
          detail:
            reason === "no_orchestrator"
              ? `Taken. ${error.message}`
              : `Taken. Could not ${input.choice?.kind === "start_here" ? "start the chat" : "send to your orchestrator"}. ${error.message}`,
        };
      },
    }),
  );

/** The last choice made in this task's workspace on this device, or null. */
export const takeChoiceOf = Effect.fn("TakeDelivery.takeChoiceOf")(
  function* (relayOrigin: string) {
    return yield* lastTakeChoice((yield* scopeOf(relayOrigin)).key);
  },
  Effect.mapError((error) =>
    isTaskLeaseError(error)
      ? error
      : refuse("unavailable", `Could not read the last choice. ${error.message}`),
  ),
);

/** Keeps the choice for next time. The task is already claimed, so a failure here only goes to the log. */
export const rememberChoice = (relayOrigin: string, choice: TakeChoice) =>
  scopeOf(relayOrigin).pipe(
    Effect.flatMap((scope) => rememberTakeChoice(scope.key, choice)),
    Effect.ignoreCause({ log: true }),
  );
