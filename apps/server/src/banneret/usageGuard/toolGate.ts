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
