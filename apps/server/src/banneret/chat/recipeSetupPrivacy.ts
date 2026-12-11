import {
  AuthOrchestrationReadScope,
  BANNERET_RECIPE_WS_METHODS,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  isPersonaChatThread,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";
import { ServerConfig } from "../../config.ts";
import { isUnconfirmedDevice, isVerifiedPersonSession } from "../personSession.ts";
import { deviceAccessChanges, reachableByDevice, withheldFromDevice } from "../deviceGate.ts";
import { withDeviceHttpGate } from "../deviceGateHttp.ts";
import { personaChatsPath } from "../personas/chatsPath.ts";

export class RecipeSetupOwner extends Context.Reference<Effect.Effect<boolean>>(
  "banneret/RecipeSetupOwner",
  { defaultValue: () => Effect.succeed(false) },
) {}

export const withSetupOwner = (owner: Effect.Effect<boolean>) =>
  Effect.provideService(RecipeSetupOwner, owner);

export const makeSetupOwnerCheck = Effect.fnUntraced(function* (
  ...args: Parameters<typeof isVerifiedPersonSession>
) {
  const context =
    yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();
  return isVerifiedPersonSession(...args).pipe(Effect.provideContext(context));
});

// Only the setup RPC creates threads in this namespace. Each Hub has one local
// person, represented across devices by verified person sessions on that Hub.
export const isRecipeSetupThread = (id: string) => id.startsWith("recipe-setup-");

/** A chat only its person may see: a recipe setup chat, or a personal chat with a company persona. */
export const isPrivateThread = (id: string) => isRecipeSetupThread(id) || isPersonaChatThread(id);

/** Whether others may learn of the thread; a persona chat's delegated threads stay private too. */
export const publicThread = (thread: {
  readonly id: string;
  readonly lineage?: { readonly rootThreadId: string } | undefined;
}) => !isPrivateThread(thread.id) && !isPersonaChatThread(thread.lineage?.rootThreadId ?? "");

/** Which of `ids` are threads a persona chat delegated to, however deep. */
export type PersonaDelegates = (ids: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>;

/** Whether a persona chat was ever made on this Hub. True when that cannot be told. */
const makeAnyPersonaChat = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path))
    return Effect.succeed(true);
  return personaChatsPath.pipe(
    Effect.flatMap((file) => fs.value.exists(file)),
    Effect.provideService(ServerConfig, config.value),
    Effect.provideService(Path.Path, path.value),
    Effect.orElseSucceed(() => true),
  );
});

// The ids a delegated thread can have: a provider's subagent, in either form, or a delegated task.
const delegatedThreadId = /^thread:(?:subagent|provider|delegated-task):/;

/**
 * For a caller that holds only an id: a delegated thread's lineage says whose rule covers it. A Hub
 * with no persona chat is never asked. A failed lookup refuses only ids that could be a persona's.
 */
export const makePersonaDelegates = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const anyPersonaChat = yield* makeAnyPersonaChat;
  // A thread's lineage never changes, so what its row said is kept. A missing row is asked again.
  const known = new Map<string, boolean>();
  // A fork of a persona's thread has an ordinary id, so a failed lookup needs the list of them. It is
  // read once: forking a persona's thread is refused, so only delegated ids join it later.
  let personaThreads: ReadonlySet<string> | undefined;
  // The range matches every `persona-chat-` root and can use the root thread index.
  const readPersonaThreads = sql<{ readonly id: string }>`
    SELECT thread_id AS id FROM orchestration_v2_projection_threads
    WHERE CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.lineage.rootThreadId') END >= 'persona-chat-'
      AND CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.lineage.rootThreadId') END < 'persona-chat.'
  `;
  // Until that list is read, any id the lookup has not seen could be on it.
  const couldBePersonas = (id: string) =>
    delegatedThreadId.test(id) || (personaThreads?.has(id) ?? true);
  const lookUp = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
    personaThreads ??= new Set((yield* readPersonaThreads).map((row) => row.id));
    const found = new Set(ids.filter((id) => known.get(id)));
    const unknown = ids.filter((id) => !known.has(id));
    // In batches: SQLite limits the parameters of one statement.
    for (let start = 0; start < unknown.length; start += 500) {
      const rows = yield* sql<{ readonly id: string; readonly delegated: number }>`
        SELECT thread_id AS id,
          coalesce(json_extract(payload_json, '$.lineage.rootThreadId') GLOB 'persona-chat-*', 0)
            AS delegated
        FROM orchestration_v2_projection_threads
        WHERE thread_id IN ${sql.in(unknown.slice(start, start + 500))}
      `;
      for (const row of rows) {
        known.set(row.id, row.delegated === 1);
        if (row.delegated === 1) found.add(row.id);
      }
    }
    while (known.size > 5000) known.delete(known.keys().next().value!);
    return found;
  });
  const delegates: PersonaDelegates = (ids) =>
    Effect.flatMap(anyPersonaChat, (personas) =>
      personas
        ? lookUp(ids).pipe(
            Effect.orElseSucceed(
              () => new Set(ids.filter((id) => known.get(id) ?? couldBePersonas(id))),
            ),
          )
        : Effect.succeed(new Set<string>()),
    );
  return delegates;
});

