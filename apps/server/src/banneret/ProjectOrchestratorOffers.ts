// Banneret Hub: the offer of a project orchestrator (docs/hub/prd/PRD-ORCH-thread-header.md, R34 to R39).
// The main orchestrator may raise an offer for a project that has become heavy; only the person's click on
// the card designates a chat, through the same designation as the thread menu. State is a JSON file in the
// state dir, per workspace and project; nothing goes to a relay.
import {
  ProjectOrchestratorError,
  type ProjectId,
  type ProjectOrchestratorActInput,
  type ProjectOrchestratorList,
  type ProjectOrchestratorOffer,
  type ProjectOrchestratorRow,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const DAY = 86_400_000;
/** How long an answered offer stays in the person's list, as the one line the card shrinks to. */
const ANSWER_SHOWN_MS = DAY;

/** What makes a project heavy, and how long a project orchestrator may sit quiet before a demote is suggested. */
export const OFFER_THRESHOLDS = {
  agents: 3,
  spanDays: 2,
  watchedPullRequests: 2,
  quietDays: 14,
} as const;

/** What the Hub can count in a project, without reading anything anyone wrote. */
export interface ProjectFacts {
  /** Chats an agent started there, still open. */
  readonly agents: number;
  readonly firstStartedAt: number | null;
  readonly lastActivityAt: number | null;
  /** Chats with a watched pull request. */
  readonly watchedPullRequests: number;
  /** Agents with a turn running now. */
  readonly runningAgents: number;
}

/** R34: several agents started, work over days, or pull requests to watch. Never one quick request. */
export const heaviness = (facts: ProjectFacts, now: number) => {
  const spanDays =
    facts.firstStartedAt === null
      ? 0
      : Math.floor(((facts.lastActivityAt ?? now) - facts.firstStartedAt) / DAY);
  const reasons: string[] = [];
  if (facts.agents >= OFFER_THRESHOLDS.agents) reasons.push(`${facts.agents} agents started here`);
  if (facts.agents >= 2 && spanDays >= OFFER_THRESHOLDS.spanDays)
    reasons.push(`the work spans ${spanDays} days`);
  if (facts.watchedPullRequests >= OFFER_THRESHOLDS.watchedPullRequests)
    reasons.push(`${facts.watchedPullRequests} pull requests to watch`);
  return {
    heavy: reasons.length > 0,
    weight: facts.agents + facts.watchedPullRequests + spanDays,
    reasons,
  };
};

const OfferStatus = Schema.Literals(["open", "designated", "not_now", "never"]);
const StoredOffer = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  status: OfferStatus,
  reasons: Schema.Array(Schema.String),
  weight: Schema.Finite,
  createdAt: Schema.Finite,
  answeredAt: Schema.NullOr(Schema.Finite),
  chosenThread: Schema.NullOr(Schema.String),
});
const Entry = Schema.Struct({
  /** Offers stay off until the project's thread menu turns them back on. */
  never: Schema.Boolean,
  /** The weight when the person said Not now: offered again only when heavier. */
  notNowWeight: Schema.NullOr(Schema.Finite),
  /** When the person kept a quiet project orchestrator: the quiet clock starts again. */
  keptAt: Schema.NullOr(Schema.Finite),
  offer: Schema.NullOr(StoredOffer),
});
type Entry = typeof Entry.Type;
const FileSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Entry)),
);
type OfferFile = typeof FileSchema.Type;
const decodeFile = Schema.decodeEffect(FileSchema);
const encodeFile = Schema.encodeEffect(FileSchema);
const emptyEntry: Entry = { never: false, notNowWeight: null, keptAt: null, offer: null };

const lock = Semaphore.makeUnsafe(1);
const fileLocation = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "project-orchestrator-offers.json");
});
/** An unreadable file reads as empty: no offer is open and none is refused. */
const readFile = Effect.gen(function* () {
  const file = yield* fileLocation;
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) return {} as OfferFile;
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeFile),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("Project orchestrator offers unreadable", error),
        {} as OfferFile,
      ),
    ),
  );
});
const writeFile = Effect.fn("BanneretProjectOffers.write")(function* (next: OfferFile) {
  const file = yield* fileLocation;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* encodeFile(next));
  yield* retryLockedRename(fs.rename(file + ".new", file));
});
const changeEntry = (workspace: string, project: string, change: (entry: Entry) => Entry) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const all = yield* readFile;
      const next = change(all[workspace]?.[project] ?? emptyEntry);
      yield* writeFile({ ...all, [workspace]: { ...all[workspace], [project]: next } });
      return next;
    }),
  );

