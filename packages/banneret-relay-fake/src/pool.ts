// @effect-diagnostics globalDate:off nodeBuiltinImport:off - in-memory relay protocol fixture.
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import { poolControlModes } from "@t3tools/contracts";
import type {
  PoolConfig,
  PoolCeilings,
  PoolHostFacts,
  PoolCurrent,
  PoolDirective,
  PoolFlag,
  PoolQueuePolicy,
  PoolRuntimePolicy,
  PoolLimitsPolicy,
  PoolSandbox,
  PoolSandboxRequest,
  PoolSlots,
  PoolStateUpdate,
  PoolView,
  PoolWorkspace,
} from "@t3tools/contracts";

type Proof = {
  publicKey: string;
  machineId: string;
  counter: string;
  sentAt: string;
  signature: string;
  bodyBase64: string;
};
type Booking = {
  owner: string;
  request: PoolSandboxRequest;
  proof: Proof;
  view: PoolSandbox;
  directive?: PoolDirective;
  deadline: number;
  queuedAt: number;
  offerId: string | null;
};
type PoolError =
  | "stale_offer"
  | "pool_limit_reached"
  | "not_offered"
  | "not_found"
  | "forbidden"
  | "malformed";

function slotCount(slots: PoolSlots, size: string) {
  return Object.hasOwn(slots, size) ? slots[size]! : 0;
}

const poolFlags: readonly PoolFlag[] = [
  "queue_policy",
  "missing_sign_ins",
  "oom_kill",
  "sandbox_control",
];

export function queueSettings({
  wait_limit,
  time_limit,
  idle_limit,
  extension,
  extend,
  per_person,
}: PoolQueuePolicy): PoolQueuePolicy {
  return {
    ...(wait_limit !== undefined && { wait_limit }),
    ...(time_limit !== undefined && { time_limit }),
    ...(idle_limit !== undefined && { idle_limit }),
    ...(extension !== undefined && { extension }),
    ...(extend !== undefined &&
      (extension === "always" || extension === "when_line_empty") && { extend }),
    ...(per_person !== undefined && { per_person }),
  };
}

export function withQueueDefaults(config: PoolConfig, defaults: PoolQueuePolicy): PoolConfig {
  if (!config.queue_policy || !config.sandboxes) return config;
  const { sandboxes } = config;
  const { extend, per_person, ...limits } = defaults;
  return {
    ...config,
    sandboxes: {
      ...limits,
      ...(sandboxes.extension === undefined && extend !== undefined && { extend }),
      ...sandboxes,
      ...((per_person || sandboxes.per_person) && {
        per_person: { ...per_person, ...sandboxes.per_person },
      }),
    },
  };
}

