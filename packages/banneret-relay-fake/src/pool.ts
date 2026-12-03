// @effect-diagnostics globalDate:off nodeBuiltinImport:off - in-memory relay protocol fixture.
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import type {
  PoolConfig,
  PoolCeilings,
  PoolHostFacts,
  PoolCurrent,
  PoolDirective,
  PoolLimitsPolicy,
  PoolSandbox,
  PoolSandboxRequest,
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
  offerId: string | null;
};
type PoolError =
  | "stale_offer"
  | "pool_limit_reached"
  | "not_offered"
  | "not_found"
  | "forbidden"
  | "malformed";

export function createPool(
  config: PoolConfig | undefined,
  fail: (code: PoolError, message: string, current?: PoolCurrent) => never,
) {
  const seconds = (duration: string) =>
    Number(duration.slice(0, -1)) *
    (duration.endsWith("h") ? 3600 : duration.endsWith("m") ? 60 : 1);
  const lifespan = seconds(config?.sandboxes.time_limit ?? "2h");
  const extension = seconds(config?.sandboxes.extend ?? "1h");
  const hosts = new Map<
    string,
    { facts: PoolHostFacts; received: number; policy: PoolLimitsPolicy }
  >();
  function smallerCapacity(a: string, b: string) {
    const bytes = (capacity: string) =>
      BigInt(capacity.slice(0, -1)) * 1024n ** BigInt("KMG".indexOf(capacity.slice(-1)) + 1);
    return bytes(a) <= bytes(b) ? a : b;
  }
  const overrides = new Map<string, PoolCeilings>();
  function requestedFor(host: string): PoolCeilings {
    const limits = config?.hosts.find((h) => h.id === host);
    if (!config || !limits) return fail("not_found", "Unknown host.");
    return overrides.get(host) ?? { limits, sizes: config.sandboxes.sizes };
  }
  function clamp(facts: PoolCeilings, requested: PoolCeilings): PoolCeilings {
    const local = facts.limits;
    const configured = requested.limits;
    const each = local.workspaceLimits.each;
    const specified = configured.workspaceLimits.each;
    const names = Object.keys(facts.sizes).filter((name) => Object.hasOwn(requested.sizes, name));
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
    const slots = (limits: PoolCeilings["limits"], name: string) =>
      Object.hasOwn(limits.sandbox_slots, name) ? limits.sandbox_slots[name]! : 0;
    return {
      sizes,
      limits: {
        id: local.id,
        workspaces: local.workspaces === "on" ? configured.workspaces : "off",
        showNames: local.showNames === "on" ? configured.showNames : "off",
        sandbox_slots: Object.fromEntries(
          names.map((name) => [name, Math.min(slots(local, name), slots(configured, name))]),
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
  const refresh = () => {
    const now = Date.now();
    for (const b of bookings.values()) {
      if (b.view.state === "offered" && now >= b.deadline) {
        b.view = { ...b.view, state: "waiting" };
        b.offerId = null;
      }
      if (b.view.state === "waiting") {
        const place = waiting(b.request.hostId).indexOf(b) + 1;
        b.view = { ...b.view, place, waitSeconds: (place - 1) * lifespan };
      }
    }
  };
  const mustHost = (id: string) => hosts.get(id) ?? fail("not_offered", "Host has not reported.");
  const reportedFreeSlots = ({ contention }: PoolHostFacts, size: string) =>
    Object.hasOwn(contention.freeSlots, size) ? contention.freeSlots[size]! : 0;
  const offeredSlots = (policy: PoolLimitsPolicy, size: string) =>
    Object.hasOwn(policy.limits.sandbox_slots, size) ? policy.limits.sandbox_slots[size]! : 0;
  const owned = (owner: string, id: string) => {
    const b = bookings.get(id);
    return b?.owner === owner ? b : fail("not_found", "Unknown sandbox.");
  };
  return {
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
              (Object.hasOwn(requested.limits.sandbox_slots, name)
                ? requested.limits.sandbox_slots[name]
                : 0),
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
      if (!config || !configured) return fail("not_offered", "Unknown pool host.");
      const policy = { ...clamp(facts, requestedFor(host)), warnings: config.warnings };
      for (const w of facts.workspaces) workspaces.get(w.personId)?.delete(host);
      hosts.set(host, { facts, received: Date.now(), policy });
      return { ...policy, directives: directives(host) };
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
      return [...workspaces].flatMap(([owner, requests]) =>
        [...requests.values()]
          .filter((w) => w.state === "asked")
          .map((w) => ({
            id: w.id,
            createdAt: w.createdAt,
            kind: "workspace_request",
            title: `Workspace on ${w.hostId} requested by ${owner}`,
          })),
      );
    },
    list(owner: string): PoolView {
      refresh();
      const mine = new Map<string, PoolView["me"]["workspaces"][number]>();
      for (const w of workspaces.get(owner)?.values() ?? [])
        mine.set(w.hostId, { hostId: w.hostId, state: w.state, resources: null });
      const rows = (config?.hosts ?? []).map(({ id: hostId }) => {
        const report = hosts.get(hostId);
        if (!report)
          return {
            hostId,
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
          workspaces: policy.limits.workspaces,
          showNames: policy.limits.showNames,
          reporting: Date.now() - received < 120000,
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
                    Math.min(limit - sizeHeld.length, reportedFreeSlots(facts, name) - pending),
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
        sandboxes: config?.sandboxes ?? null,
        bookings: [...bookings.values()]
          .filter((b) => b.owner === owner)
          .map((b) => ({ id: b.view.id, hostId: b.request.hostId })),
        hosts: rows,
        me: { workspaces: [...mine.values()] },
      };
    },
    enqueue(owner: string, request: PoolSandboxRequest, proof: Proof) {
      const { policy } = mustHost(request.hostId);
      if (offeredSlots(policy, request.size) <= 0)
        fail("not_offered", "This host does not offer that sandbox size.");
      refresh();
      if (!config?.sandboxes.images.some((i) => i.digest === request.image))
        fail("not_offered", "Unknown image digest.");
      if (
        [...bookings.values()].filter((b) => b.owner === owner && b.view.state === "waiting")
          .length >= (config?.sandboxes.per_person.waiting ?? 1)
      )
        fail("pool_limit_reached", "One waiting request per person.");
      const id = NodeCrypto.randomUUID();
      const view: PoolSandbox = {
        taskId: request.taskId ?? null,
        id,
        state: "waiting",
        place: waiting(request.hostId).length + 1,
        waitSeconds: waiting(request.hostId).length * lifespan,
        machineId: null,
        endsAt: null,
        reason: null,
      };
      bookings.set(id, { owner, request, view, proof, deadline: 0, offerId: null });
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
        Date.now() - report.received >= 120000 ||
        report.facts.contention.busy ||
        held.length >= offeredSlots(report.policy, size) ||
        pending.length >= reportedFreeSlots(report.facts, size)
      )
        return { offer: null, directives: directives(host) };
      const b = waiting(host).find(
        (b) =>
          b.request.size === size &&
          [...bookings.values()].filter(
            (active) =>
              active.owner === b.owner &&
              active.view.state !== "waiting" &&
              active.view.state !== "ended",
          ).length < (config?.sandboxes.per_person.running ?? 1),
      );
      if (!b) return { offer: null, directives: directives(host) };
      b.deadline = Date.now() + 60000;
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
      return owned(owner, id).view;
    },
    cancel(owner: string, id: string) {
      refresh();
      const b = owned(owner, id);
      if (b.view.state === "cleanup_failed") fail("forbidden", "Cleanup needs an admin.");
      const unacknowledged = b.view.state === "waiting" || b.view.state === "offered";
      if (unacknowledged) b.offerId = null;
      if (b.offerId && (b.view.state === "starting" || b.view.state === "running"))
        b.directive = { sandboxId: id, offerId: b.offerId, action: "cancel" };
      if (b.view.state !== "ended")
        b.view = {
          ...b.view,
          state: unacknowledged ? "ended" : "ending",
          place: null,
          waitSeconds: null,
          reason: "cancelled",
        };
      return b.view;
    },
    extend(owner: string, id: string) {
      refresh();
      const b = owned(owner, id);
      if (
        !b.offerId ||
        b.view.state !== "running" ||
        !b.view.endsAt ||
        waiting(b.request.hostId).length
      )
        return fail("pool_limit_reached", "Extension unavailable.");
      const endsAt = new Date(Date.parse(b.view.endsAt) + extension * 1000).toISOString();
      b.directive = { sandboxId: id, offerId: b.offerId, action: "extend", endsAt };
      b.view = { ...b.view, endsAt };
      return b.view;
    },
    expireOffer(id: string) {
      const b = bookings.get(id);
      if (!b || b.view.state !== "offered") return fail("not_found", "Unknown offer.");
      b.deadline = 0;
      refresh();
    },
    update(host: string, id: string, event: PoolStateUpdate) {
      refresh();
      const b = bookings.get(id);
      if (!b || b.request.hostId !== host) return fail("not_found", "Unknown offer.");
      const current = {
        sandboxId: id,
        state: b.view.state,
        ...(b.offerId && { offerId: b.offerId }),
      };
      if (b.offerId !== event.offerId)
        return fail("stale_offer", "Offer is no longer current.", current);
      if (event.endsAt !== undefined) {
        if (
          b.view.state !== "running" ||
          event.state !== "running" ||
          event.endsAt !== b.view.endsAt ||
          event.machineId !== b.view.machineId
        )
          return fail("forbidden", "Extension does not match the running sandbox.", current);
        delete b.directive;
        return b.view;
      }
      if (event.state === "ending" && b.view.state === "ending") {
        delete b.directive;
        return b.view;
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
        machineId: event.machineId,
        reason: event.reason,
        endsAt:
          event.state === "running"
            ? new Date(Date.now() + lifespan * 1000).toISOString()
            : b.view.endsAt,
      };
      return b.view;
    },
  };
}
