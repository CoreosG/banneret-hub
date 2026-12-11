// Banneret Hub: company personas for one joined relay. Screens send a narrow action; this builds the
// signed commands, keeps this machine's duty sessions in memory and beats them on a timer only.
// Duty session states: docs/hub/map/orchestrators.md, "Company personas". Imports nothing
// server-only, so browser tests run it against the fake relay.
import {
  PERSONA_PERMISSIONS,
  type PersonaBundle,
  PersonaCatalog,
  PersonaResult,
  PersonaHubBundleSettings,
  type PersonaCommand,
  type PersonaFeature,
  type PersonaHubAction,
  type PersonaHubHeldReport,
  type PersonaHubItem,
  type PersonaHubModel,
  type PersonaHubNote,
  type PersonaHubRequest,
  PersonaHubResult,
  type PersonaHubSettingsChange,
  type PersonaPermission,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Duration from "effect/Duration";

import {
  type DutyPlan,
  dutyPlan,
  dutySettingsOf,
  type HandOffEntry,
  handOffNote,
  subjectOf,
  withDutySettings,
} from "../personas/handOff.ts";
import { makeToolCallQueue, type SavedToolCalls } from "./PersonaToolCalls.ts";

/** What a duty heartbeat reports about this machine's provider usage. */
export interface DutyUsage {
  readonly exhausted: boolean;
  readonly usagePercent?: number;
}

/** What one duty has not posted, as saved for after a restart. */
export interface SavedOutbox {
  /** The person who held the duty; nobody else gets these back. */
  readonly operatorId: string;
  /** By request: the report held, or null once the holder posted or discarded it. */
  readonly reports: Readonly<Record<string, PersonaHubHeldReport | null>>;
}

/** The two signed calls the desk makes; the enrolment supplies them. */
export interface PersonaRelay {
  readonly get: (path: string) => Effect.Effect<{ readonly body: unknown }, PersonaCallError>;
  readonly post: (
    personaId: string,
    command: PersonaCommand,
  ) => Effect.Effect<{ readonly body: unknown }, PersonaCallError>;
  /** This machine's provider usage on a duty's model; without it a heartbeat reports none. */
  readonly usage?: (model: PersonaHubModel) => Effect.Effect<DutyUsage>;
  /** Whether this machine runs the duty loop. */
  readonly dutyLoop?: boolean;
  /** Where held reports outlast a restart; without it a restart loses them. */
  readonly saved?: {
    readonly read: (personaId: string) => Effect.Effect<SavedOutbox | null>;
    readonly write: (personaId: string, outbox: SavedOutbox | null) => Effect.Effect<void>;
  };
  /** Where unsent tool calls outlast a restart; without it a restart loses them. */
  readonly toolCalls?: {
    readonly read: Effect.Effect<SavedToolCalls | null>;
    readonly write: (calls: SavedToolCalls) => Effect.Effect<void>;
  };
}
export interface PersonaCallError {
  readonly status: number;
  readonly code: string;
}

type Result = Extract<PersonaResult, { op: string }>;
type Op<K extends Result["op"]> = Extract<Result, { op: K }>;
type Proof = Extract<PersonaCommand, { op: "heartbeat" }>["proof"];
interface Session {
  readonly proof: Proof;
  readonly operatorId: string;
  readonly operator: PersonaHubRequest["requester"];
  /** The hand-off note as last saved by a person, or as the duty started with it. */
  note: PersonaHubNote | undefined;
  /** What the duty loop has seen happen to each request since, added to the note it sends. */
  readonly log: Map<string, HandOffEntry>;
  readonly plan: DutyPlan;
  readonly outbox: DutyOutbox;
}
/**
 * What one duty has not posted yet. It ends with the duty, and so does what waits in it; a restart
 * is not an end, so the same person's next duty gets it back.
 */
interface DutyOutbox {
  readonly personaName: string;
  autoPost: boolean;
  /** By request: the report waiting for the holder, or null once they discarded or posted it. */
  readonly reports: Map<string, PersonaHubHeldReport | null>;
}
/** The verdict's words while the holder has not opted into auto-post: the run's own are not sent. */
const VERDICT = {
  accept: "The persona accepted this request.",
  refuse: "The persona declined this request.",
} as const;

/** One personal chat's persona, as the relay just admitted it. */
export interface PersonaChatContext {
  readonly personaName: string;
  readonly bundleHash: string;
  readonly bundle: typeof PersonaBundle.Type;
  /** The persona's shared memory, and this person's own notes it did not take. */
  readonly notes: ReadonlyArray<{ readonly text: string; readonly shared: boolean }>;
}

/** A built-in starting point: a persona's name and its first bundle. */
export interface PersonaTemplate {
  readonly id: string;
  readonly name: string;
  readonly bundle: typeof PersonaBundle.Type;
}

/** The canonical JSON (RFC 8785, for the values a bundle holds) whose SHA-256 is a bundle's hash. */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const fields = record(value);
  if (!fields) return JSON.stringify(value);
  return (
    "{" +
    Object.keys(fields)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonicalJson(fields[key]))
      .join(",") +
    "}"
  );
};
const sha256 = (text: string) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  });

/** A bundle's settings as the manager reads them; empty when it has none. */
const settingsText = (settings: object) =>
  Object.keys(settings).length > 0 ? JSON.stringify(settings, null, 2) : "";
const decodeBundleSettings = Schema.decodeUnknownOption(PersonaHubBundleSettings);
const bundleView = ({ bundleHash, bundle }: Extract<PersonaResult, { op: "bundle_content" }>) => ({
  hash: bundleHash,
  instructions: bundle.instructions,
  skills: bundle.skills,
  tools: bundle.tools,
  settings: settingsText(bundle.settings),
});

const decodeResult = Schema.decodeUnknownOption(PersonaResult);
const decodeCatalog = Schema.decodeUnknownOption(PersonaCatalog);
const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The `personas` capability, or null. Only version 1 with a positive whole timeout turns it on;
 * the permissions are the caller's known `persona.*` grants.
 */
export function readPersonaCapability(body: unknown): {
  readonly feature: PersonaFeature;
  readonly meId: string | undefined;
  readonly lateToolCalls?: true;
} | null {
  const fields = record(body);
  const personas = record(fields?.personas);
  const timeout = personas?.dutyTimeoutSeconds;
  if (
    personas?.version !== 1 ||
    typeof timeout !== "number" ||
    !Number.isSafeInteger(timeout) ||
    timeout <= 0
  )
    return null;
  const me = record(fields?.me);
  const granted = Array.isArray(me?.permissions) ? me.permissions : [];
  const permissions = PERSONA_PERMISSIONS.filter((name) =>
    granted.includes(`persona.${name}`),
  ) satisfies PersonaPermission[];
  return {
    ...(personas.lateToolCalls === true && { lateToolCalls: true as const }),
    feature: { dutyTimeoutSeconds: timeout, permissions },
    meId: typeof me?.id === "string" ? me.id : undefined,
  };
}