/** Whether only the person may follow the thread with this id. */
const personOnlyThread = (threadId: string, delegatesOf: PersonaDelegates) =>
  isPrivateThread(threadId)
    ? Effect.succeed(true)
    : Effect.map(delegatesOf([threadId]), (delegates) => delegates.has(threadId));

const methods = ORCHESTRATION_V2_WS_METHODS;
const ownerMethods: ReadonlySet<string> = new Set([
  BANNERET_RECIPE_WS_METHODS.startSetup,
  BANNERET_RECIPE_WS_METHODS.readSetup,
  methods.getThreadProjection,
  methods.getTurnItem,
  methods.subscribeThread,
  methods.subscribePromptSuggestion,
  methods.subscribeCommandOutput,
  methods.searchThread,
  methods.searchThreadStream,
  methods.forceStopThread,
]);

const ownerCommands: ReadonlySet<string> = new Set([
  "message.dispatch",
  "thread.visit",
  "thread.mark-unread",
  "thread.delete",
  "thread.archive",
  "thread.unarchive",
  "thread.stop",
  "thread.model-selection.set",
  "thread.user-input.dismiss",
  "run.interrupt",
  "runtime-request.respond",
  "queued-run.cancel",
  "queued-run.edit",
  "queued-run.start",
]);

const threadKey = /(?:^thread$|threadIds?$)/i;

// Named RPC arguments can embed a thread reference in a command, a scope or a batch.
function namesThread(
  payload: unknown,
  matches: (id: string) => boolean,
  exact: (value: string) => boolean,
): boolean {
  if (typeof payload === "string") return matches(payload);
  if (Array.isArray(payload)) return payload.some((entry) => namesThread(entry, matches, exact));
  if (payload === null || typeof payload !== "object") return false;
  return Object.entries(payload).some(([key, value]) => {
    if (typeof value !== "string") return namesThread(value, matches, exact);
    return exact(value) || (threadKey.test(key) && matches(value));
  });
}

/** Every value in the arguments that could name a delegated thread. */
function threadRefs(payload: unknown, named = false, refs = new Set<string>()): Set<string> {
  if (typeof payload === "string") {
    if (named || payload.startsWith("thread:")) refs.add(payload);
  } else if (Array.isArray(payload)) {
    for (const entry of payload) threadRefs(entry, named, refs);
  } else if (payload !== null && typeof payload === "object") {
    for (const [key, value] of Object.entries(payload))
      threadRefs(value, threadKey.test(key), refs);
  }
  return refs;
}

const noDelegates: ReadonlySet<string> = new Set();

// A persona chat works like any chat for its person, but it never leaves its folder or this machine.
const relocating = /move|handoff|transfer|fork|guest|share(?!Reply)|continue|createFromThread/i;
export const relocatingCommands: ReadonlySet<string> = new Set([
  "thread.create",
  "thread.fork",
  "thread.workspace.move",
  "thread.project.adopt-folder",
  "thread.handoff.update",
  "thread.guest-share.open",
  "thread.guest-share.redeem",
]);

function commandType(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const command = "command" in payload ? payload.command : payload;
  return command && typeof command === "object" && "type" in command
    ? String(command.type)
    : undefined;
}

