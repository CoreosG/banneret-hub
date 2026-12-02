// Banneret Hub: a linked thread's `linkOrigin.label` is the link's session name, "<app> · <env>".
// Threads official T3 Code started say "T3 Code" there; show only the environment, store as is.
// `\x20` keeps brand.mjs from rewriting the official name in this pattern.
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts";

const APP_PREFIX = /^(?:T3\x20Code|Banneret Hub) · /;

type Origin = Pick<OrchestrationV2LinkOrigin, "label"> | null | undefined;
type Machine = { readonly label: string } | null;

export function linkOriginLabel(origin: Origin): string | undefined;
export function linkOriginLabel(origin: Origin, machine: Machine): string;
export function linkOriginLabel(origin: Origin, machine?: Machine) {
  const name = origin?.label.replace(APP_PREFIX, "");
  return machine === undefined ? name : (machine?.label ?? name ?? "");
}