/** Heartbeats go out three times per hold timeout, and never more than once a second. */
export const heartbeatMillis = (feature: PersonaFeature) =>
  Math.max(1000, Math.floor((feature.dutyTimeoutSeconds * 1000) / 3));

/** The refusals a screen explains; every other answer fails closed as unavailable. */
export function refusal(error: PersonaCallError): PersonaHubResult {
  if (error.code === "persona_duty_held") return { kind: "held" };
  if (error.code === "persona_bundle_outdated") return { kind: "outdated" };
  if (error.code === "persona_model_not_allowed") return { kind: "modelNotAllowed" };
  if (error.code === "persona_decision_closed") return { kind: "closed" };
  if (error.code === "persona_grant_condition_failed") return { kind: "conditionFailed" };
  if (error.status === 403 && error.code === "forbidden") return { kind: "forbidden" };
  return { kind: "unavailable" };
}

const person = ({ id, login }: { id: string; login: string }) => ({ id, login });
const request = (row: Op<"request">["request"]): PersonaHubRequest => ({
  id: row.id,
  kind: row.kind,
  requestType: row.requestType,
  text: row.text,
  ...(row.repository && { repository: row.repository }),
  requester: person(row.requester),
  createdAt: row.createdAt,
  state: row.state,
});

/** A relay refusal, carried so one action can stop at the first refused call. */
export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  result: PersonaHubResult,
}) {}
const refused = (result: PersonaHubResult) => new Refused({ result });
/** The relay would not take what was written, as opposed to not answering. */
const textRefused = ({ result }: Refused) => result.kind === "secret" || result.kind === "invalid";
/** For what a person typed: the relay refusing it as such is worth saying. */
const typed = (error: PersonaCallError): PersonaHubResult => {
  if (error.code === "secret_detected") return { kind: "secret" };
  return error.status === 400 ? { kind: "invalid" } : refusal(error);
};

