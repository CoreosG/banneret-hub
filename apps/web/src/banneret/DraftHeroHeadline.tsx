import type { ComponentProps } from "react";
import { DraftHeroHeadline as Headline } from "../components/chat/DraftHeroHeadline";
import { useProject } from "../state/entities";
import { isWorkspaceScratch } from "./workspaces.logic";

export function DraftHeroHeadline(props: ComponentProps<typeof Headline>) {
  const project = useProject(props.activeProjectRef);
  // Upstream's headline covers the current home; every other scratch root gets the same question.
  if (project && !project.isScratch && isWorkspaceScratch(project)) {
    return (
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        What should we work on?
      </h1>
    );
  }
  return <Headline {...props} />;
}