const isOfferError = Schema.is(ProjectOrchestratorError);
/** The check and the write share one lock, so two overlapping calls cannot both pass the check. */
const guardEntry = (
  workspace: string,
  project: string,
  change: (entry: Entry) => Entry | ProjectOrchestratorError,
) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const all = yield* readFile;
      const next = change(all[workspace]?.[project] ?? emptyEntry);
      if (isOfferError(next)) return yield* next;
      yield* writeFile({ ...all, [workspace]: { ...all[workspace], [project]: next } });
      return next;
    }),
  );

const fail = (code: ProjectOrchestratorError["code"], message: string) =>
  new ProjectOrchestratorError({ code, message });
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

export interface OfferScope {
  readonly key: string;
  readonly relayOrigin: string | undefined;
}

/** Everything the offer reads from the Hub, so the rules can be run against any world. */
export interface OfferDeps {
  /** The main and project designations of the workspace. */
  readonly designations: (scope: OfferScope) => Effect.Effect<{
    readonly main: ThreadId | null;
    readonly projects: Readonly<Record<string, ThreadId>>;
  }>;
  /** A real project of this workspace (never No project), or undefined. */
  readonly project: (
    scope: OfferScope,
    projectId: ProjectId,
  ) => Effect.Effect<{ readonly name: string } | undefined>;
  readonly facts: (
    projectId: ProjectId,
    orchestrators: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ProjectFacts>;
  /** The project's open chats a person may pick, newest first. */
  readonly chats: (
    projectId: ProjectId,
    except: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly id: ThreadId; readonly title: string; readonly updatedAt: number }>
  >;
  /** What the orchestrator's own thread shows. */
  readonly thread: (threadId: ThreadId) => Effect.Effect<
    | {
        readonly working: boolean;
        readonly needsYou: boolean;
        readonly updatedAt: number;
      }
    | undefined
  >;
  /** The person's designation: the same one the thread menu makes. */
  readonly designate: (
    scope: OfferScope,
    projectId: ProjectId,
    threadId: ThreadId | null,
  ) => Effect.Effect<void, ProjectOrchestratorError>;
  /** A new chat in the project, to become its orchestrator. */
  readonly create: (
    projectId: ProjectId,
    title: string,
  ) => Effect.Effect<ThreadId, ProjectOrchestratorError>;
  readonly discard: (threadId: ThreadId) => Effect.Effect<void>;
  /** The newest report that project's orchestrator `thread` raised, and nobody else. */
  readonly lastReportAt: (
    workspace: string,
    project: ProjectId,
    thread: ThreadId,
  ) => Effect.Effect<number | null>;
}

export const makeOffers = (deps: OfferDeps) => {
  const view = Effect.fn("BanneretProjectOffers.view")(function* (
    scope: OfferScope,
    projectId: ProjectId,
    name: string,
    entry: Entry,
    withChats: boolean,
  ): Effect.fn.Return<ProjectOrchestratorOffer | undefined> {
    const offer = entry.offer;
    if (offer === null) return undefined;
    const roles = yield* deps.designations(scope);
    const chats =
      withChats && offer.status === "open"
        ? (yield* deps.chats(
            projectId,
            [roles.main, ...Object.values(roles.projects)].filter(
              (id): id is ThreadId => id !== null,
            ),
          )).map((chat) => ({ ...chat, updatedAt: iso(chat.updatedAt) }))
        : [];
    return {
      id: offer.id as ProjectOrchestratorOffer["id"],
      workspace: scope.key,
      project: projectId,
      projectName: name,
      thread: offer.thread as ThreadId,
      status: offer.status,
      reasons: offer.reasons,
      createdAt: iso(offer.createdAt),
      answeredAt: offer.answeredAt === null ? null : iso(offer.answeredAt),
      chosenThread: offer.chosenThread as ThreadId | null,
      chats,
    };
  });

  const weightOf = Effect.fn("BanneretProjectOffers.weightOf")(function* (
    scope: OfferScope,
    projectId: ProjectId,
    now: number,
  ) {
    const roles = yield* deps.designations(scope);
    return heaviness(
      yield* deps.facts(
        projectId,
        [roles.main, ...Object.values(roles.projects)].filter((id): id is ThreadId => id !== null),
      ),
      now,
    ).weight;
  });

  /** The main orchestrator's offer. Refused unless the project is heavy, and never twice for the same weight. */
  const raise = Effect.fn("BanneretProjectOffers.raise")(function* (
    scope: OfferScope,
    caller: ThreadId,
    projectId: ProjectId,
  ) {
    const roles = yield* deps.designations(scope);
    if (roles.main !== caller)
      return yield* fail("invalid", "Only the main orchestrator offers a project orchestrator.");
    const project = yield* deps.project(scope, projectId);
    if (project === undefined)
      return yield* fail("not_found", "That is not a project of this workspace.");
    if (roles.projects[projectId] !== undefined)
      return yield* fail("invalid", "This project already has an orchestrator.");
    const now = yield* Clock.currentTimeMillis;
    const heavy = heaviness(
      yield* deps.facts(projectId, [roles.main, ...Object.values(roles.projects)]),
      now,
    );
    if (!heavy.heavy)
      return yield* fail(
        "invalid",
        "This project is not heavy yet: it needs several agents started, work over days, or pull requests to watch. Do not offer for one quick request.",
      );
    const id =
      "po_" + (yield* (yield* SecureRandom.SecureRandom).uuidV4()).replaceAll("-", "").slice(0, 24);
    // Never, an open card and Not now are checked where the card is written, so Never always wins.
    const saved = yield* guardEntry(scope.key, projectId, (current) => {
      if (current.never)
        return fail("invalid", "Your person chose never to be offered one for this project.");
      if (current.offer?.status === "open")
        return fail("invalid", "An offer is already waiting for your person's answer.");
      if (current.notNowWeight !== null && heavy.weight <= current.notNowWeight)
        return fail(
          "invalid",
          "Your person said not now. Offer again only when the project has grown heavier.",
        );
      return {
        ...current,
        offer: {
          id,
          thread: caller,
          status: "open",
          reasons: heavy.reasons,
          weight: heavy.weight,
          createdAt: now,
          answeredAt: null,
          chosenThread: null,
        },
      };
    });
    // The agent is told the card exists, never what the person's picker shows: those titles are other people's.
    return (yield* view(scope, projectId, project.name, saved, false))!;
  });

  const rows = Effect.fn("BanneretProjectOffers.rows")(function* (scope: OfferScope, now: number) {
    const roles = yield* deps.designations(scope);
    const all = (yield* readFile)[scope.key] ?? {};
    const out: ProjectOrchestratorRow[] = [];
    for (const [project, thread] of Object.entries(roles.projects)) {
      const projectId = project as ProjectId;
      const known = yield* deps.project(scope, projectId);
      const shell = yield* deps.thread(thread);
      if (known === undefined || shell === undefined) continue;
      const facts = yield* deps.facts(projectId, [thread]);
      const lastReport = yield* deps.lastReportAt(scope.key, projectId, thread);
      const quietSince = Math.max(
        lastReport ?? 0,
        facts.lastActivityAt ?? 0,
        shell.updatedAt,
        all[project]?.keptAt ?? 0,
      );
      out.push({
        project: projectId,
        projectName: known.name,
        thread,
        status: shell.needsYou ? "needs_you" : shell.working ? "working" : "idle",
        agents: facts.runningAgents,
        lastReportAt: lastReport === null ? null : iso(lastReport),
        suggestDemote:
          facts.runningAgents === 0 &&
          !shell.working &&
          now - quietSince >= OFFER_THRESHOLDS.quietDays * DAY,
      });
    }
    return out;
  });

  /** Whether an answered offer still has a line to show: recent, and not undone since. */
  const answerStands = (entry: Entry, designated: ThreadId | undefined, now: number): boolean => {
    const offer = entry.offer;
    if (offer === null || offer.answeredAt === null || now - offer.answeredAt >= ANSWER_SHOWN_MS)
      return false;
    if (offer.status === "never") return entry.never;
    if (offer.status === "designated") return designated === offer.chosenThread;
    return true;
  };

  const build = Effect.fn("BanneretProjectOffers.build")(function* (
    scope: OfferScope,
    forPerson: boolean,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const all = (yield* readFile)[scope.key] ?? {};
    const roles = yield* deps.designations(scope);
    const offers: ProjectOrchestratorOffer[] = [];
    for (const [project, entry] of Object.entries(all)) {
      if (
        entry.offer?.status !== "open" &&
        !(forPerson && answerStands(entry, roles.projects[project], now))
      )
        continue;
      const known = yield* deps.project(scope, project as ProjectId);
      const offer =
        known === undefined
          ? undefined
          : yield* view(scope, project as ProjectId, known.name, entry, forPerson);
      if (offer !== undefined) offers.push(offer);
    }
    return {
      offers,
      orchestrators: yield* rows(scope, now),
      neverFor: Object.entries(all)
        .filter(([, entry]) => entry.never)
        .map(([project]) => project as ProjectId),
    } satisfies ProjectOrchestratorList;
  });

  /** The person's own view, with the picker of chats. */
  const list = (scope: OfferScope) => build(scope, true);

  /** The main orchestrator's view: no chat titles, and only the workspace's main may read it. */
  const listForMain = Effect.fn("BanneretProjectOffers.listForMain")(function* (
    scope: OfferScope,
    caller: ThreadId,
  ) {
    if ((yield* deps.designations(scope)).main !== caller)
      return yield* fail("invalid", "Only the main orchestrator reads the project orchestrators.");
    return yield* build(scope, false);
  });

  /** The person's answer. Reached only from a person's session; no tool calls it. */
  const act = Effect.fn("BanneretProjectOffers.act")(function* (
    scope: OfferScope,
    input: ProjectOrchestratorActInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (input.kind === "offersOn") {
      yield* changeEntry(scope.key, input.projectId, (entry) => ({
        ...entry,
        never: false,
        notNowWeight: null,
      }));
      return yield* list(scope);
    }
    if (input.kind === "suggestion") {
      const roles = yield* deps.designations(scope);
      const thread = roles.projects[input.projectId];
      if (thread === undefined)
        return yield* fail("not_found", "That project has no orchestrator to demote or keep.");
      if (input.answer === "demote") yield* deps.designate(scope, input.projectId, null);
      else yield* changeEntry(scope.key, input.projectId, (entry) => ({ ...entry, keptAt: now }));
      return yield* list(scope);
    }
    const found = Object.entries((yield* readFile)[scope.key] ?? {}).find(
      ([, entry]) => entry.offer?.id === input.offerId,
    );
    if (found === undefined || found[1].offer?.status !== "open")
      return yield* fail("not_found", "That offer is no longer open.");
    const projectId = found[0] as ProjectId;
    const answer = input.answer;
    // Not now remembers how heavy the project is at the click, not when the card was raised.
    const weightNow = answer.choice === "not_now" ? yield* weightOf(scope, projectId, now) : 0;
    const close = (status: "designated" | "not_now" | "never", chosen: ThreadId | null) =>
      changeEntry(scope.key, projectId, (entry) => ({
        ...entry,
        never: status === "never" ? true : entry.never,
        notNowWeight: status === "not_now" ? weightNow : entry.notNowWeight,
        offer: entry.offer && {
          ...entry.offer,
          status,
          answeredAt: now,
          chosenThread: chosen,
        },
      }));
    if (answer.choice === "not_now") yield* close("not_now", null);
    else if (answer.choice === "never") yield* close("never", null);
    else {
      const roles = yield* deps.designations(scope);
      const known = yield* deps.project(scope, projectId);
      if (known === undefined) return yield* fail("not_found", "That project is gone.");
      if (roles.projects[projectId] !== undefined)
        return yield* fail("invalid", "This project already has an orchestrator.");
      if (answer.choice === "use_existing") {
        const taken = [roles.main, ...Object.values(roles.projects)];
        const chats = yield* deps.chats(
          projectId,
          taken.filter((id): id is ThreadId => id !== null),
        );
        if (!chats.some((chat) => chat.id === answer.threadId))
          return yield* fail("invalid", "Choose one of this project's chats.");
        yield* deps.designate(scope, projectId, answer.threadId);
        yield* close("designated", answer.threadId);
      } else {
        const created = yield* deps.create(projectId, `${known.name} orchestrator`);
        yield* deps
          .designate(scope, projectId, created)
          .pipe(Effect.tapError(() => deps.discard(created)));
        yield* close("designated", created);
      }
    }
    return yield* list(scope);
  });

  return { raise, list, listForMain, act };
};

export const offerRpcErrors = (error: unknown) =>
  isOfferError(error)
    ? error
    : fail("unavailable", "The project orchestrators could not be read or saved.");
