// Banneret Hub: the orchestrator's mark. A project orchestrator wears the same mark with a folder
// badge, tinted with its project's colour, so it reads apart from the main orchestrator everywhere.
import { FolderIcon, WorkflowIcon } from "lucide-react";

import { cn } from "../../lib/utils";

/** Four tints a project can wear, picked from the project id so a project keeps its colour. */
const TINTS = [
  "text-blue-600 dark:text-blue-400",
  "text-teal-600 dark:text-teal-400",
  "text-violet-600 dark:text-violet-400",
  "text-amber-600 dark:text-amber-400",
];
export function projectTint(projectId: string | null | undefined) {
  let sum = 0;
  for (const ch of projectId ?? "") sum = (sum + ch.charCodeAt(0)) % TINTS.length;
  return TINTS[sum] ?? TINTS[0];
}

export function OrchestratorIcon(props: {
  readonly project?: { readonly id: string | null } | undefined;
  readonly className?: string | undefined;
}) {
  if (props.project === undefined)
    return <WorkflowIcon aria-hidden className={cn("size-3.5 shrink-0", props.className)} />;
  return (
    <span
      data-testid="project-orchestrator-icon"
      className={cn(
        "relative inline-flex shrink-0",
        projectTint(props.project.id),
        props.className,
      )}
    >
      <WorkflowIcon aria-hidden className="size-3.5" />
      <span
        aria-hidden
        className="-right-1 -bottom-1 absolute flex size-2.5 items-center justify-center rounded-full bg-background"
      >
        <FolderIcon className="size-2" />
      </span>
    </span>
  );
}