/** `delegates`: the persona chats' delegated threads among those the payload names. */
export function setupRpcAccess(
  method: string,
  payload: unknown,
  delegates = noDelegates,
): "public" | "owner" | "deny" {
  const isRecipeSetup = namesThread(payload, isRecipeSetupThread, (value) =>
    /^recipe-setup-[a-f0-9-]{36}$/.test(value),
  );
  if (!isRecipeSetup) {
    const isPersona = namesThread(
      payload,
      (id) => isPersonaChatThread(id) || delegates.has(id),
      (value) => /^persona-chat-[a-f0-9-]{36}$/.test(value) || delegates.has(value),
    );
    if (!isPersona) return "public";
    if (method === methods.dispatchCommand)
      return relocatingCommands.has(commandType(payload) ?? "") ? "deny" : "owner";
    return relocating.test(method) ? "deny" : "owner";
  }
  if (ownerMethods.has(method)) return "owner";
  if (method === methods.dispatchCommand && payload && typeof payload === "object") {
    const command = "command" in payload ? payload.command : payload;
    if (
      command &&
      typeof command === "object" &&
      "type" in command &&
      typeof command.type === "string" &&
      ownerCommands.has(command.type)
    )
      return "owner";
  }
  return "deny";
}

interface ThreadRow {
  readonly id: string;
  readonly projectId?: string | undefined;
  readonly lineage?: { readonly rootThreadId: string } | undefined;
}

const threadPlace = ({ id, projectId }: ThreadRow) => ({
  threadId: id,
  ...(projectId && { projectId }),
});

/**
 * The thread filter every list goes through: a private chat only for its person, and company work
 * only on a confirmed device.
 */
export const visibleThreads = <T extends ThreadRow>(threads: ReadonlyArray<T>, owner: boolean) =>
  reachableByDevice(owner ? threads : threads.filter(publicThread), threadPlace);

export const visibleProjects = <T extends { readonly id: string }>(projects: ReadonlyArray<T>) =>
  reachableByDevice(projects, (project) => ({ projectId: project.id }));

export const visibleSnapshot = <
  T extends {
    readonly threads: ReadonlyArray<ThreadRow>;
    readonly archivedThreads?: ReadonlyArray<ThreadRow>;
    readonly projects?: ReadonlyArray<{ readonly id: string }>;
  },
>(
  snapshot: T,
  owner: boolean,
) =>
  Effect.all([
    visibleThreads(snapshot.threads, owner),
    visibleThreads(snapshot.archivedThreads ?? [], owner),
    visibleProjects(snapshot.projects ?? []),
  ]).pipe(
    Effect.map(
      ([threads, archivedThreads, projects]) =>
        ({
          ...snapshot,
          threads,
          ...(snapshot.archivedThreads && { archivedThreads }),
          ...(snapshot.projects && { projects }),
        }) as T,
    ),
  );

function filterSetupShell(
  owner: Effect.Effect<boolean>,
  delegatesOf: PersonaDelegates,
  item: OrchestrationV2ShellStreamItem,
): Effect.Effect<ReadonlyArray<OrchestrationV2ShellStreamItem>> {
  const keep = Effect.fnUntraced(function* (
    personOnly: boolean,
    place?: Parameters<typeof withheldFromDevice>[0],
  ) {
    if (personOnly && !(yield* owner)) return [];
    return place && (yield* withheldFromDevice(place)) ? [] : [item];
  });
  switch (item.kind) {
    case "snapshot":
      return owner.pipe(
        Effect.flatMap((verified) => visibleSnapshot(item.snapshot, verified)),
        Effect.map((snapshot) => [{ ...item, snapshot }]),
      );
    case "thread.updated":
      return keep(!publicThread(item.thread), threadPlace(item.thread));
    case "thread.patched":
      return Effect.flatMap(personOnlyThread(item.threadId, delegatesOf), (personOnly) =>
        keep(personOnly, { threadId: item.threadId }),
      );
    case "project.updated":
      return keep(false, { projectId: item.project.id });
    // A removal carries only an id, and a removed thread can no longer be placed.
    case "thread.removed":
      return Effect.flatMap(personOnlyThread(item.threadId, delegatesOf), (personOnly) =>
        keep(personOnly),
      );
    default:
      return Effect.succeed([item]);
  }
}

// Untraced: it runs before every RPC, which has its own span.
export const guardSetupRpc = Effect.fnUntraced(function* <A, E, R>(
  method: string,
  payload: unknown,
  effect: Effect.Effect<A, E, R>,
  delegatesOf: PersonaDelegates,
) {
  const refs = [...threadRefs(payload)];
  const delegates = refs.length > 0 ? yield* delegatesOf(refs) : noDelegates;
  const access = setupRpcAccess(method, payload, delegates);
  if (access === "public") return yield* effect;
  const owner = yield* RecipeSetupOwner;
  if (access !== "owner" || !(yield* owner)) {
    return yield* new EnvironmentAuthorizationError({
      message: "This chat is private.",
      requiredScope: AuthOrchestrationReadScope,
    });
  }
  return yield* effect;
});

