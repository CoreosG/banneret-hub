import type { ComponentProps } from "react";
import { DraftHeroHeadline as Headline } from "../components/chat/DraftHeroHeadline";
import { useProject } from "../state/entities";

export function DraftHeroHeadline(props: ComponentProps<typeof Headline>) {
  const project = useProject(props.activeProjectRef);
  if (project?.legacyScratch) {
    return (
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        What should we work on?
      </h1>
    );
  }
  return <Headline {...props} />;
}
