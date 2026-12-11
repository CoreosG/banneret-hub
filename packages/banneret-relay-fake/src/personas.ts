// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Node-only relay conformance fixture.
import * as NodeCrypto from "node:crypto";
import type { PersonaCommand, PersonaResult } from "@t3tools/contracts";

type Input<K extends PersonaCommand["op"]> = Extract<PersonaCommand, { op: K }>;
type Output<K extends PersonaResult["op"]> = Extract<PersonaResult, { op: K }>;
type Config = Input<"configure">["config"];
type Proof = Input<"act">["proof"];
type Session = Output<"session">["session"];
type Actor = Session["operator"];
type Request = Output<"request">["request"];
type Grant = Output<"grant">["grant"];
type Scope = Grant["scope"];
type PullRequestScope = Extract<Scope, { kind: "pull_request" }>;
type AgentSession = {
  id: string;
  ownerId: string;
  machineId: string;
  secretDigest: Buffer;
};
type Audit = Output<"recorded">["audit"];
type ErrorCode =
  | "malformed"
  | "forbidden"
  | "not_found"
  | "persona_bundle_outdated"
  | "persona_model_not_allowed"
  | "persona_machine_not_allowed"
  | "persona_duty_held"
  | "persona_decision_closed"
  | "persona_grant_condition_failed"
  | "chat_dm_restricted";

export interface FakePersonaOptions {
  readonly dutyTimeoutSeconds?: number;
  /** False stands for a relay from before late tool calls: no flag, and the fields are refused. */
  readonly lateToolCalls?: boolean;
  /** False stands for a relay without the machine rule: no flag, and the fields are refused. */
  readonly dutyRunsOn?: boolean;
  /** False stands for a relay without runs: no flag, and `start_run` and `runProof` are refused. */
  readonly dutyRuns?: boolean;
  readonly clock?: () => number;
  readonly change?: (
    scope: PullRequestScope,
  ) => { head: string; checksPassed: boolean; reviewClear: boolean; upToDate: boolean } | undefined;
}

interface Access {
  fail(code: ErrorCode, message: string): never;
  has(id: string, permission: string): boolean;
  role(id: string): string | undefined;
  repo(id: string, repository: string): boolean;
  channel(id: string, channelId: string): "channel" | "dm" | undefined;
  canUseAgent(id: string, machineId: string, agentId: string, environmentId?: string): boolean;
  ownsAgent(id: string, agentId: string, environmentId?: string): boolean;
  canReadSource(id: string, source: NonNullable<Request["source"]>): boolean;
  machineActive(id: string): boolean;
  /** Whether this machine is one of the person's seats or running sandboxes. */
  machineKind(personId: string, machineId: string): "shared" | "sandbox" | undefined;
  scan(...fields: readonly unknown[]): void;
}

interface Persona {
  config: Config;
  bundles: Map<string, Input<"put_bundle">["bundle"]>;
  /** When each bundle was first stored; their order is the version numbers. */
  bundleTimes: Map<string, string>;
  approvedHash: string | null;
  sessions: Map<string, { view: Session; machineId: string }>;
  duty?: { sessionId: string; deadline: number; usagePercent?: number | undefined };
  note: NonNullable<Output<"session">["note"]>;
  requests: Map<string, Request>;
  resume: Set<string>;
  reports: Output<"report">["report"][];
  audit: Audit[];
  /** Every session ever started, ended ones included: a late `tool_used` is checked against it. */
  started: Map<string, { readonly view: Session; readonly machineId: string }>;
  /** The audit entry each `tool_used` call id wrote, by session and call id. */
  toolCalls: Map<string, Audit>;
  /** By run id. `machineId` is set by the first machine that reads the run's session. */
  runs: Map<
    string,
    {
      sessionId: string;
      phase: Input<"start_run">["phase"];
      secretDigest: Buffer;
      machineId?: string;
    }
  >;
  memory: Map<string, Output<"memory">["memory"]>;
  grants: Map<string, { view: Grant; proof: Proof }>;
}

