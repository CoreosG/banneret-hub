import { OUTSIDE_WRITE_TOOL } from "../sandbox/OutsideThread.ts";
// Banneret Hub: which usage-switch calls always need an approval card. A tool row set to Auto, or an
// "always allow" rule, never lets a switch or an undo through: moving a workspace's work to another
// provider is the person's decision each time. A preview changes nothing and needs no card.
const USAGE_SWITCH_TOOL = "banneret_usage_switch";

export const mainChangeAction = (name: string, args: unknown) => {
  if (
    name !== "banneret_orchestrator" ||
    typeof args !== "object" ||
    args === null ||
    !("action" in args) ||
    ("projectId" in args && args.projectId !== undefined)
  )
    return undefined;
  return args.action === "set" || args.action === "clear" ? args.action : undefined;
};

export const alwaysNeedsCard = (name: string, args: unknown) =>
  mainChangeAction(name, args) !== undefined ||
  name === OUTSIDE_WRITE_TOOL ||
  (name === USAGE_SWITCH_TOOL &&
    !(typeof args === "object" && args !== null && "action" in args && args.action === "preview"));