export function createPool(
  config: PoolConfig | undefined,
  fail: (code: PoolError, message: string, current?: PoolCurrent) => never,
  bookingAdmission: (owner: string, proof: Proof) => "member" | "outside" | undefined,
  now = () => Date.now(),
  isRegisteredSandbox: (owner: string, machineId: string, image: string) => boolean = () => false,
  /** Whether the relay tells seats from other machines, so hosts name each seat's machine. */
  seatMachines = false,
) {
  if (config?.hosts.some(({ id }) => id.startsWith("personal-")))
    throw new Error("Shared Pool host IDs cannot start with personal-.");
  const limits = config?.sandboxes;
  const newQueue = config?.queue_policy === true;
  const personal = config?.personal;
  const personalEnabled =
    config?.enabled === true && (personal === "on" || typeof personal === "object");
  const personalHosts = new Map<string, { owner: string; machine: string }>();
  const seconds = (duration: string | undefined) => {
    if (duration === undefined || duration === "none") return null;
    const value =
      Number(duration.slice(0, -1)) *
      (duration.endsWith("h") ? 3600 : duration.endsWith("m") ? 60 : 1);
    if (value > 9_223_372_036) throw new Error("Invalid pool duration.");
    return value;
  };
  const lifespan = seconds(limits?.time_limit);
  const waitLimit = newQueue ? seconds(limits?.wait_limit) : 7200;
  const step = seconds(limits?.extend);
  const extension = newQueue ? (limits?.extension ?? "never") : "when_line_empty";
  const waitCap = limits?.per_person?.waiting ?? Infinity;
  const runCap = limits?.per_person?.running ?? Infinity;
  const flags = poolFlags.filter((flag) => config?.[flag]);
  const { time_limit, idle_limit } = queueSettings(limits ?? {});
  const queuePolicy = {
    ...(time_limit !== undefined && { time_limit }),
    ...(idle_limit !== undefined && { idle_limit }),
  };
  const hosts = new Map<
    string,
    { facts: PoolHostFacts; received: number; policy: PoolLimitsPolicy }
  >();
  function smallerCapacity(a: string, b: string) {
    const bytes = (capacity: string) =>
      BigInt(capacity.slice(0, -1)) * 1024n ** BigInt("KMG".indexOf(capacity.slice(-1)) + 1);
    return bytes(a) <= bytes(b) ? a : b;
  }
  const personalLimits = (id: string): PoolCeilings => ({
    sizes: typeof personal === "object" ? personal.sizes : {},
    limits: {
      id,
      workspaces: "off",
      showNames: "off",
      sandbox_slots: typeof personal === "object" ? personal.sandbox_slots : {},
      workspaceLimits: {
        max: 0,
        each: { cpu: 0, tasks: 0, disk: "1K", memory_floor: "1K", memory_max: "1K" },
      },
    },
  });
  const overrides = new Map<string, PoolCeilings>();
  function requestedFor(host: string): PoolCeilings {
    if (personalHosts.has(host)) return personalLimits(host);
    const limits = config?.hosts.find((h) => h.id === host);
    if (!config || !limits) return fail("not_found", "Unknown host.");
    return overrides.get(host) ?? { limits, sizes: config.sandboxes.sizes };
  }
  function clamp(facts: PoolCeilings, requested: PoolCeilings): PoolCeilings {
    const local = facts.limits;
    const configured = requested.limits;
    const each = local.workspaceLimits.each;
    const specified = configured.workspaceLimits.each;
    const names = Object.keys(facts.sizes).filter(
      (name) =>
        Object.hasOwn(requested.sizes, name) &&
        Math.min(facts.sizes[name]!.cpu, requested.sizes[name]!.cpu) > 0,
    );
    const sizes = Object.fromEntries(
      names.map((name) => {
        const hostSize = facts.sizes[name]!;
        const relaySize = requested.sizes[name]!;
        return [
          name,
          {
            cpu: Math.min(hostSize.cpu, relaySize.cpu),
            memory: smallerCapacity(hostSize.memory, relaySize.memory),
            disk: smallerCapacity(hostSize.disk, relaySize.disk),
          },
        ];
      }),
    );
    return {
      sizes,
      limits: {
        id: local.id,
        workspaces: local.workspaces === "on" ? configured.workspaces : "off",
        showNames: local.showNames === "on" ? configured.showNames : "off",
        ...(config?.sandbox_control && {
          noSeatBookings:
            local.noSeatBookings === "on" && configured.noSeatBookings === "on" ? "on" : "off",
        }),
        sandbox_slots: Object.fromEntries(
          names.map((name) => [
            name,
            Math.min(
              slotCount(local.sandbox_slots, name),
              slotCount(configured.sandbox_slots, name),
            ),
          ]),
        ),
        workspaceLimits: {
          max: Math.min(local.workspaceLimits.max, configured.workspaceLimits.max),
          each: {
            cpu: Math.min(each.cpu, specified.cpu),
            tasks: Math.min(each.tasks, specified.tasks),
            memory_floor: smallerCapacity(each.memory_floor, specified.memory_floor),
            memory_max: smallerCapacity(each.memory_max, specified.memory_max),
            disk: smallerCapacity(each.disk, specified.disk),
          },
        },
      },
    };
  }
  type Asked = { hostId: string; state: "asked" | "approved"; id: string; createdAt: string };
  const workspaces = new Map<string, Map<string, Asked>>();
  const bookings = new Map<string, Booking>();
  function directives(host: string) {
    const pending: PoolDirective[] = [];
    for (const b of bookings.values()) {
      if (b.request.hostId === host && b.directive) pending.push(b.directive);
      if (pending.length === 100) break;
    }
    return pending;
  }
  const waiting = (host: string) =>
    [...bookings.values()].filter((b) => b.request.hostId === host && b.view.state === "waiting");
  const queueFor = ({ hostId, size }: PoolSandboxRequest) =>
    waiting(hostId).filter((b) => !newQueue || b.request.size === size);
  const personalRuntime = (facts: PoolHostFacts) => {
    const local = facts.personalRuntime ?? {};
    const limits: PoolRuntimePolicy = typeof personal === "object" ? personal : {};
    const lower = (a?: string, b?: string) =>
      (seconds(b) ?? Infinity) < (seconds(a) ?? Infinity) ? b : a;
    const time_limit = lower(limits.time_limit, local.time_limit);
    const idle_limit = lower(limits.idle_limit, local.idle_limit);
    return {
      ...(time_limit !== undefined && { time_limit }),
      ...(idle_limit !== undefined && { idle_limit }),
    };
  };
  const hostSpan = (host: string) =>
    personalHosts.has(host) ? seconds(hosts.get(host)?.policy.queuePolicy?.time_limit) : lifespan;
  const estimate = (ahead: number, host: string) => {
    const span = hostSpan(host);
    return span === null ? null : ahead * span;
  };
  const refresh = () => {
    const time = now();
    for (const b of bookings.values()) {
      if (
        waitLimit !== null &&
        (b.view.state === "waiting" || b.view.state === "offered") &&
        time >= b.queuedAt + waitLimit * 1000
      ) {
        b.view = { ...b.view, state: "ended", reason: "expired", place: null, waitSeconds: null };
        b.offerId = null;
      } else if (b.view.state === "offered" && time >= b.deadline) {
        b.view = { ...b.view, state: "waiting" };
        b.offerId = null;
      }
    }
    for (const b of bookings.values()) {
      if (b.view.state !== "waiting") continue;
      const ahead = queueFor(b.request).indexOf(b);
      b.view = { ...b.view, place: ahead + 1, waitSeconds: estimate(ahead, b.request.hostId) };
    }
  };
  const mustHost = (id: string) => hosts.get(id) ?? fail("not_offered", "Host has not reported.");
  const controlOffered = (
    report: ReturnType<typeof mustHost>,
    owner: string,
    request: PoolSandboxRequest,
    admission: "member" | "outside",
  ) => {
    const mode = request.control ?? "inside";
    const hasSeat = report.facts.workspaces.some(
      (seat) =>
        seat.personId === owner && (seat.state === "active" || seat.state === "ready_to_join"),
    );
    if (
      limits?.allow_outside_collaborators !== "on" &&
      (mode === "outside" || !hasSeat) &&
      admission === "outside"
    )
      return false;
    if (!config?.sandbox_control) return request.control === undefined;
    if (!report.policy.control?.includes(mode)) return false;
    if (report.facts.control === undefined) return mode === "inside";
    return (
      hasSeat ||
      personalHosts.get(request.hostId)?.owner === owner ||
      (mode === "outside" && report.policy.limits.noSeatBookings === "on") ||
      (report.facts.mappedAccountCount ?? 0) > 0
    );
  };
  const stop = (booking: Booking, reason: "cancelled" | "revoked") => {
    switch (booking.view.state) {
      case "waiting":
      case "offered":
        booking.offerId = null;
        booking.view = { ...booking.view, state: "ended", place: null, waitSeconds: null, reason };
        break;
      case "starting":
      case "running":
        if (booking.offerId !== null)
          booking.directive = {
            sandboxId: booking.view.id,
            offerId: booking.offerId,
            action: "cancel",
          };
        booking.view = { ...booking.view, state: "ending", reason };
        break;
    }
  };
  const owned = (owner: string, id: string) => {
    const b = bookings.get(id);
    return b?.owner === owner ? b : fail("not_found", "Unknown sandbox.");
  };
  const ownerReceipt = (b: Booking): PoolSandbox => ({
    ...b.view,
    ...(b.directive?.action === "extend" && { proposedEndsAt: b.directive.endsAt }),
  });
  return {
    flags,
    /** Whether the person's machine is one of their seats or running inside sandboxes. */
    machineKind(owner: string, machineId: string): "shared" | "sandbox" | undefined {
      for (const { facts } of hosts.values())
        if (
          facts.workspaces.some(
            (seat) =>
              seat.personId === owner &&
              seat.machineId === machineId &&
              (seat.state === "ready_to_join" || seat.state === "active"),
          )
        )
          return "shared";
      for (const { owner: booker, view } of bookings.values())
        if (
          booker === owner &&
          view.machineId === machineId &&
          view.state === "running" &&
          view.control !== "outside"
        )
          return "sandbox";
      return undefined;
    },
    registerPersonal(id: string, owner: string, machine: string) {
      if (!personalEnabled || config?.hosts.some((h) => h.id === id))
        return fail("not_offered", "Personal hosts are unavailable.");
      personalHosts.set(id, { owner, machine });
    },
    retirePersonal(id: string) {
      personalHosts.delete(id);
      hosts.delete(id);
      for (const b of bookings.values()) {
        if (b.request.hostId === id && b.view.state !== "ended") {
          b.view = {
            ...b.view,
            state: "ended",
            reason: "host_removed",
            place: null,
            waitSeconds: null,
          };
          b.offerId = null;
          delete b.directive;
        }
      }
    },
    revokeBookings(revoked: { machineId: string } | { personId: string }) {
      for (const booking of bookings.values()) {
        const matches =
          "machineId" in revoked
            ? booking.proof.machineId === revoked.machineId
            : booking.owner === revoked.personId;
        if (matches) stop(booking, "revoked");
      }
    },
    founderHosts() {
      return (config?.hosts ?? []).map(({ id }) => {
        const report = hosts.get(id);
        return {
          requested: requestedFor(id),
          local: report ? { limits: report.facts.limits, sizes: report.facts.sizes } : null,
          effective: report ? { limits: report.policy.limits, sizes: report.policy.sizes } : null,
        };
      });
    },
    setLimits(requested: PoolCeilings) {
      const host = requested.limits.id;
      const report = mustHost(host);
      const each = requested.limits.workspaceLimits.each;
      const effective = clamp(requested, report.facts);
      if (
        smallerCapacity(each.memory_floor, each.memory_max) !== each.memory_floor ||
        !NodeUtil.isDeepStrictEqual(
          effective.limits.workspaceLimits,
          requested.limits.workspaceLimits,
        ) ||
        Object.entries(effective.sizes).some(
          ([name, size]) =>
            !NodeUtil.isDeepStrictEqual(size, requested.sizes[name]) ||
            effective.limits.sandbox_slots[name] !==
              slotCount(requested.limits.sandbox_slots, name),
        )
      )
        return fail("pool_limit_reached", "Requested limits must fit the host ceilings.");
      overrides.set(host, requested);
      report.policy = { ...report.policy, ...effective };
    },
    requests() {
      return [...workspaces].flatMap(([personId, requests]) =>
        [...requests.values()].map((w) => ({
          personId,
          hostId: w.hostId,
          requestId: w.id,
          state: w.state,
        })),
      );
    },
    approve(id: string) {
      for (const mine of workspaces.values()) {
        for (const w of mine.values()) {
          if (w.id !== id) continue;
          const report = mustHost(w.hostId);
          if (report.policy.limits.workspaces !== "on")
            return fail("not_offered", "This host does not offer workspaces.");
          if (w.state === "approved") return;
          const reserved = [...workspaces.values()].filter(
            (m) => m.get(w.hostId)?.state === "approved",
          ).length;
          if (
            report.facts.workspaces.filter((seat) => seat.state !== "removed").length + reserved >=
            report.policy.limits.workspaceLimits.max
          )
            return fail("pool_limit_reached", "No workspace seats available.");
          w.state = "approved";
          return;
        }
      }
      return fail("not_found", "Unknown workspace request.");
    },
    report(host: string, facts: PoolHostFacts) {
      if (host !== facts.limits.id) fail("forbidden", "This token belongs to another host.");
      const configured = config?.hosts.find((h) => h.id === host);
      const personalHost = personalHosts.has(host);
      if (!config || (!configured && !personalHost))
        return fail("not_offered", "Unknown pool host.");
      if (personalHost && facts.workspaces.length)
        return fail("malformed", "Personal hosts cannot report seats.");
      if (
        !config.oom_kill &&
        facts.workspaces.some((seat) => seat.resources.warnings.oomKill !== undefined)
      )
        fail("malformed", "oomKill requires the oom_kill Pool flag.");
      if (!seatMachines && facts.workspaces.some((seat) => seat.machineId !== undefined))
        fail("malformed", "machineId requires the seat_machine_id Pool flag.");
      if (
        !config.sandbox_control &&
        (facts.control !== undefined ||
          facts.outsideEndpoint !== undefined ||
          facts.mappedAccountCount !== undefined ||
          facts.limits.noSeatBookings !== undefined)
      )
        fail("malformed", "Control facts require the sandbox_control Pool flag.");
      if (
        facts.control === undefined &&
        (facts.mappedAccountCount !== undefined || facts.limits.noSeatBookings === "on")
      )
        fail("malformed", "Control facts require the host's supported modes.");
      refresh();
      const policy = {
        ...clamp(facts, requestedFor(host)),
        ...(config.sandbox_control && {
          control: (config.sandboxes.control ?? poolControlModes).filter((mode) =>
            (facts.control ?? ["inside"]).includes(mode),
          ),
        }),
        ...(config.sandbox_control &&
          facts.outsideEndpoint &&
          (config.sandboxes.control ?? poolControlModes).includes("outside") &&
          facts.control?.includes("outside") && { outsideEndpoint: facts.outsideEndpoint }),
        warnings: config.warnings,
        ...(personalHost
          ? { queuePolicy: personalRuntime(facts) }
          : newQueue
            ? { queuePolicy }
            : {}),
      };
      for (const w of facts.workspaces) workspaces.get(w.personId)?.delete(host);
      hosts.set(host, { facts, received: now(), policy });
      const hostFlags: PoolFlag[] = [
        ...flags,
        ...(personalHost && !flags.includes("missing_sign_ins")
          ? (["missing_sign_ins"] as const)
          : []),
        ...(seatMachines && !personalHost ? (["seat_machine_id"] as const) : []),
      ];
      return {
        ...policy,
        ...(hostFlags.length && { flags: hostFlags }),
        directives: directives(host),
      };
    },
    ask(owner: string, hostId: string): PoolWorkspace {
      const { facts, policy } = mustHost(hostId);
      if (policy.limits.workspaces !== "on")
        fail("not_offered", "This host does not offer workspaces.");
      const reported = facts.workspaces.find((w) => w.personId === owner);
      if (reported) return { hostId, state: reported.state };
      const mine = workspaces.get(owner) ?? new Map<string, Asked>();
      if (!mine.has(hostId))
        mine.set(hostId, {
          hostId,
          state: "asked",
          id: NodeCrypto.randomUUID(),
          createdAt: new Date().toISOString(),
        });
      workspaces.set(owner, mine);
      return { hostId, state: mine.get(hostId)!.state };
    },
    needs() {
      return [...workspaces.values()].flatMap((requests) =>
        [...requests.values()]
          .filter((w) => w.state === "asked")
          .map((w) => ({
            id: w.id,
            createdAt: w.createdAt,
            kind: "workspace_request",
            title: `Workspace requested on ${w.hostId}`,
          })),
      );
    },
    list(owner: string): PoolView {
      refresh();
      const mine = new Map<string, PoolView["me"]["workspaces"][number]>();
      for (const w of workspaces.get(owner)?.values() ?? [])
        mine.set(w.hostId, { hostId: w.hostId, state: w.state, resources: null });
      const ids = [
        ...(config?.hosts ?? []).map(({ id }) => id),
        ...[...personalHosts].filter(([, host]) => host.owner === owner).map(([id]) => id),
      ];
      const rows = ids.map((hostId) => {
        const kind = personalHosts.has(hostId) ? { kind: "personal" as const } : {};
        const report = hosts.get(hostId);
        if (!report)
          return {
            hostId,
            ...kind,
            workspaces: "off" as const,
            showNames: "off" as const,
            reporting: false,
            policy: null,
            contention: null,
            holders: [],
            line: [],
            heldCount: 0,
            waitingCount: 0,
          };
        const { facts, policy, received } = report;
        const own = facts.workspaces.find((w) => w.personId === owner);
        if (own) mine.set(hostId, { hostId, state: own.state, resources: own.resources });

        const onHost = [...bookings.values()].filter((b) => b.request.hostId === hostId);
        const visible = (bs: Booking[]) =>
          policy.limits.showNames === "off"
            ? []
            : bs.map((b) => ({
                id: b.view.id,
                personId: b.owner,
                size: b.request.size,
                taskId: b.request.taskId ?? null,
              }));
        const held = onHost.filter((b) => b.view.state !== "waiting" && b.view.state !== "ended");
        const line = waiting(hostId);
        return {
          hostId,
          ...kind,
          workspaces: policy.limits.workspaces,
          showNames: policy.limits.showNames,
          reporting: now() - received < 120000,
          ...(config?.sandbox_control &&
            facts.mappedAccountCount === 0 &&
            policy.limits.noSeatBookings === "on" &&
            own?.state !== "active" &&
            own?.state !== "ready_to_join" && { needsTemporaryAccount: true as const }),
          contention: {
            ...facts.contention,
            freeSlots: Object.fromEntries(
              Object.entries(policy.limits.sandbox_slots).map(([name, limit]) => {
                const sizeHeld = held.filter((b) => b.request.size === name);
                const pending = sizeHeld.filter((b) => b.view.state === "offered").length;
                return [
                  name,
                  Math.max(
                    0,
                    Math.min(
                      limit - sizeHeld.length,
                      slotCount(facts.contention.freeSlots, name) - pending,
                    ),
                  ),
                ];
              }),
            ),
          },
          policy,
          holders: visible(held),
          line: visible(line),
          heldCount: held.length,
          waitingCount: line.length,
        };
      });
      return {
        personal: personalEnabled ? "on" : "off",
        sandboxes: config?.sandboxes ?? null,
        bookings: [...bookings.values()]
          .filter((b) => b.owner === owner)
          .map((b) => ({ id: b.view.id, hostId: b.request.hostId })),
        hosts: rows,
        me: { workspaces: [...mine.values()] },
      };
    },
    enqueue(owner: string, request: PoolSandboxRequest, proof: Proof) {
      const admission = bookingAdmission(owner, proof);
      if (admission === undefined) return fail("forbidden", "The booking signer is not enrolled.");
      const personalHost = personalHosts.get(request.hostId);
      if (personalHost && personalHost.owner !== owner)
        return fail("not_offered", "Host unavailable.");
      const report = mustHost(request.hostId);
      if (!controlOffered(report, owner, request, admission))
        fail("not_offered", "This host does not offer that sandbox control mode for you.");
      if (slotCount(report.policy.limits.sandbox_slots, request.size) <= 0)
        fail("not_offered", "This host does not offer that sandbox size.");
      refresh();
      if (!config?.sandboxes.images.some((i) => i.digest === request.image))
        fail("not_offered", "Unknown image digest.");
      if (
        [...bookings.values()].filter(
          (b) =>
            b.owner === owner &&
            (b.view.state === "waiting" || (newQueue && b.view.state === "offered")),
        ).length >= waitCap
      )
        fail("pool_limit_reached", "Waiting requests reached the per-person limit.");
      const ahead = queueFor(request).length;
      const id = NodeCrypto.randomUUID();
      const view: PoolSandbox = {
        ...(config?.sandbox_control && { control: request.control ?? "inside" }),
        taskId: request.taskId ?? null,
        id,
        state: "waiting",
        place: ahead + 1,
        waitSeconds: estimate(ahead, request.hostId),
        machineId: null,
        endsAt: null,
        reason: null,
      };
      bookings.set(id, {
        owner,
        request,
        view,
        proof,
        deadline: 0,
        queuedAt: now(),
        offerId: null,
      });
      return view;
    },
    next(host: string, size: string) {
      refresh();
      const report = mustHost(host);
      const held = [...bookings.values()].filter(
        (b) =>
          b.offerId !== null &&
          b.request.hostId === host &&
          b.request.size === size &&
          b.view.state !== "ended",
      );
      const pending = held.filter((b) => b.view.state === "offered");
      if (
        now() - report.received >= 120000 ||
        report.facts.contention.busy ||
        held.length >= slotCount(report.policy.limits.sandbox_slots, size) ||
        pending.length >= slotCount(report.facts.contention.freeSlots, size)
      )
        return { offer: null, directives: directives(host) };
      for (const booking of waiting(host)) {
        const admission = bookingAdmission(booking.owner, booking.proof);
        if (admission === undefined) {
          stop(booking, "revoked");
          continue;
        }
        if (!controlOffered(report, booking.owner, booking.request, admission))
          booking.view = {
            ...booking.view,
            state: "ended",
            reason: "not_offered",
            place: null,
            waitSeconds: null,
          };
      }
      refresh();
      const b = waiting(host).find(
        (b) =>
          b.request.size === size &&
          [...bookings.values()].filter(
            (active) =>
              active.owner === b.owner &&
              active.view.state !== "waiting" &&
              active.view.state !== "ended",
          ).length < runCap,
      );
      if (!b) return { offer: null, directives: directives(host) };
      b.deadline = now() + 60000;
      b.offerId = NodeCrypto.randomUUID();
      b.view = { ...b.view, state: "offered", place: null, waitSeconds: null };
      return {
        directives: directives(host),
        offer: {
          id: b.view.id,
          offerId: b.offerId,
          personId: b.owner,
          deadline: new Date(b.deadline).toISOString(),
          ...b.proof,
        },
      };
    },
    read(owner: string, id: string) {
      refresh();
      return ownerReceipt(owned(owner, id));
    },
    cancel(owner: string, id: string) {
      refresh();
      const b = owned(owner, id);
      if (b.view.state === "cleanup_failed") fail("forbidden", "Cleanup needs an admin.");
      stop(b, "cancelled");
      return b.view;
    },
    extend(owner: string, id: string) {
      refresh();
      const b = owned(owner, id);
      const span = hostSpan(b.request.hostId);
      const confirmed = b.view.endsAt === null ? null : Date.parse(b.view.endsAt);
      if (
        !b.offerId ||
        b.view.state !== "running" ||
        confirmed === null ||
        confirmed <= now() ||
        extension === "never" ||
        (extension === "when_line_empty" && waiting(b.request.hostId).length) ||
        step === null ||
        span === null
      )
        return fail("pool_limit_reached", "Extension unavailable.");
      if (b.directive?.action === "extend") return ownerReceipt(b);
      const target = new Date(confirmed + step * 1000);
      if (
        !Number.isFinite(target.getTime()) ||
        target.getUTCFullYear() > 9999 ||
        ((newQueue || personalHosts.has(b.request.hostId)) &&
          target.getTime() > now() + span * 1000)
      )
        return fail("pool_limit_reached", "Extension exceeds the running limit.");
      const endsAt = target.toISOString();
      b.directive = { sandboxId: id, offerId: b.offerId, action: "extend", endsAt };
      return ownerReceipt(b);
    },
    expireOffer(id: string) {
      const b = bookings.get(id);
      if (!b || b.view.state !== "offered") return fail("not_found", "Unknown offer.");
      b.deadline = 0;
      refresh();
    },
    update(host: string, id: string, event: PoolStateUpdate) {
      refresh();
      const span = hostSpan(host);
      const b = bookings.get(id);
      if (!b || b.request.hostId !== host) return fail("not_found", "Unknown offer.");
      const current = {
        sandboxId: id,
        state: b.view.state,
        ...(b.offerId && { offerId: b.offerId }),
      };
      if (b.offerId !== event.offerId)
        return fail("stale_offer", "Offer is no longer current.", current);
      const personalHost = personalHosts.get(host);
      if (
        personalHost &&
        event.machineId !== null &&
        (event.machineId === personalHost.machine ||
          (b.view.machineId !== null && event.machineId !== b.view.machineId) ||
          !isRegisteredSandbox(b.owner, event.machineId, b.request.image))
      )
        return fail("forbidden", "Use the booking's enrolled sandbox machine.", current);
      if (
        event.missingSignIns !== undefined &&
        !config?.missing_sign_ins &&
        !personalHosts.has(host)
      )
        return fail("malformed", "missingSignIns requires the missing_sign_ins Pool flag.");
      if (b.view.control === "outside" && event.missingSignIns !== undefined)
        return fail("malformed", "Outside sandboxes do not report sign-ins.");
      if (event.temporaryAccount && (b.view.control !== "outside" || event.state !== "running"))
        return fail("malformed", "A temporary account requires a running outside booking.");
      const acknowledge = () => {
        const { missingSignIns, ...view } = b.view;
        const signIns = event.missingSignIns ?? missingSignIns;
        b.view = {
          ...view,
          ...(signIns?.length && { missingSignIns: signIns }),
          ...(event.temporaryAccount && { temporaryAccount: true }),
        };
        const { id, state, machineId, endsAt, reason } = view;
        return { id, state, machineId, endsAt, reason };
      };
      if (event.endsAt !== undefined) {
        if (
          b.view.state !== "running" ||
          event.state !== "running" ||
          b.directive?.action !== "extend" ||
          (newQueue || personalHosts.has(host)
            ? Date.parse(event.endsAt) > Date.parse(b.directive.endsAt)
            : event.endsAt !== b.directive.endsAt) ||
          event.machineId !== b.view.machineId
        )
          return fail("forbidden", "Extension does not match the running sandbox.", current);
        delete b.directive;
        b.view = { ...b.view, endsAt: event.endsAt };
        return acknowledge();
      }
      if (event.state === "ending" && b.view.state === "ending") {
        delete b.directive;
        return acknowledge();
      }
      const allowed: Record<PoolSandbox["state"], readonly PoolStateUpdate["state"][]> = {
        waiting: [],
        offered: ["starting"],
        starting: ["running", "ending"],
        running: ["ending"],
        ending: ["ended", "cleanup_failed"],
        ended: [],
        cleanup_failed: ["ended"],
      };
      if (!allowed[b.view.state].includes(event.state))
        return fail("forbidden", "Invalid sandbox transition.", current);
      if (event.state === "running" && !event.machineId)
        fail("malformed", "Running needs a machine id.");
      delete b.directive;
      b.view = {
        ...b.view,
        state: event.state,
        machineId: personalHost ? (event.machineId ?? b.view.machineId) : event.machineId,
        reason: b.view.reason === "revoked" ? "revoked" : event.reason,
        endsAt:
          event.state === "running" && span !== null
            ? new Date(now() + span * 1000).toISOString()
            : b.view.endsAt,
      };
      return acknowledge();
    },
  };
}
