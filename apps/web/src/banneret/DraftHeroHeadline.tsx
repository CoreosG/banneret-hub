import { isRetiredScratchRoot } from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { DraftHeroHeadline as Headline } from "../components/chat/DraftHeroHeadline";
import { useProject } from "../state/entities";

export function DraftHeroHeadline(props: ComponentProps<typeof Headline>) {
  const project = useProject(props.activeProjectRef);
  // A draft can still point at an older server's scratch project.
  if (project && isRetiredScratchRoot(project.workspaceRoot)) {
    return (
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        What should we work on?
      </h1>
    );
  }
  return <Headline {...props} />;
}
