// Banneret Hub: which usage-switch calls always need an approval card. A tool row set to Auto, or an
// "always allow" rule, never lets a switch or an undo through: moving a workspace's work to another
// provider is the person's decision each time. A preview changes nothing and needs no card.
export const USAGE_SWITCH_TOOL = "banneret_usage_switch";

export const alwaysNeedsCard = (name: string, args: unknown) =>
  name === USAGE_SWITCH_TOOL &&
  !(typeof args === "object" && args !== null && "action" in args && args.action === "preview");