const id = () => NodeCrypto.randomBytes(32).toString("hex");
const digest = (secret: string) => NodeCrypto.createHash("sha256").update(secret).digest();
const iso = (ms: number) => new Date(ms).toISOString();
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonical(record[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
};

export function createPersonas(options: FakePersonaOptions, access: Access) {
  const lateToolCalls = options.lateToolCalls ?? true;
  const dutyRunsOn = options.dutyRunsOn ?? true;
  const dutyRuns = options.dutyRuns ?? true;
  const personas = new Map<string, Persona>();
  const agentSessions = new Map<string, AgentSession>();
  const observeHead = (repository: string, number: number, head: string) => {
    for (const p of personas.values()) {
      for (const grant of p.grants.values()) {
        const { scope, state } = grant.view;
        if (
          (state === "proposed" || state === "active") &&
          scope.kind === "pull_request" &&
          scope.repository === repository &&
          scope.number === number &&
          scope.head !== head
        )
          grant.view = { ...grant.view, state: "void" };
      }
    }
  };
  const readChange = (scope: PullRequestScope) => {
    const change = options.change?.(scope);
    if (change) observeHead(scope.repository, scope.number, change.head);
    return change;
  };
  const now = options.clock ?? Date.now;
  const dutyTimeoutSeconds = options.dutyTimeoutSeconds ?? 60;
  if (!Number.isSafeInteger(dutyTimeoutSeconds) || dutyTimeoutSeconds <= 0)
    throw new RangeError("The persona duty timeout must be a positive number of seconds.");
  const modePermission = (mode: Session["mode"]) =>
    mode === "duty" ? "persona.assume" : "persona.use";
  const requirePermission = (actor: Actor, permission: string) => {
    if (!access.has(actor.id, permission)) access.fail("forbidden", "Requires " + permission + ".");
  };
  const requireRepository = (p: Persona, actor: Actor, repository: string) => {
    if (!p.config.repositories.includes(repository) || !access.repo(actor.id, repository))
      access.fail("forbidden", "Repository is outside the persona's scope.");
  };
  const allowedModel = (p: Persona, model: Proof["model"]) => {
    const tier =
      p.config.models.findIndex(
        ({ provider, id }) => provider === model.provider && id === model.id,
      ) + 1;
    return p.config.models.length === 0 || tier >= (p.config.minimumTier ?? 1);
  };
  const checkProof = (p: Persona, proof: Pick<Proof, "bundleHash" | "model">) => {
    if (p.approvedHash !== proof.bundleHash)
      access.fail("persona_bundle_outdated", "Persona bundle is out of date.");
    if (!allowedModel(p, proof.model))
      access.fail("persona_model_not_allowed", "Model not allowed for this persona.");
  };
  const dropDuty = (p: Persona) => {
    if (!p.duty) return;
    p.sessions.delete(p.duty.sessionId);
    delete p.duty;
    for (const [id, request] of p.requests) {
      if (request.state === "accepted") p.resume.add(id);
      if (request.state === "accepted" || request.state === "judging")
        p.requests.set(id, { ...request, state: "queued" });
    }
  };
  const duty = (p: Persona): Output<"duty">["duty"] => {
    const held = p.duty;
    if (!held) return null;
    const session = p.sessions.get(held.sessionId)?.view;
    if (
      !session ||
      held.deadline <= now() ||
      !access.has(session.operator.id, "persona.assume") ||
      !access.machineActive(p.sessions.get(held.sessionId)!.machineId)
    ) {
      dropDuty(p);
      return null;
    }
    return {
      operator: session.operator,
      expiresAt: iso(held.deadline),
      stale: session.bundleHash !== p.approvedHash || !allowedModel(p, session.model),
      ...(p.config.showUsage &&
        held.usagePercent !== undefined && { usagePercent: held.usagePercent }),
    };
  };
  const entry = (id: string, p: Persona): Output<"configured">["persona"] => ({
    id,
    name: p.config.name,
    approvedHash: p.approvedHash,
    identity: { provider: "fake", id: "persona:" + id },
    duty: duty(p),
  });
  const putRequest = (
    p: Persona,
    requester: Actor,
    input: Input<"request">["request"],
  ): Request => {
    if (!p.approvedHash) access.fail("forbidden", "This persona needs an approved bundle.");
    if (input.source && !access.canReadSource(requester.id, input.source))
      access.fail("forbidden", "Choose a channel the requester can read.");
    if (input.kind === "mention" && !input.source)
      access.fail("malformed", "A mention needs a channel message.");
    if (input.repository) requireRepository(p, requester, input.repository);
    const previous =
      input.source &&
      [...p.requests.values()].find(
        (request) =>
          request.source?.channelId === input.source?.channelId &&
          request.source?.messageId === input.source?.messageId,
      );
    if (previous) {
      if (previous.requester.id !== requester.id)
        access.fail("forbidden", "This mention belongs to someone else.");
      return previous;
    }
    const handling = policy(p, input.requestType, requester.id);
    const holder = duty(p);
    const state =
      handling === "approval"
        ? "awaiting_approval"
        : !holder || holder.stale || p.config.bufferWhileHeld
          ? "queued"
          : handling === "auto"
            ? "accepted"
            : "judging";
    const request = { ...input, id: id(), requester, state, createdAt: iso(now()) } as const;
    p.requests.set(request.id, request);
    return request;
  };
  const policy = (p: Persona, type: string, requester: string) =>
    p.config.requestPolicies.find(
      ({ requestType, role }) => requestType === type && role === access.role(requester),
    )?.handling ?? "approval";
  const canRead = (p: Persona, id: string, request: Request) =>
    (!request.source || access.canReadSource(id, request.source)) &&
    (!request.repository ||
      (p.config.repositories.includes(request.repository) && access.repo(id, request.repository)));
  const approvalItems = (p: Persona, reader: string) =>
    [...p.requests.values()].filter(
      (row) => row.state === "awaiting_approval" && canRead(p, reader, row),
    );
  const canApproveGrant = (p: Persona, actor: Actor, grant: Grant) => {
    const request = p.requests.get(grant.requestId);
    return (
      !!request &&
      canRead(p, actor.id, request) &&
      (grant.scope.kind !== "pull_request" ||
        canRead(p, actor.id, { ...request, repository: grant.scope.repository }))
    );
  };
  const checkGrant = (
    p: Persona,
    operator: Actor,
    requester: Actor,
    input: Grant | Input<"propose_grant">["grant"],
  ) => {
    if (Date.parse(input.expiresAt) <= now())
      access.fail("persona_grant_condition_failed", "The grant has expired.");
    const companyConditions = Object.hasOwn(p.config.delegatePermissions, input.permission)
      ? p.config.delegatePermissions[input.permission]
      : undefined;
    if (!companyConditions || !access.has(operator.id, input.permission))
      return access.fail("forbidden", "The persona cannot delegate this permission.");
    const scope = input.scope;
    const recipient = agentSessions.get(input.agentId);
    if (
      recipient?.id !== input.agentSessionId ||
      recipient.ownerId !== requester.id ||
      !access.ownsAgent(
        requester.id,
        input.agentId,
        scope.kind === "environment" ? scope.environmentId : undefined,
      )
    )
      access.fail("forbidden", "Choose an agent owned by the requester and in scope.");
    const change = scope.kind === "pull_request" ? readChange(scope) : undefined;
    if (scope.kind === "pull_request") {
      requireRepository(p, operator, scope.repository);
      requireRepository(p, requester, scope.repository);
      if (change?.head !== scope.head)
        access.fail(
          "persona_grant_condition_failed",
          "The pull request head changed or could not be verified.",
        );
    }
    const conditions = [
      ...new Map(
        [...companyConditions, ...input.conditions].map((condition) => [
          canonical(condition),
          condition,
        ]),
      ).values(),
    ];
    for (const condition of conditions) {
      const passed =
        condition.kind === "requester_role"
          ? access.role(requester.id) === condition.role
          : condition.kind === "checks_passed"
            ? change?.checksPassed
            : condition.kind === "review_clear"
              ? change?.reviewClear
              : change?.upToDate;
      if (!passed)
        access.fail(
          "persona_grant_condition_failed",
          "Grant condition failed: " + condition.kind + ".",
        );
    }
    return conditions;
  };

  function run(
    personaId: string,
    actor: Actor,
    machineId: string,
    input: PersonaCommand,
  ): PersonaResult {
    const op = input.op;
    if (
      (!dutyRunsOn &&
        ((input.op === "put_bundle" && input.bundle.dutyRunsOn !== undefined) ||
          (input.op === "session_state" && "phase" in input))) ||
      (!dutyRuns && (input.op === "start_run" || "runProof" in input))
    )
      access.fail("malformed", "Unknown field.");
    let p = personas.get(personaId);
    if (op === "configure") {
      requirePermission(actor, "persona.manage");
      const { config } = input;
      if (config.minimumTier !== undefined && config.minimumTier > config.models.length)
        access.fail("malformed", "Choose a minimum tier in the model list.");
      if (p) p.config = config;
      else {
        p = {
          config,
          bundles: new Map(),
          bundleTimes: new Map(),
          approvedHash: null,
          sessions: new Map(),
          note: { goal: "", done: "", next: "" },
          requests: new Map(),
          resume: new Set(),
          reports: [],
          audit: [],
          started: new Map(),
          toolCalls: new Map(),
          runs: new Map(),
          memory: new Map(),
          grants: new Map(),
        };
        personas.set(personaId, p);
      }
    }
    if (!p) return access.fail("not_found", "Unknown persona.");
    duty(p);
    const record = (
      requester = actor,
      requestId?: string,
      target?: Audit["target"],
      calledAt?: string,
      dutySessionId?: string,
    ): Audit => {
      const item = {
        id: id(),
        action: op,
        operator: actor,
        requester,
        at: iso(now()),
        ...(calledAt && { calledAt }),
        ...(requestId && { requestId }),
        ...(target && { target }),
        ...(dutySessionId && { dutySessionId }),
      };
      p.audit.push(item);
      return item;
    };
    const getRequest = (requestId: string) =>
      p.requests.get(requestId) ?? access.fail("not_found", "Unknown request.");
    const getGrant = (grantId: string) =>
      p.grants.get(grantId) ?? access.fail("not_found", "Unknown grant.");
    const decide = (
      request: Request,
      allowed: Request["state"],
      decision: "accept" | "refuse",
      reason: string,
    ): PersonaResult => {
      if (request.state !== allowed)
        access.fail(
          "persona_decision_closed",
          "This request is no longer waiting for that decision.",
        );
      const row = {
        ...request,
        state: decision === "accept" ? "accepted" : "refused",
        decision: { by: actor, reason },
      } as const;
      p.requests.set(row.id, row);
      record(row.requester, row.id);
      return { op: "request", request: row };
    };
    const sessionState = (session: Session): PersonaResult => ({
      op: "session",
      session,
      bundle: p.bundles.get(session.bundleHash)!,
      ...(p.duty?.sessionId === session.sessionId && { note: p.note }),
      memory: [...p.memory.values()].filter(
        ({ state, operator }) =>
          state === "shared" || (session.mode === "personal" && operator.id === actor.id),
      ),
    });

    if (op === "configure") {
      record();
      return { op: "configured", persona: entry(personaId, p) };
    }
    if (
      op === "settings" ||
      op === "put_bundle" ||
      op === "approve_bundle" ||
      op === "bundles" ||
      op === "audit" ||
      op === "memory_proposals" ||
      op === "decide_memory"
    )
      requirePermission(actor, "persona.manage");
    switch (op) {
      case "settings":
        return { op, config: p.config };
      case "put_bundle": {
        access.scan(input.bundle);
        const bundleHash = NodeCrypto.createHash("sha256")
          .update(canonical(input.bundle))
          .digest("hex");
        p.bundles.set(bundleHash, input.bundle);
        if (!p.bundleTimes.has(bundleHash)) p.bundleTimes.set(bundleHash, iso(now()));
        record();
        return { op: "bundle", bundleHash };
      }
      case "bundles":
        return {
          op,
          items: [...p.bundleTimes].map(([bundleHash, createdAt], index) => ({
            bundleHash,
            version: index + 1,
            createdAt,
          })),
        };
      case "approve_bundle":
        if (!p.bundles.has(input.bundleHash)) access.fail("not_found", "Unknown bundle.");
        p.approvedHash = input.bundleHash;
        record();
        return { op: "bundle", bundleHash: input.bundleHash };
      case "read_bundle": {
        const { bundleHash } = input;
        if (
          !access.has(actor.id, "persona.manage") &&
          (p.approvedHash !== bundleHash ||
            (!access.has(actor.id, "persona.assume") && !access.has(actor.id, "persona.use")))
        )
          access.fail("forbidden", "You cannot read this bundle.");
        const bundle = p.bundles.get(bundleHash) ?? access.fail("not_found", "Unknown bundle.");
        return { op: "bundle_content", bundleHash, bundle };
      }
      case "start": {
        requirePermission(actor, modePermission(input.mode));
        checkProof(p, input);
        const session = {
          sessionId: id(),
          bundleHash: input.bundleHash,
          model: input.model,
          mode: input.mode,
          operator: actor,
        };
        p.sessions.set(session.sessionId, { view: session, machineId });
        p.started.set(session.sessionId, { view: session, machineId });
        record();
        return sessionState(session);
      }
      case "request": {
        if (input.request.kind !== "request")
          access.fail("malformed", "Mention a persona in a channel message.");
        access.scan(input.request);
        const request = putRequest(p, actor, input.request);
        record(actor, request.id);
        return { op, request };
      }
      case "reports":
        requirePermission(actor, "persona.reports");
        return { op, items: p.reports };
      case "audit":
        return { op, items: p.audit };
      case "approvals":
        requirePermission(actor, "persona.approve");
        return {
          op,
          requests: approvalItems(p, actor.id),
          grants: [...p.grants.values()]
            .map(({ view }) => view)
            .filter((grant) => grant.state === "proposed" && canApproveGrant(p, actor, grant)),
        };
      case "decide_request":
        requirePermission(actor, "persona.approve");
        access.scan(input.reason);
        const row = getRequest(input.requestId);
        if (!canRead(p, actor.id, row)) access.fail("not_found", "Unknown request.");
        return decide(row, "awaiting_approval", input.decision, input.reason);
      case "memory_proposals":
        return { op, items: [...p.memory.values()].filter(({ state }) => state === "proposed") };
      case "decide_memory": {
        const proposed = p.memory.get(input.memoryId);
        if (!proposed || proposed.state !== "proposed")
          return access.fail("persona_decision_closed", "This note is no longer proposed.");
        access.scan(input.reason);
        const memory = {
          ...proposed,
          state: input.decision === "accept" ? "shared" : "private",
        } as const;
        p.memory.set(memory.id, memory);
        record(memory.requester);
        return { op: "memory", memory };
      }
      case "decide_grant": {
        requirePermission(actor, "persona.approve");
        const stored = getGrant(input.grantId);
        if (!canApproveGrant(p, actor, stored.view)) access.fail("not_found", "Unknown grant.");
        if (stored.view.state !== "proposed")
          access.fail("persona_decision_closed", "This grant has already been decided.");
        access.scan(input.reason);
        if (input.decision === "accept") {
          checkProof(p, stored.proof);
          requirePermission(stored.view.operator, "persona.assume");
          const conditions = checkGrant(
            p,
            stored.view.operator,
            stored.view.requester,
            stored.view,
          );
          stored.view = { ...stored.view, conditions, state: "active" };
        } else {
          stored.view = { ...stored.view, state: "refused" };
        }
        record(stored.view.requester, stored.view.requestId);
        return { op: "grant", grant: stored.view };
      }
      case "start_agent_session": {
        if (!access.canUseAgent(actor.id, machineId, input.agentId))
          access.fail("forbidden", "Choose an agent on this machine.");
        const sessionId = id();
        const secret = id();
        agentSessions.set(input.agentId, {
          id: sessionId,
          ownerId: actor.id,
          machineId,
          secretDigest: digest(secret),
        });
        record();
        return { op: "agent_session", agentProof: { sessionId, secret } };
      }
      case "use_grant": {
        const stored = getGrant(input.grantId);
        const { view, proof } = stored;
        const credential = agentSessions.get(view.agentId);
        if (
          view.requester.id !== actor.id ||
          view.agentSessionId !== input.agentProof.sessionId ||
          credential?.id !== view.agentSessionId ||
          credential.machineId !== machineId ||
          !NodeCrypto.timingSafeEqual(credential.secretDigest, digest(input.agentProof.secret)) ||
          view.permission !== input.permission ||
          canonical(view.scope) !== canonical(input.scope) ||
          !access.canUseAgent(
            actor.id,
            machineId,
            view.agentId,
            view.scope.kind === "environment" ? view.scope.environmentId : undefined,
          )
        )
          access.fail("forbidden", "The grant does not cover this agent session or operation.");
        if (view.state === "void")
          access.fail("persona_grant_condition_failed", "The pull request head changed.");
        if (view.state !== "active") access.fail("forbidden", "The grant has no approval.");
        checkProof(p, proof);
        requirePermission(view.operator, "persona.assume");
        checkGrant(p, view.operator, view.requester, view);
        return { op: "recorded", audit: record(view.requester, view.requestId) };
      }
    }

    // Holds work and checks to the machines the approved bundle names. Judging runs anywhere.
    const requireMachine = (phase: Input<"start_run">["phase"]) => {
      const runsOn = p.bundles.get(p.approvedHash!)!.dutyRunsOn;
      if (runsOn && phase !== "judge" && access.machineKind(actor.id, machineId) !== runsOn)
        access.fail(
          "persona_machine_not_allowed",
          runsOn === "shared"
            ? "This persona's duty work runs on a shared machine."
            : "This persona's duty work runs in a sandbox.",
        );
    };
    // A run's own calls name the run in place of a session. No other command takes it.
    if ("runProof" in input) {
      const run = p.runs.get(input.runProof.runId);
      const own = run && p.started.get(run.sessionId);
      if (
        !run ||
        !own ||
        !NodeCrypto.timingSafeEqual(run.secretDigest, digest(input.runProof.secret)) ||
        own.view.operator.id !== actor.id ||
        (run.machineId !== undefined && run.machineId !== machineId)
      )
        return access.fail("forbidden", "This run belongs to another person or machine.");
      requirePermission(actor, "persona.assume");
      const holding = p.duty?.sessionId === run.sessionId;
      if (input.op === "tool_used") {
        // A late call records what the run already did, so the duty may have ended since.
        if (run.machineId === undefined || (!lateToolCalls && !holding))
          access.fail("forbidden", "This run cannot record a tool call.");
        if (!lateToolCalls && (input.callId || input.calledAt))
          access.fail("malformed", "Unknown field.");
        access.scan(input.tool);
        const key = input.callId && run.sessionId + " " + input.callId;
        const recorded = key ? p.toolCalls.get(key) : undefined;
        if (recorded) return { op: "recorded", audit: recorded };
        const target = { kind: "tool", name: input.tool } as const;
        const audit = record(actor, undefined, target, input.calledAt, run.sessionId);
        if (key) p.toolCalls.set(key, audit);
        return { op: "recorded", audit };
      }
      if (!holding) access.fail("forbidden", "The duty this run belongs to has ended.");
      const bundleHash = p.approvedHash!;
      const model = own.view.model;
      checkProof(p, { bundleHash, model });
      requireMachine(run.phase);
      run.machineId = machineId;
      return {
        op: "session",
        session: { sessionId: run.sessionId, bundleHash, model, mode: "run", operator: actor },
        bundle: p.bundles.get(bundleHash)!,
        memory: [...p.memory.values()].filter(({ state }) => state === "shared"),
      };
    }

    const proof = input.proof;
    // A record of what the session's agent already did: it admits no tool list, and may arrive after
    // the session ended.
    if (input.op === "tool_used" && lateToolCalls) {
      const own = p.started.get(proof.sessionId);
      if (!own || own.machineId !== machineId || own.view.operator.id !== actor.id)
        return access.fail("forbidden", "This device started no such persona session.");
      requirePermission(actor, modePermission(own.view.mode));
      access.scan(input.tool);
      const key = input.callId && proof.sessionId + " " + input.callId;
      const recorded = key ? p.toolCalls.get(key) : undefined;
      if (recorded) return { op: "recorded", audit: recorded };
      const audit = record(actor, undefined, { kind: "tool", name: input.tool }, input.calledAt);
      if (key) p.toolCalls.set(key, audit);
      return { op: "recorded", audit };
    }
    const stored = p.sessions.get(proof.sessionId);
    if (!stored || stored.machineId !== machineId || stored.view.operator.id !== actor.id)
      return access.fail(
        "forbidden",
        "This persona session belongs to another device or has ended.",
      );
    const session = stored.view;
    requirePermission(actor, modePermission(session.mode));
    checkProof(p, proof);
    if (canonical(proof.model) !== canonical(session.model))
      access.fail("persona_model_not_allowed", "Start a new session to change models.");
    const holding = p.duty?.sessionId === proof.sessionId;
    if (op === "assume") {
      if (session.mode !== "duty") access.fail("forbidden", "Start a duty session to assume.");
      const current = duty(p);
      if (current && !holding)
        access.fail("persona_duty_held", current.operator.login + " holds this duty.");
      if (!holding)
        p.duty = { sessionId: proof.sessionId, deadline: now() + dutyTimeoutSeconds * 1000 };
      stored.view = { ...session, bundleHash: proof.bundleHash };
      record();
      return { op: "duty", duty: duty(p) };
    }
    if (session.mode === "duty" && !holding && op !== "release")
      access.fail("forbidden", "This session does not hold duty.");
    const requireDuty = () => {
      if (!holding) access.fail("forbidden", "This operation requires the duty holder.");
    };
    const actionRequest = (requestId: string | undefined) => {
      if (!requestId) return undefined;
      requireDuty();
      const request = getRequest(requestId);
      if (request.state !== "accepted") access.fail("forbidden", "The request is not accepted.");
      if (!canRead(p, actor.id, request))
        access.fail("forbidden", "The request is outside the session's scope.");
      return request;
    };

    if (input.op === "session_state" && input.phase && session.mode === "duty")
      requireMachine(input.phase);

    if (session.bundleHash !== proof.bundleHash)
      stored.view = { ...session, bundleHash: proof.bundleHash };
    try {
      switch (op) {
        case "session_state":
          return sessionState(stored.view);
        case "start_run": {
          requireDuty();
          const runProof = { runId: id(), secret: id() };
          p.runs.set(runProof.runId, {
            sessionId: proof.sessionId,
            phase: input.phase,
            secretDigest: digest(runProof.secret),
          });
          record();
          return { op: "run", runProof };
        }
        case "heartbeat":
        case "release": {
          if (input.note && !holding)
            access.fail("forbidden", "Only the holder can write the hand-off note.");
          if (input.note) {
            access.scan(input.note);
            p.note = input.note;
          }
          if (op === "release" || input.exhausted) {
            if (holding) dropDuty(p);
            p.sessions.delete(proof.sessionId);
          } else if (p.duty && holding) {
            p.duty.deadline = now() + dutyTimeoutSeconds * 1000;
            p.duty.usagePercent = input.usagePercent;
          }
          record();
          return { op: "duty", duty: duty(p) };
        }
        case "queue": {
          requireDuty();
          for (const row of p.requests.values()) {
            if (row.state !== "queued") continue;
            if (!canRead(p, actor.id, row)) continue;
            const handling = policy(p, row.requestType, row.requester.id);
            const state =
              p.resume.delete(row.id) || handling === "auto"
                ? "accepted"
                : handling === "judge"
                  ? "judging"
                  : "awaiting_approval";
            p.requests.set(row.id, { ...row, state });
          }
          return {
            op,
            items: [...p.requests.values()].filter(
              (row) =>
                (row.state === "accepted" || row.state === "judging") && canRead(p, actor.id, row),
            ),
          };
        }
        case "judge": {
          requireDuty();
          const request = getRequest(input.requestId);
          if (!canRead(p, actor.id, request)) access.fail("not_found", "Unknown request.");
          access.scan(input.reason);
          return decide(request, "judging", input.decision, input.reason);
        }
        case "act": {
          const request = actionRequest(input.requestId);
          const target = input.target;
          if (
            target.kind === "tool"
              ? input.text !== undefined
              : !input.text || input.arguments !== undefined
          )
            access.fail(
              "malformed",
              "Provide text for a comment or post, or arguments for a tool.",
            );
          access.scan(input.text, input.arguments);
          if (target.kind === "tool") {
            const tool = p.bundles
              .get(proof.bundleHash)
              ?.tools.find(({ name }) => name === target.name);
            if (!tool)
              return access.fail("forbidden", "This tool is absent from the approved bundle.");
            if (tool.permission) requirePermission(actor, tool.permission);
            if (tool.repositoryAccess && !target.repository)
              access.fail("forbidden", "This tool requires a repository in scope.");
          }
          if ("repository" in target && target.repository) {
            requireRepository(p, actor, target.repository);
            if (request?.repository && request.repository !== target.repository)
              access.fail("forbidden", "The target repository differs from the accepted request.");
          }
          if (
            target.kind === "comment" &&
            readChange({ ...target, kind: "pull_request" })?.head !== target.head
          )
            access.fail(
              "persona_grant_condition_failed",
              "The pull request head changed or could not be verified.",
            );
          if (target.kind === "post") {
            const channel = access.channel(actor.id, target.channelId);
            if (channel === "dm")
              access.fail("chat_dm_restricted", "Personas cannot use direct messages.");
            if (channel !== "channel")
              access.fail("forbidden", "The target channel is not available.");
            requireDuty();
          }
          return { op: "recorded", audit: record(request?.requester, request?.id, target) };
        }
        // Reached only without late tool calls: the session has to be able to act.
        case "tool_used": {
          if (input.callId || input.calledAt) access.fail("malformed", "Unknown field.");
          access.scan(input.tool);
          return {
            op: "recorded",
            audit: record(actor, undefined, { kind: "tool", name: input.tool }),
          };
        }
        case "report": {
          const request = actionRequest(input.requestId);
          access.scan(input.text);
          const report = {
            id: id(),
            operator: actor,
            requester: request?.requester ?? actor,
            text: input.text,
            at: iso(now()),
          };
          p.reports.push(report);
          if (request) p.requests.set(request.id, { ...request, state: "done" });
          record(report.requester, request?.id);
          return { op, report };
        }
        case "propose_memory": {
          access.scan(input.text);
          const memory = {
            id: id(),
            operator: actor,
            requester: actor,
            text: input.text,
            state: "proposed",
          } as const;
          p.memory.set(memory.id, memory);
          record();
          return { op: "memory", memory };
        }
        case "propose_grant": {
          const request = actionRequest(input.grant.requestId)!;
          if (
            request.repository &&
            input.grant.scope.kind === "pull_request" &&
            input.grant.scope.repository !== request.repository
          )
            access.fail("forbidden", "The grant repository differs from the accepted request.");
          const conditions = checkGrant(p, actor, request.requester, input.grant);
          const grant = {
            ...input.grant,
            conditions,
            id: id(),
            operator: actor,
            requester: request.requester,
            state: "proposed",
          } as const;
          p.grants.set(grant.id, { proof, view: grant });
          record(grant.requester, grant.requestId);
          return { op: "grant", grant };
        }
      }
    } catch (error) {
      stored.view = session;
      throw error;
    }
  }

  return {
    capability: {
      version: 1 as const,
      dutyTimeoutSeconds,
      ...(lateToolCalls && { lateToolCalls }),
      ...(dutyRunsOn && { dutyRunsOn }),
      ...(dutyRuns && { dutyRuns }),
    },
    catalog: () => ({ items: [...personas].map(([id, p]) => entry(id, p)) }),
    run,
    observeHead,
    endAgentSession: (agentId: string) => agentSessions.delete(agentId),
    approvals: (personId: string) =>
      access.has(personId, "persona.approve")
        ? [...personas.values()].flatMap((persona) => approvalItems(persona, personId))
        : [],
    has: (id: string) => personas.has(id),
    mention: (
      personaId: string,
      actor: Actor,
      text: string,
      source: NonNullable<Request["source"]>,
    ) => {
      const p = personas.get(personaId);
      if (!p?.approvedHash) return;
      const request = putRequest(p, actor, {
        kind: "mention",
        requestType: "mention",
        text,
        source,
      });
      p.audit.push({
        id: id(),
        action: "mention",
        operator: actor,
        requester: actor,
        requestId: request.id,
        at: iso(now()),
      });
    },
  };
}