export function onlySetupOwnerShell<E, R>(
  stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
  owner: Effect.Effect<boolean>,
  delegatesOf: PersonaDelegates,
) {
  const filtered = stream.pipe(
    Stream.mapEffect((item) => filterSetupShell(owner, delegatesOf, item)),
    Stream.flatMap(Stream.fromIterable),
  );
  // The app reloads its list when told to: company work appears after the code, and leaves a
  // cached list when a role starts asking.
  const reload = Stream.fromEffect(deviceAccessChanges).pipe(
    Stream.as({ kind: "snapshot-required" } as const),
  );
  return Stream.merge(filtered, reload, { haltStrategy: "left" });
}

export function onlySetupOwnerSnapshot<
  T extends OrchestrationV2ThreadShellSnapshot | { readonly resumable: true },
>(snapshot: T) {
  if ("resumable" in snapshot) return Effect.succeed(snapshot);
  return Effect.gen(function* () {
    const owner = yield* RecipeSetupOwner;
    // The narrowing above makes `visibleSnapshot` infer its bound instead of the snapshot's type.
    return (yield* visibleSnapshot(snapshot, yield* owner)) as T;
  });
}

// A leading double slash is still a path to the HTTP router, not an authority.
const setupRequestUrl = (url: string) =>
  new URL(url.startsWith("/") ? "http://localhost" + url : url, "http://localhost");

function setupRequestNames(requestUrl: string) {
  const { pathname, searchParams } = setupRequestUrl(requestUrl);
  const parts = pathname.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const refs = threadRefs(Object.fromEntries(searchParams));
  parts.forEach((part, index) => {
    if (parts[index - 1] === "threads" || part.startsWith("thread:")) refs.add(part);
  });
  return { parts, named: [...parts, ...searchParams.values()], refs: [...refs] };
}

function setupHttpAccess(
  { parts, named }: ReturnType<typeof setupRequestNames>,
  delegates: ReadonlySet<string>,
): "public" | "owner" | "deny" {
  if (!named.some(isRecipeSetupThread))
    return named.some((id) => isPersonaChatThread(id) || delegates.has(id)) ? "owner" : "public";
  if (
    parts[1] === "api" &&
    parts[2] === "orchestration" &&
    parts[3] === "threads" &&
    isRecipeSetupThread(parts[4] ?? "") &&
    (parts.length === 5 || parts[5] === "bounded" || parts[5] === "history")
  )
    return "owner";
  return "deny";
}

export function withSetupHttpPrivacy<E, R>(
  request: { readonly url: string },
  owner: Effect.Effect<boolean>,
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  delegatesOf: PersonaDelegates,
) {
  const withOwner = effect.pipe(Effect.provideService(RecipeSetupOwner, owner));
  return Effect.gen(function* () {
    const names = setupRequestNames(request.url);
    const delegates = names.refs.length > 0 ? yield* delegatesOf(names.refs) : noDelegates;
    const access = setupHttpAccess(names, delegates);
    if (access === "public" || (access === "owner" && (yield* owner))) return yield* withOwner;
    return HttpServerResponse.jsonUnsafe({ reason: "thread_not_found" }, { status: 404 });
  });
}

export const protectSetupHttp = Effect.fnUntraced(function* (
  auth: Parameters<typeof isVerifiedPersonSession>[1],
) {
  const config = yield* Effect.serviceOption(ServerConfig);
  const delegatesOf = yield* makePersonaDelegates;
  return (
    request: { readonly url: string },
    session: Parameters<typeof isVerifiedPersonSession>[0],
  ) => {
    const ask = (check: typeof isVerifiedPersonSession, without: boolean) =>
      Option.isSome(config)
        ? check(session, auth).pipe(Effect.provideService(ServerConfig, config.value))
        : Effect.succeed(without);
    // Privacy first, so a private chat stays "not found" rather than "confirm this device".
    return <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      withSetupHttpPrivacy(
        request,
        ask(isVerifiedPersonSession, false),
        withDeviceHttpGate(request, ask(isUnconfirmedDevice, true), effect),
        delegatesOf,
      );
  };
});

export const onlySetupOwnerThread =
  (threadId: string, owner: Effect.Effect<boolean>, delegatesOf: PersonaDelegates) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>) =>
    Stream.unwrap(
      Effect.map(personOnlyThread(threadId, delegatesOf), (personOnly) =>
        personOnly ? stream.pipe(Stream.takeWhileEffect(() => owner)) : stream,
      ),
    );