export function makePersonaDesk(relay: PersonaRelay) {
  let feature: PersonaFeature | null = null;
  let meId: string | undefined;
  let lateToolCalls = false;
  // Moves on every reset, so a call that started before one stores nothing after it.
  let generation = 0;
  const sessions = new Map<string, Session>();
  // Duties this machine let go because its usage ran out, until someone takes them again.
  const usedUp = new Set<string>();
  // Personal sessions, by chat. A restart forgets them and the next turn starts another.
  const chats = new Map<string, { readonly personaId: string; readonly proof: Proof }>();
  const toolCalls = makeToolCallQueue(relay);
  const admitted = (chatId: string, personaId: string, proof: Proof) => {
    chats.set(chatId, { personaId, proof });
    return toolCalls.admitted(chatId, { personaId, proof });
  };
  // One lock per persona: a slow assume of one persona never holds up another persona's renewal.
  const locks = new Map<string, Semaphore.Semaphore>();
  const lockFor = (personaId: string) => {
    const known = locks.get(personaId);
    if (known) return known;
    const made = Semaphore.makeUnsafe(1);
    locks.set(personaId, made);
    return made;
  };
  // Wakes the heartbeat loop: a new hold, a reloaded bundle or a changed interval renews at once.
  const wake = Effect.runSync(Queue.sliding<void>(1));
  const wakeLoop = () => void Queue.offerUnsafe(wake, undefined);
  // Tells the duty loop that a duty session ended, so it stops that duty's run at once.
  const dutyEnded = Effect.runSync(Queue.sliding<void>(1));
  // Duties that ended since the last save: what they held leaves the disk too.
  const ended = new Set<string>();
  const endSession = (personaId: string) => {
    if (!sessions.delete(personaId)) return;
    ended.add(personaId);
    Queue.offerUnsafe(dutyEnded, undefined);
  };
  const save = (personaId: string, session: Session) =>
    Effect.suspend(() =>
      relay.saved && sessions.get(personaId) === session
        ? relay.saved.write(personaId, {
            operatorId: session.operatorId,
            reports: Object.fromEntries(session.outbox.reports),
          })
        : Effect.void,
    );
  const forgetEnded = Effect.suspend(() =>
    Effect.forEach(
      [...ended],
      (personaId) =>
        lockFor(personaId).withPermits(1)(
          Effect.suspend(() =>
            ended.delete(personaId) && relay.saved
              ? relay.saved.write(personaId, null)
              : Effect.void,
          ),
        ),
      { discard: true },
    ),
  );

  const send = <K extends Result["op"]>(
    personaId: string,
    command: PersonaCommand,
    op: K,
    why: (error: PersonaCallError) => PersonaHubResult = refusal,
  ) =>
    relay.post(personaId, command).pipe(
      Effect.mapError((error) => refused(why(error))),
      Effect.flatMap(({ body }) => {
        const decoded = decodeResult(body);
        return Option.isSome(decoded) && decoded.value.op === op
          ? Effect.succeed(decoded.value as Op<K>)
          : Effect.fail(refused({ kind: "unavailable" }));
      }),
    );
  const proofOf = (personaId: string): Effect.Effect<Session, Refused> => {
    const session = sessions.get(personaId);
    return session ? Effect.succeed(session) : Effect.fail(refused({ kind: "notHolding" }));
  };
  const catalog = relay.get("/relay/v1/personas").pipe(
    Effect.mapError((error) => refused(refusal(error))),
    Effect.flatMap(({ body }) =>
      Option.match(decodeCatalog(body), {
        onNone: () => Effect.fail(refused({ kind: "unavailable" })),
        onSome: (value) => Effect.succeed(value.items),
      }),
    ),
  );
  type Entry = Effect.Success<typeof catalog>[number];

  /** The catalog entry as this machine sees it; drops a session the relay no longer holds. */
  const view = (entry: Entry): PersonaHubItem => {
    const session = sessions.get(entry.id);
    const duty = entry.duty;
    if (session && duty?.operator.id !== session.operatorId) endSession(entry.id);
    const mine = sessions.get(entry.id);
    const base = { id: entry.id, name: entry.name, ready: entry.approvedHash !== null };
    if (!duty)
      return {
        ...base,
        duty: { kind: "unheld" },
        ...(usedUp.has(entry.id) && { releasedForUsage: true }),
      };
    usedUp.delete(entry.id);
    const note = mine && handOffNote(mine.note, mine.log);
    return {
      ...base,
      duty: {
        kind: mine ? "you" : duty.operator.id === meId ? "elsewhere" : "other",
        holder: person(duty.operator),
        expiresAt: duty.expiresAt,
        stale: duty.stale,
        ...(duty.usagePercent !== undefined && { usagePercent: duty.usagePercent }),
      },
      ...(note && { note }),
      ...(mine && { model: mine.proof.model }),
    };
  };
  const entryOf = (personaId: string) =>
    Effect.flatMap(catalog, (items) => {
      const entry = items.find(({ id }) => id === personaId);
      return entry ? Effect.succeed(entry) : Effect.fail(refused({ kind: "unavailable" }));
    });
  const persona = (personaId: string) =>
    Effect.map(entryOf(personaId), (entry): PersonaHubResult => ({
      kind: "persona",
      item: view(entry),
    }));

  const assume = Effect.fn("BanneretPersonas.assume")(function* (
    personaId: string,
    model: PersonaHubModel,
  ) {
    const started = generation;
    const entry = yield* entryOf(personaId);
    if (entry.approvedHash === null) return yield* refused({ kind: "outdated" });
    const start = yield* send(
      personaId,
      { op: "start", mode: "duty", bundleHash: entry.approvedHash, model },
      "session",
    );
    const proof = {
      sessionId: start.session.sessionId,
      bundleHash: start.session.bundleHash,
      model: start.session.model,
    };
    const held = yield* send(personaId, { op: "assume", proof }, "duty").pipe(
      Effect.tapError(() =>
        // An unused duty session is ended at once instead of lingering on the relay.
        Effect.ignore(send(personaId, { op: "release", proof }, "duty")),
      ),
    );
    if (held.duty?.operator.id !== start.session.operator.id)
      return yield* refused({ kind: "held" });
    const state = yield* send(personaId, { op: "session_state", proof }, "session");
    // What this person's duty held before a restart comes back. A duty that ended here keeps nothing.
    const saved = relay.saved && !ended.has(personaId) ? yield* relay.saved.read(personaId) : null;
    if (started !== generation) return yield* refused({ kind: "unavailable" });
    endSession(personaId);
    ended.delete(personaId);
    const operatorId = start.session.operator.id;
    const kept = saved?.operatorId === operatorId ? Object.entries(saved.reports) : [];
    const session: Session = {
      proof,
      operatorId,
      operator: person(start.session.operator),
      note: state.note,
      log: new Map(),
      plan: dutyPlan(state.bundle.settings),
      outbox: { personaName: entry.name, autoPost: false, reports: new Map(kept) },
    };
    sessions.set(personaId, session);
    yield* save(personaId, session);
    // The first renewal goes out now, not after whatever the timer was sleeping on.
    wakeLoop();
    return yield* persona(personaId);
  });

  /**
   * One heartbeat, with this machine's usage. Reporting it exhausted makes the relay release the
   * duty, and its reply then names no holder. It carries the hand-off note whenever the duty loop
   * has added to it, so a duty that ends without a release still hands over.
   */
  const beat = Effect.fn("BanneretPersonas.beat")(function* (
    personaId: string,
    session: Session,
    proof: Proof,
    written?: PersonaHubNote,
  ) {
    const usage = relay.usage ? yield* relay.usage(proof.model) : { exhausted: false };
    const renew = (note: PersonaHubNote | undefined, why = refusal) =>
      send(personaId, { op: "heartbeat", proof, ...(note && { note }), ...usage }, "duty", why);
    const added =
      !written && session.log.size > 0 ? handOffNote(session.note, session.log) : undefined;
    const reply = yield* added
      ? // A note the relay will not take must not cost the duty its renewal.
        renew(added, typed).pipe(Effect.catchIf(textRefused, () => renew(undefined)))
      : renew(written);
    if (usage.exhausted) usedUp.add(personaId);
    return reply;
  });

  const reload = Effect.fn("BanneretPersonas.reload")(function* (personaId: string) {
    const session = yield* proofOf(personaId);
    const entry = yield* entryOf(personaId);
    if (entry.approvedHash === null) return yield* refused({ kind: "unavailable" });
    const { bundle } = yield* send(
      personaId,
      { op: "read_bundle", bundleHash: entry.approvedHash },
      "bundle_content",
    );
    const proof = { ...session.proof, bundleHash: entry.approvedHash };
    const reply = yield* beat(personaId, session, proof);
    if (sessions.get(personaId) === session) {
      if (reply.duty?.operator.id === session.operatorId)
        sessions.set(personaId, { ...session, proof, plan: dutyPlan(bundle.settings) });
      else endSession(personaId);
    }
    wakeLoop();
    return yield* persona(personaId);
  });

  const writeNote = Effect.fn("BanneretPersonas.writeNote")(function* (
    personaId: string,
    note: PersonaHubNote,
    release: boolean,
  ) {
    const session = yield* proofOf(personaId);
    const letGo = (written: PersonaHubNote, why = refusal) =>
      send(personaId, { op: "release", proof: session.proof, note: written }, "duty", why);
    // A release with nothing written keeps what the duty loop saw, instead of blanking it.
    const added =
      !note.goal && !note.done && !note.next && session.log.size > 0
        ? handOffNote(session.note, session.log)
        : undefined;
    const reply = release
      ? yield* (
          added
            ? letGo(added, typed).pipe(Effect.catchIf(textRefused, () => letGo(note)))
            : letGo(note)
        ).pipe(
          // Once the relay says the duty is released or not ours, renewing it would only fail;
          // a relay that cannot be reached keeps the session so the release can be tried again.
          Effect.tapError(({ result }) =>
            Effect.sync(() => {
              if (result.kind !== "unavailable" && sessions.get(personaId) === session)
                endSession(personaId);
            }),
          ),
        )
      : yield* beat(personaId, session, session.proof, note);
    if (release || reply.duty?.operator.id !== session.operatorId) endSession(personaId);
    else {
      session.note = note;
      session.log.clear();
    }
    return yield* persona(personaId);
  });

  const models = Effect.fn("BanneretPersonas.models")(function* (personaId: string) {
    const reply = yield* Effect.result(send(personaId, { op: "settings" }, "settings"));
    if (reply._tag === "Failure") {
      if (reply.failure.result.kind === "forbidden")
        return { kind: "models", models: null } as const;
      return yield* reply.failure;
    }
    const { models, minimumTier = 1 } = reply.success.config;
    return {
      kind: "models",
      // An empty list allows any model, so the screen offers this machine's own.
      models: models.length === 0 ? null : models.slice(minimumTier - 1),
    } as const;
  });

  const readSession = (personaId: string, command: PersonaCommand) =>
    relay.post(personaId, command).pipe(
      Effect.mapError((error) => refused(refusal(error))),
      Effect.flatMap(({ body }) => {
        const decoded = decodeResult(body);
        return Option.isSome(decoded) && decoded.value.op === "session"
          ? // The hash covers the bytes the relay sent, not what decoding kept of them.
            Effect.succeed({ ...decoded.value, sent: record(body)?.bundle })
          : Effect.fail(refused({ kind: "unavailable" }));
      }),
    );

  /** What a chat may run with, only if the session and the bundle it came with are the approved ones. */
  const admit = Effect.fn("BanneretPersonas.admit")(function* (
    mode: "personal" | "duty",
    personaName: string,
    approved: string,
    reply: Effect.Success<ReturnType<typeof readSession>>,
  ) {
    if (
      reply.session.mode !== mode ||
      reply.session.bundleHash !== approved ||
      (yield* sha256(canonicalJson(reply.sent))) !== approved
    )
      return yield* refused({ kind: "outdated" });
    return {
      personaName,
      bundleHash: approved,
      bundle: reply.bundle,
      notes: reply.memory.map(({ text, state }) => ({ text, shared: state === "shared" })),
    } satisfies PersonaChatContext;
  });

  /**
   * Admits one personal chat now: the relay checks the permission, the approved hash and the model,
   * and the bundle it returns must hash to that approved hash. A live session is reused; an ended
   * one, a new approved version or another model starts a new session.
   */
  const openChat = Effect.fn("BanneretPersonas.openChat")(function* (
    chatId: string,
    personaId: string,
    model: PersonaHubModel,
  ) {
    const started = generation;
    const entry = yield* entryOf(personaId);
    const approved = entry.approvedHash;
    if (approved === null) return yield* refused({ kind: "outdated" });
    const read = (command: PersonaCommand) => readSession(personaId, command);
    const known = chats.get(chatId);
    const live =
      known &&
      known.personaId === personaId &&
      known.proof.bundleHash === approved &&
      known.proof.model.provider === model.provider &&
      known.proof.model.id === model.id
        ? yield* read({ op: "session_state", proof: known.proof }).pipe(
            Effect.catchIf(
              (error) => error.result.kind === "forbidden",
              () => Effect.succeed(null),
            ),
          )
        : null;
    const reply =
      live ?? (yield* read({ op: "start", mode: "personal", bundleHash: approved, model }));
    const context = yield* admit("personal", entry.name, approved, reply);
    if (started !== generation) return yield* refused({ kind: "unavailable" });
    yield* admitted(chatId, personaId, {
      sessionId: reply.session.sessionId,
      bundleHash: approved,
      model,
    });
    return context;
  });

  /** The duty session a run was started under, refused once that duty has ended. */
  const sameDuty = (personaId: string, sessionId: string) =>
    proofOf(personaId).pipe(
      Effect.filterOrFail(
        (session) => session.proof.sessionId === sessionId,
        () => refused({ kind: "notHolding" }),
      ),
    );

  /** The same admission for one run of the duty loop, on the duty session that started it. */
  const openDutyRun = Effect.fn("BanneretPersonas.openDutyRun")(function* (
    chatId: string,
    personaId: string,
    model: PersonaHubModel,
    sessionId: string,
  ) {
    const { proof } = yield* sameDuty(personaId, sessionId);
    if (proof.model.provider !== model.provider || proof.model.id !== model.id)
      return yield* refused({ kind: "modelNotAllowed" });
    const entry = yield* entryOf(personaId);
    const approved = entry.approvedHash;
    if (approved === null) return yield* refused({ kind: "outdated" });
    const reply = yield* readSession(personaId, { op: "session_state", proof });
    const context = yield* admit("duty", entry.name, approved, reply);
    // The duty may have ended while the relay answered.
    yield* sameDuty(personaId, sessionId);
    yield* admitted(chatId, personaId, proof);
    return context;
  });

  /** Everything the settings screen shows. The relay refuses all of it without `persona.manage`. */
  const settings = Effect.fn("BanneretPersonas.settings")(function* (personaId: string) {
    const entry = yield* entryOf(personaId);
    const [{ config }, versions, memory, log] = yield* Effect.all(
      [
        send(personaId, { op: "settings" }, "settings"),
        send(personaId, { op: "bundles" }, "bundles"),
        send(personaId, { op: "memory_proposals" }, "memory_proposals"),
        send(personaId, { op: "audit" }, "audit"),
      ],
      { concurrency: "unbounded" },
    );
    const newest = versions.items.at(-1);
    const approved = versions.items.find(({ bundleHash }) => bundleHash === entry.approvedHash);
    const content = newest
      ? yield* send(
          personaId,
          { op: "read_bundle", bundleHash: newest.bundleHash },
          "bundle_content",
        )
      : null;
    return {
      kind: "settings",
      settings: {
        personaId,
        name: config.name,
        models: config.models,
        minimumTier: config.minimumTier ?? null,
        repositories: config.repositories,
        rules: config.requestPolicies,
        delegations: Object.entries(config.delegatePermissions).map(([permission, conditions]) => ({
          permission,
          conditions,
        })),
        bufferWhileHeld: config.bufferWhileHeld,
        showUsage: config.showUsage,
        approvedVersion: approved?.version ?? null,
        pending:
          newest && newest.version > (approved?.version ?? 0)
            ? { bundleHash: newest.bundleHash, version: newest.version }
            : null,
        bundle: content && {
          ...bundleView(content),
          ...(relay.dutyLoop && { duty: dutySettingsOf(content.bundle.settings) }),
        },
        earlierVersions: versions.items
          .slice(0, -1)
          .toReversed()
          .map(({ bundleHash, version, createdAt }) => ({ bundleHash, version, createdAt })),
        proposals: memory.items.map(({ id, text, operator }) => ({
          id,
          text,
          proposedBy: person(operator),
        })),
        // The newest fifty entries, newest first.
        activity: log.items
          .slice(-50)
          .toReversed()
          .map(({ id, action, target, operator, requester, at }) => ({
            id,
            action,
            ...(target?.kind === "tool" && { tool: target.name }),
            operator: person(operator),
            requester: person(requester),
            at,
          })),
      },
    } satisfies PersonaHubResult;
  });

  /** Reads the stored settings and writes them back with one change, keeping every other field. */
  const saveSettings = Effect.fn("BanneretPersonas.saveSettings")(function* (
    personaId: string,
    change: PersonaHubSettingsChange,
  ) {
    const { config } = yield* send(personaId, { op: "settings" }, "settings");
    const { minimumTier: storedTier, ...rest } = config;
    const tier = change.minimumTier === undefined ? storedTier : change.minimumTier;
    const models = change.models ?? config.models;
    // A tier is a place in the model list, so the list cannot be shorter than it.
    if (typeof tier === "number" && tier > models.length)
      return yield* refused({ kind: "invalid" });
    const { rule, removeRule } = change;
    // A new rule replaces the one for its request type and role.
    const kept = config.requestPolicies.filter((policy) =>
      [rule, removeRule].every(
        (gone) => policy.requestType !== gone?.requestType || policy.role !== gone.role,
      ),
    );
    yield* send(
      personaId,
      {
        op: "configure",
        config: {
          ...rest,
          name: change.name?.trim() ?? config.name,
          models,
          ...(tier !== undefined && tier !== null && { minimumTier: tier }),
          repositories: change.repositories ?? config.repositories,
          requestPolicies: rule ? [...kept, rule] : kept,
          delegatePermissions: change.delegations
            ? Object.fromEntries(
                change.delegations.map(({ permission, conditions }) => [
                  permission.trim(),
                  conditions,
                ]),
              )
            : config.delegatePermissions,
          bufferWhileHeld: change.bufferWhileHeld ?? config.bufferWhileHeld,
          showUsage: change.showUsage ?? config.showUsage,
        },
      },
      "configured",
      typed,
    );
    return yield* settings(personaId);
  });

  /** A new version of the bundle as edited. Nobody runs it until a manager approves it. */
  const saveBundle = Effect.fn("BanneretPersonas.saveBundle")(function* (
    personaId: string,
    edit: Extract<PersonaHubAction, { kind: "saveBundle" }>,
  ) {
    const versions = yield* send(personaId, { op: "bundles" }, "bundles");
    const newest = versions.items.at(-1);
    if (newest?.bundleHash !== edit.baseHash) return yield* refused({ kind: "changed" });
    // Nothing typed means no settings.
    const parsed = decodeBundleSettings(edit.settings.trim() || "{}");
    if (Option.isNone(parsed)) return yield* refused({ kind: "invalid" });
    const { instructions, skills, tools } = edit;
    const stored = yield* send(
      personaId,
      { op: "put_bundle", bundle: { instructions, skills, tools, settings: parsed.value } },
      "bundle",
      typed,
    );
    // The relay adds no version for content it already has, so the newest would not be this one.
    const earlier = versions.items.some(({ bundleHash }) => bundleHash === stored.bundleHash);
    if (earlier && stored.bundleHash !== edit.baseHash)
      return yield* refused({ kind: "duplicate" });
    return yield* settings(personaId);
  });

  /** A new version with the duty loop's two settings changed, and everything else kept. */
  const saveDutySettings = Effect.fn("BanneretPersonas.saveDutySettings")(function* (
    personaId: string,
    edit: Extract<PersonaHubAction, { kind: "saveDutySettings" }>,
  ) {
    const { items } = yield* send(personaId, { op: "bundles" }, "bundles");
    if (items.at(-1)?.bundleHash !== edit.baseHash) return yield* refused({ kind: "changed" });
    const { bundle } = yield* send(
      personaId,
      { op: "read_bundle", bundleHash: edit.baseHash },
      "bundle_content",
    );
    const before = dutySettingsOf(bundle.settings);
    if (before.watchMinutes === edit.watchMinutes && before.runsOn === edit.runsOn)
      return yield* settings(personaId);
    const next = withDutySettings(bundle.settings, edit);
    const put = (values: typeof bundle.settings) =>
      send(
        personaId,
        { op: "put_bundle", bundle: { ...bundle, settings: values } },
        "bundle",
        typed,
      );
    const stored = yield* put(next);
    // Going back to an earlier choice repeats an earlier version's content, which the relay does
    // not add again. The time of the save makes it a new one.
    if (items.some(({ bundleHash }) => bundleHash === stored.bundleHash))
      yield* put({ ...next, dutySavedAt: DateTime.formatIso(yield* DateTime.now) });
    return yield* settings(personaId);
  });

  /**
   * An earlier version's content as a new version, waiting for approval. The relay stores nothing
   * new for content it already has, so the copy's settings say which version it came from and which
   * it was restored over.
   */
  const restoreBundle = Effect.fn("BanneretPersonas.restoreBundle")(function* (
    personaId: string,
    bundleHash: string,
  ) {
    const { items } = yield* send(personaId, { op: "bundles" }, "bundles");
    const newest = items.at(-1);
    const from = items.find((item) => item.bundleHash === bundleHash);
    if (!newest || !from || from === newest) return yield* refused({ kind: "invalid" });
    const { bundle } = yield* send(personaId, { op: "read_bundle", bundleHash }, "bundle_content");
    const settingsAsRestored = {
      ...bundle.settings,
      restoredFromVersion: from.version,
      restoredOverVersion: newest.version,
    };
    yield* send(
      personaId,
      { op: "put_bundle", bundle: { ...bundle, settings: settingsAsRestored } },
      "bundle",
      typed,
    );
    return yield* settings(personaId);
  });

  /**
   * A new persona from a template, under the first unused id. Its bundle is stored and left
   * unapproved, so nobody can use it before a manager has read it.
   */
  const createFrom = Effect.fn("BanneretPersonas.create")(function* (template: PersonaTemplate) {
    const taken = new Set((yield* catalog).map(({ id }) => id));
    let count = 1;
    let personaId = template.id;
    while (taken.has(personaId)) personaId = `${template.id}-${++count}`;
    yield* send(
      personaId,
      {
        op: "configure",
        config: {
          name: count === 1 ? template.name : `${template.name} ${count}`,
          models: [],
          repositories: [],
          requestPolicies: [],
          bufferWhileHeld: false,
          showUsage: false,
          delegatePermissions: {},
        },
      },
      "configured",
      typed,
    );
    yield* send(personaId, { op: "put_bundle", bundle: template.bundle }, "bundle", typed);
    return { kind: "created", personaId } satisfies PersonaHubResult;
  });

  const approvals = Effect.gen(function* () {
    if (!feature?.permissions.includes("approve")) return { kind: "approvals", items: [] } as const;
    const items = yield* catalog;
    const lists = yield* Effect.forEach(items, (entry) =>
      send(entry.id, { op: "approvals" }, "approvals").pipe(
        Effect.map((reply) => ({
          personaId: entry.id,
          personaName: entry.name,
          requests: reply.requests.map(request),
          grants: reply.grants.map((grant) => ({
            id: grant.id,
            permission: grant.permission,
            requestId: grant.requestId,
            operator: person(grant.operator),
            requester: person(grant.requester),
            expiresAt: grant.expiresAt,
            scope:
              grant.scope.kind === "environment"
                ? { kind: "environment" as const, environmentId: grant.scope.environmentId }
                : {
                    kind: "pull_request" as const,
                    repository: grant.scope.repository,
                    number: grant.scope.number,
                    head: grant.scope.head,
                  },
            conditions: grant.conditions.map((condition) =>
              condition.kind === "requester_role"
                ? `requester_role:${condition.role}`
                : condition.kind,
            ),
          })),
        })),
      ),
    );
    return {
      kind: "approvals",
      items: lists.filter((list) => list.requests.length > 0 || list.grants.length > 0),
    } as const;
  });

  /** The notes waiting for a decision. Nothing without `persona.manage`, which the relay checks. */
  const memoryProposals = Effect.gen(function* () {
    if (!feature?.permissions.includes("manage"))
      return { kind: "memoryProposals", items: [] } as const;
    const personas = yield* catalog;
    const lists = yield* Effect.forEach(personas, (entry) =>
      send(entry.id, { op: "memory_proposals" }, "memory_proposals").pipe(
        Effect.map((reply) =>
          reply.items.map(({ id, text, operator }) => ({
            personaId: entry.id,
            personaName: entry.name,
            id,
            text,
            proposedBy: person(operator),
          })),
        ),
        // A persona the relay will not answer for does not hide the others' notes.
        Effect.orElseSucceed(() => []),
      ),
    );
    return { kind: "memoryProposals", items: lists.flat() } as const;
  });

  const judge = (
    personaId: string,
    proof: Proof,
    requestId: string,
    decision: "accept" | "refuse",
    reason: string,
  ) =>
    send(personaId, { op: "judge", proof, requestId, decision, reason }, "request").pipe(
      Effect.asVoid,
    );
  /** Posts the report that closes one accepted request. */
  const post = (personaId: string, proof: Proof, requestId: string, text: string) =>
    send(personaId, { op: "report", proof, requestId, text }, "report").pipe(Effect.asVoid);

  /**
   * Posts a report unless its request no longer waits for one. The relay takes one report for each
   * accepted request, so a post whose answer was lost shows here as done and is not sent again.
   * Reading the queue also brings back a request that a lapsed duty put back in line.
   */
  const postOnce = Effect.fnUntraced(function* (
    personaId: string,
    proof: Proof,
    requestId: string,
    text: string,
  ) {
    const { items } = yield* send(personaId, { op: "queue", proof }, "queue");
    if (!items.some((item) => item.id === requestId && item.state === "accepted"))
      return yield* refused({ kind: "closed" });
    yield* post(personaId, proof, requestId, text);
  });

  /** The holder's decision on one held report: post it as written, or drop it. */
  const decideReport = Effect.fn("BanneretPersonas.decideReport")(function* (
    personaId: string,
    requestId: string,
    publish: boolean,
  ) {
    const session = yield* proofOf(personaId);
    const report = session.outbox.reports.get(requestId);
    if (!report) return yield* refused({ kind: "closed" });
    const settled = Effect.suspend(() => {
      session.outbox.reports.set(requestId, null);
      return save(personaId, session);
    });
    if (publish)
      yield* (
        report.selfDirected
          ? send(
              personaId,
              { op: "report", proof: session.proof, text: report.text },
              "report",
            ).pipe(Effect.asVoid)
          : postOnce(personaId, session.proof, requestId, report.text)
      ).pipe(
        // A closed request can take no report; any other failure leaves it waiting.
        Effect.tapError(({ result }) => (result.kind === "closed" ? settled : Effect.void)),
      );
    yield* settled;
    if (!report.selfDirected)
      session.log.set(requestId, {
        status: publish ? "reported" : "discarded",
        subject: session.log.get(requestId)?.subject ?? `a request from ${report.requester.login}`,
      });
    return { kind: "decided" } satisfies PersonaHubResult;
  });

  /** Keeps one report for the holder, and posts it at once when they turned auto-post on. */
  const hold = (
    personaId: string,
    sessionId: string,
    report: Pick<
      PersonaHubHeldReport,
      "requestId" | "request" | "requester" | "text" | "selfDirected"
    >,
    held: (session: Session) => void = () => {},
  ) =>
    lockFor(personaId).withPermits(1)(
      Effect.gen(function* () {
        const session = yield* sameDuty(personaId, sessionId);
        const { outbox } = session;
        // Posted or discarded already.
        if (outbox.reports.get(report.requestId) === null) return;
        outbox.reports.set(report.requestId, {
          personaId,
          personaName: outbox.personaName,
          ...report,
          at: DateTime.formatIso(yield* DateTime.now),
        });
        held(session);
        // Saved before it is posted, so a restart in between loses nothing.
        yield* save(personaId, session);
        if (outbox.autoPost) yield* decideReport(personaId, report.requestId, true);
      }),
    );

  /** What the duty loop may do with the duties this machine holds. */
  const duty = {
    /** Who this machine holds the persona's duty as. */
    operator: (personaId: string) => sessions.get(personaId)?.operatorId,
    held: () =>
      [...sessions].map(([personaId, { proof, note, log, plan }]) => ({
        personaId,
        session: proof.sessionId,
        model: proof.model,
        note: handOffNote(note, log),
        ...plan,
      })),
    /** Resolves when a duty session ends: released, taken by someone else or expired. */
    ended: Queue.take(dutyEnded),
    /** Reading the queue also admits the requests that waited for a holder. */
    queue: (personaId: string) =>
      Effect.flatMap(proofOf(personaId), ({ proof }) =>
        send(personaId, { op: "queue", proof }, "queue"),
      ).pipe(Effect.map((reply) => reply.items.map(request))),
    open: (chatId: string, personaId: string, model: PersonaHubModel, sessionId: string) =>
      lockFor("chat:" + chatId).withPermits(1)(openDutyRun(chatId, personaId, model, sessionId)),
    // A run's answer goes out under the persona's lock and only on the session that started the
    // run, so nothing is sent once a release has gone through.
    judge: (
      personaId: string,
      sessionId: string,
      of: PersonaHubRequest,
      decision: "accept" | "refuse",
      reason: string,
    ) =>
      lockFor(personaId).withPermits(1)(
        Effect.gen(function* () {
          const { proof, outbox, log } = yield* sameDuty(personaId, sessionId);
          yield* judge(
            personaId,
            proof,
            of.id,
            decision,
            outbox.autoPost ? reason : VERDICT[decision],
          );
          log.set(of.id, {
            status: decision === "accept" ? "accepted" : "declined",
            subject: subjectOf(of),
          });
        }),
      ),
    /** One run's report on a request. */
    report: (personaId: string, sessionId: string, of: PersonaHubRequest, text: string) =>
      hold(
        personaId,
        sessionId,
        { requestId: of.id, request: of.text, requester: of.requester, text },
        ({ log }) => log.set(of.id, { status: "unposted", subject: subjectOf(of) }),
      ),
    /** What a scheduled check found. It answers no request, so the holder stands as who asked. */
    observed: (personaId: string, sessionId: string, id: string, text: string) =>
      Effect.flatMap(sameDuty(personaId, sessionId), ({ operator }) =>
        hold(personaId, sessionId, {
          requestId: id,
          request: "Scheduled check",
          requester: operator,
          text,
          selfDirected: true,
        }),
      ),
    /** True while an earlier check's finding still waits for the holder. */
    observationWaiting: (personaId: string) =>
      [...(sessions.get(personaId)?.outbox.reports.values() ?? [])].some(
        (report) => report?.selfDirected,
      ),
    /** Notes where a request stands, for the hand-off note. */
    mark: (
      personaId: string,
      sessionId: string,
      of: PersonaHubRequest,
      status: "working" | "waiting" | "unfinished",
    ) => {
      const session = sessions.get(personaId);
      if (session?.proof.sessionId === sessionId)
        session.log.set(of.id, { status, subject: subjectOf(of) });
    },
    /** True when this duty already has the request's report, so it is not done again. */
    reported: (personaId: string, requestId: string) =>
      sessions.get(personaId)?.outbox.reports.has(requestId) === true,
  };

  const heldReports = (): PersonaHubResult => ({
    kind: "heldReports",
    items: [...sessions.values()].flatMap(({ outbox }) =>
      [...outbox.reports.values()].filter((report) => report !== null),
    ),
    autoPost: [...sessions].filter(([, { outbox }]) => outbox.autoPost).map(([id]) => id),
    dutyLoop: relay.dutyLoop === true,
  });

  const act = (action: PersonaHubAction): Effect.Effect<PersonaHubResult, Refused> => {
    switch (action.kind) {
      case "catalog":
        return Effect.map(catalog, (items) => ({ kind: "catalog", items: items.map(view) }));
      case "models":
        return models(action.personaId);
      case "assume":
        return lockFor(action.personaId).withPermits(1)(assume(action.personaId, action.model));
      case "reload":
        return lockFor(action.personaId).withPermits(1)(reload(action.personaId));
      case "note":
      case "release":
        return lockFor(action.personaId).withPermits(1)(
          writeNote(action.personaId, action.note, action.kind === "release"),
        );
      case "queue":
        return Effect.map(duty.queue(action.personaId), (items) => ({ kind: "queue", items }));
      case "judge":
        return Effect.flatMap(proofOf(action.personaId), ({ proof }) =>
          judge(action.personaId, proof, action.requestId, action.decision, action.reason),
        ).pipe(Effect.as({ kind: "decided" }));
      case "heldReports":
        return Effect.sync(heldReports);
      case "postReport":
      case "discardReport":
        return lockFor(action.personaId).withPermits(1)(
          decideReport(action.personaId, action.requestId, action.kind === "postReport"),
        );
      case "setAutoPost":
        return lockFor(action.personaId).withPermits(1)(
          Effect.map(proofOf(action.personaId), ({ outbox }): PersonaHubResult => {
            outbox.autoPost = action.autoPost;
            return { kind: "decided" };
          }),
        );
      case "reports":
        return send(action.personaId, { op: "reports" }, "reports").pipe(
          Effect.map((reply) => ({
            kind: "reports",
            items: reply.items.toReversed().map((report) => ({
              id: report.id,
              text: report.text,
              at: report.at,
              operator: person(report.operator),
              requester: person(report.requester),
            })),
          })),
        );
      case "approvals":
        return approvals;
      case "decideRequest":
        return send(
          action.personaId,
          {
            op: "decide_request",
            requestId: action.requestId,
            decision: action.decision,
            reason: action.reason,
          },
          "request",
        ).pipe(Effect.as({ kind: "decided" }));
      // Personal chats need a thread, and the templates live on the server, so the server
      // handles these before the desk.
      case "startChat":
      case "chat":
      case "shareReply":
      case "proposeMemory":
      case "templates":
      case "useTemplate":
        return Effect.succeed({ kind: "unavailable" });
      case "memoryProposals":
        return memoryProposals;
      case "settings":
        return settings(action.personaId);
      case "saveSettings":
        return lockFor("config:" + action.personaId).withPermits(1)(
          saveSettings(action.personaId, action.change),
        );
      case "saveBundle":
        return lockFor("config:" + action.personaId).withPermits(1)(
          saveBundle(action.personaId, action),
        );
      case "bundleVersion":
        return send(
          action.personaId,
          { op: "read_bundle", bundleHash: action.bundleHash },
          "bundle_content",
        ).pipe(
          Effect.map((content): PersonaHubResult => ({
            kind: "bundleVersion",
            bundle: bundleView(content),
          })),
        );
      case "restoreBundle":
        return lockFor("config:" + action.personaId).withPermits(1)(
          restoreBundle(action.personaId, action.bundleHash),
        );
      case "saveDutySettings":
        return lockFor("config:" + action.personaId).withPermits(1)(
          saveDutySettings(action.personaId, action),
        );
      case "approveBundle":
        return send(
          action.personaId,
          { op: "approve_bundle", bundleHash: action.bundleHash },
          "bundle",
        ).pipe(Effect.andThen(settings(action.personaId)));
      case "decideMemory":
        return send(
          action.personaId,
          {
            op: "decide_memory",
            memoryId: action.memoryId,
            decision: action.decision,
            reason: "Reviewed in the Hub.",
          },
          "memory",
        ).pipe(Effect.andThen(settings(action.personaId)));
      case "decideGrant":
        return send(
          action.personaId,
          {
            op: "decide_grant",
            grantId: action.grantId,
            decision: action.decision,
            reason: action.reason,
          },
          "grant",
        ).pipe(Effect.as({ kind: "decided" }));
    }
  };

  /** One heartbeat for each duty this machine holds, each under its own persona's lock. */
  const heartbeat = Effect.suspend(() =>
    Effect.forEach(
      [...sessions],
      ([personaId, session]) =>
        lockFor(personaId).withPermits(1)(
          Effect.suspend(() =>
            // A note, release or reload that ran while this waited already settled the session.
            sessions.get(personaId) !== session
              ? Effect.void
              : beat(personaId, session, session.proof).pipe(
                  Effect.tap((reply) =>
                    Effect.sync(() => {
                      if (reply.duty?.operator.id !== session.operatorId) endSession(personaId);
                    }),
                  ),
                  Effect.catch(({ result }) =>
                    Effect.sync(() => {
                      // An out-of-date bundle keeps the session so the holder can load the approved
                      // one; a relay that cannot be reached keeps it for the next beat.
                      if (result.kind !== "outdated" && result.kind !== "unavailable")
                        endSession(personaId);
                    }),
                  ),
                ),
          ),
        ),
      { discard: true, concurrency: "unbounded" },
    ),
  );

  const reset = () => {
    generation += 1;
    for (const personaId of sessions.keys()) endSession(personaId);
    usedUp.clear();
    chats.clear();
  };

  const off = () => Effect.fail(refused({ kind: "forbidden" }));
  const open = (chatId: string, personaId: string, model: PersonaHubModel) =>
    Effect.suspend(() =>
      feature?.permissions.includes("use")
        ? lockFor("chat:" + chatId).withPermits(1)(openChat(chatId, personaId, model))
        : off(),
    );
  /** Admits the chat now and answers with the proof its next command acts under. */
  const chatProof = Effect.fnUntraced(function* (
    chatId: string,
    personaId: string,
    model: PersonaHubModel,
  ) {
    yield* open(chatId, personaId, model);
    const chat = chats.get(chatId);
    if (!chat) return yield* refused({ kind: "unavailable" });
    return chat.proof;
  });
  /** Personal chats: the server's side of `persona.use`. Refusals fail with the screen's result. */
  const personal = {
    open,
    /** Posts one reply the person chose to the persona's reports. */
    report: Effect.fn("BanneretPersonas.shareReply")(function* (
      chatId: string,
      personaId: string,
      model: PersonaHubModel,
      text: string,
    ) {
      const proof = yield* chatProof(chatId, personaId, model);
      yield* send(personaId, { op: "report", proof, text }, "report");
    }),
    /** Proposes a note for the persona's shared memory. A manager decides whether it is shared. */
    propose: Effect.fn("BanneretPersonas.proposeMemory")(function* (
      chatId: string,
      personaId: string,
      model: PersonaHubModel,
      text: string,
    ) {
      const proof = yield* chatProof(chatId, personaId, model);
      yield* send(personaId, { op: "propose_memory", proof, text }, "memory", typed);
    }),
    /**
     * Saves one tool call for the persona's audit log, by name only, until the relay has it. `use`
     * is the Hub's own id for the call; only its hash is sent.
     */
    toolUsed: Effect.fn("BanneretPersonas.toolUsed")(function* (
      chatId: string,
      tool: string,
      use: string,
    ) {
      const calledAt = DateTime.formatIso(yield* DateTime.now);
      yield* toolCalls.add(
        chatId,
        { callId: yield* sha256(use), calledAt, tool },
        chats.get(chatId),
      );
    }),
  };

  /** True while the company shows the person this machine is joined as holding the duty. */
  const seatHeld = (personaId: string, operatorId: string) =>
    Effect.map(
      entryOf(personaId),
      (entry) => operatorId === meId && entry.duty?.operator.id === operatorId,
    );
  /**
   * Duty runs the person's own other machine sends to this shared one. This machine holds no duty,
   * so the company admits each turn as a personal session of the person on duty.
   */
  const seat = {
    held: seatHeld,
    open: Effect.fn("BanneretPersonas.openSeatRun")(function* (
      chatId: string,
      personaId: string,
      model: PersonaHubModel,
      operatorId: string,
    ) {
      if (!(yield* seatHeld(personaId, operatorId))) return yield* refused({ kind: "notHolding" });
      const context = yield* open(chatId, personaId, model);
      if (dutyPlan(context.bundle.settings).runsOn !== "shared")
        return yield* refused({ kind: "forbidden" });
      // The run's report goes to whoever asked, so the person's own notes stay out of it.
      return { ...context, notes: context.notes.filter(({ shared }) => shared) };
    }),
  };

  return {
    /** Off until the relay advertises personas; refusals come back as results, never failures. */
    run: (action: PersonaHubAction): Effect.Effect<PersonaHubResult> =>
      feature === null
        ? Effect.succeed({ kind: "off" })
        : act(action).pipe(
            Effect.catch((refused) => Effect.succeed(refused.result)),
            Effect.tap(() => forgetEnded),
          ),
    /** Reads the capabilities document; withdrawing personas ends this machine's sessions. */
    capabilities: (body: unknown) => {
      const read = readPersonaCapability(body);
      if (read === null && feature !== null) reset();
      const changed = feature?.dutyTimeoutSeconds !== read?.feature.dutyTimeoutSeconds;
      feature = read?.feature ?? null;
      meId = read?.meId;
      lateToolCalls = read?.lateToolCalls === true;
      if (changed) wakeLoop();
      // The relay just answered, so whatever waited for it can go now.
      if (feature) toolCalls.wake();
    },
    feature: () => feature,
    /** Adds a persona from a template (`persona.manage`). */
    create: (template: PersonaTemplate): Effect.Effect<PersonaHubResult> =>
      feature === null
        ? Effect.succeed({ kind: "off" })
        : lockFor("create")
            .withPermits(1)(createFrom(template))
            .pipe(Effect.catch((refused) => Effect.succeed(refused.result))),
    heartbeat: heartbeat.pipe(Effect.andThen(forgetEnded)),
    /** Sends the tool calls the relay has not recorded; none while personas are off. */
    sendToolCalls: Effect.suspend(() =>
      feature === null ? Effect.void : toolCalls.send(lateToolCalls),
    ),
    /** Resolves when a tool call was saved, or the relay answered again. */
    toolCallsWaiting: toolCalls.woken,
    personal,
    duty,
    seat,
    /** Waits one heartbeat interval; while personas are off it waits a minute. */
    interval: () => (feature === null ? 60_000 : heartbeatMillis(feature)),
    /** Resolves when something asks for a beat now (a new hold, a reload, a changed interval). */
    woken: Queue.take(wake),
    reset: Effect.suspend(() => {
      reset();
      feature = null;
      meId = undefined;
      return forgetEnded;
    }),
  };
}
export type PersonaDesk = ReturnType<typeof makePersonaDesk>;

/**
 * Sends saved tool calls as they arrive, and every minute while some are left. The first round after
 * a start sends what the last run could not.
 */
export const runPersonaToolCalls = (desk: PersonaDesk) =>
  Effect.forever(
    Effect.raceFirst(Effect.sleep(Duration.minutes(1)), desk.toolCallsWaiting).pipe(
      Effect.andThen(desk.sendToolCalls),
    ),
  );

/**
 * The heartbeat loop: waits one interval, or less when the desk asks for a beat now, then beats.
 * The interval is read again each round, so turning personas on or changing the hold timeout takes
 * effect at once instead of after the old, longer sleep.
 */
export const runPersonaHeartbeats = (desk: PersonaDesk) =>
  Effect.forever(
    Effect.raceFirst(
      Effect.suspend(() => Effect.sleep(Duration.millis(desk.interval()))),
      desk.woken,
    ).pipe(Effect.andThen(desk.heartbeat)),
  );
