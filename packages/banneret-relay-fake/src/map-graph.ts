import type { StagePlan } from "./stage-plan.ts";

export type PlanItem = StagePlan["items"][number];

type Edge = { readonly reference: string; readonly key: string };
type Node = {
  readonly key: string;
  readonly planId: string;
  readonly item: PlanItem;
  readonly edges: ReadonlyArray<Edge>;
};

const itemKey = (planId: string, itemId: string) => `${planId}:${itemId}`;

export function mapGraph(plans: ReadonlyMap<string, StagePlan | null>) {
  const localIds = new Map(
    [...plans].map(([id, plan]) => [id, new Set(plan?.items.map((item) => item.id))]),
  );
  const nodes = new Map<string, Node>();
  const malformed = new Map<string, string>();
  for (const [planId, plan] of plans) {
    for (const item of plan?.items ?? []) {
      const key = itemKey(planId, item.id);
      const edges = (item.restsOn ?? []).map((reference) => ({
        reference,
        key:
          !reference.includes(":") || localIds.get(planId)?.has(reference)
            ? itemKey(planId, reference)
            : reference,
      }));
      nodes.set(key, { key, planId, item, edges });
    }
  }

  const reverse = new Map<string, string[]>();
  for (const node of nodes.values()) {
    for (const edge of node.edges) {
      if (nodes.has(edge.key)) {
        const incoming = reverse.get(edge.key) ?? [];
        incoming.push(node.key);
        reverse.set(edge.key, incoming);
      } else {
        const target = edge.key.slice(0, edge.key.indexOf(":"));
        if (plans.get(target) !== null && !malformed.has(node.planId)) {
          malformed.set(
            node.planId,
            `Item ${node.item.id} rests on ${edge.reference}, which does not exist.`,
          );
        }
      }
    }
  }

  // Finish dependencies first. Use an explicit stack for chains spanning many plans.
  const visited = new Set<string>();
  const order: Node[] = [];
  for (const root of nodes.values()) {
    if (visited.has(root.key)) continue;
    const stack = [{ node: root, next: 0 }];
    visited.add(root.key);
    while (stack.length > 0) {
      const frame = stack.at(-1)!;
      const edge = frame.node.edges[frame.next++];
      if (edge === undefined) {
        order.push(frame.node);
        stack.pop();
      } else {
        const node = nodes.get(edge.key);
        if (node !== undefined && !visited.has(node.key)) {
          visited.add(node.key);
          stack.push({ node, next: 0 });
        }
      }
    }
  }

  // Reversing the edges in reverse finish order finds every member of each cycle.
  visited.clear();
  for (const root of order.toReversed()) {
    if (visited.has(root.key)) continue;
    const component: string[] = [];
    const stack = [root.key];
    visited.add(root.key);
    while (stack.length > 0) {
      const key = stack.pop()!;
      component.push(key);
      for (const next of reverse.get(key) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push(next);
      }
    }
    if (component.length === 1 && !root.edges.some((edge) => edge.key === root.key)) continue;
    for (const key of component) {
      const node = nodes.get(key)!;
      malformed.set(node.planId, `A dependency cycle includes ${node.key}.`);
    }
  }

  const partial = new Set<string>();
  const usable = order.filter((node) => !malformed.has(node.planId));
  for (const node of usable) {
    for (const edge of node.edges) {
      const target = edge.key.slice(0, edge.key.indexOf(":"));
      if (plans.get(target) === null || malformed.has(target)) partial.add(node.planId);
    }
  }
  return { order: usable, malformed, partial };
}

const BLOCKING = new Set(["needs_you", "sent_back", "ruled_dead", "blocked"]);
const STATUS_WORD: Readonly<Record<string, string>> = {
  needs_you: "needs you",
  sent_back: "was sent back",
  ruled_dead: "was ruled dead",
  blocked: "is blocked",
};

type OwnStatus = { readonly status: string; readonly statusWhy: string };

export function resolveMapStatuses(
  order: ReturnType<typeof mapGraph>["order"],
  ownStatus: (planId: string, item: PlanItem) => OwnStatus | undefined,
) {
  const resolved = new Map<
    string,
    OwnStatus & {
      title: string;
      restsOn: string[];
      blockedBy: string[];
    }
  >();
  for (const { key, planId, item, edges } of order) {
    const own = ownStatus(planId, item);
    if (own === undefined) continue;
    const restsOn: string[] = [];
    const blockedBy: string[] = [];
    const seen = new Set<string>();
    let first: { readonly title: string; readonly status: string } | undefined;
    for (const edge of edges) {
      const target = resolved.get(edge.key);
      if (target === undefined || seen.has(edge.key)) continue;
      seen.add(edge.key);
      const reference = edge.key.startsWith(`${planId}:`)
        ? edge.key.slice(planId.length + 1)
        : edge.reference;
      restsOn.push(reference);
      if (!BLOCKING.has(target.status)) continue;
      blockedBy.push(reference);
      first ??= target;
    }
    const result =
      first !== undefined && (own.status === "built" || own.status === "planned")
        ? {
            status: "blocked",
            statusWhy:
              `Blocked by "${first.title}", which ${STATUS_WORD[first.status] ?? "is blocked"}.`.slice(
                0,
                240,
              ),
          }
        : own;
    resolved.set(key, { ...result, title: item.title, restsOn, blockedBy });
  }
  return (planId: string, id: string) => resolved.get(itemKey(planId, id));
}
