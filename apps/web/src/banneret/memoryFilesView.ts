// Banneret Hub: what the Memory page says about the agents' own files, from `memory.providerFiles`.
import type { MemoryProviderFilesView, MemoryReviewNote } from "@t3tools/contracts";

import type { MemoryFile } from "./MemorySources";

/** The store a note is in: project and workspace notes share one. */
export const noteLayer = ({ scope }: Pick<MemoryReviewNote, "scope">) =>
  scope === "personal" ? ("personal" as const) : ("workspace" as const);

/** What belongs under one note: the agent files that already have it, and the line it came from. */
export function noteFiles(
  view: MemoryProviderFilesView,
  note: Pick<MemoryReviewNote, "key" | "scope">,
) {
  const layer = noteLayer(note);
  const own = (entry: { readonly layer: string; readonly key: string }) =>
    entry.layer === layer && entry.key === note.key;
  // With matching off every agent gets every note, so there is nothing to say.
  const match = view.matching ? view.matches.find(own) : undefined;
  return {
    alsoIn: (match?.alsoIn ?? []).map((place) => ({
      agent: place.provider,
      place: `${place.file} line ${place.line}`,
      others: match!.sentTo.filter((agent) => agent !== place.provider).join(" and "),
      sentAnyway: place.sendAnyway,
    })),
    link: view.links.find(own),
    /** The project and file a note came from, once it no longer follows them. */
    formerFile: view.unlinked?.find(own)?.file,
  };
}

/** The other projects to choose among, so the choice is offered only when there is one. */
export const otherProjects = ({ projects = [] }: MemoryProviderFilesView) =>
  projects.some((project) => !project.current) ? projects : [];

/** The picker's rows. Two learned files of one agent are told apart by name. */
export function importableFiles(sources: MemoryProviderFilesView["sources"]): MemoryFile[] {
  return sources.map((source) => {
    const alone =
      sources.filter((other) => other.learned && other.provider === source.provider).length === 1;
    return {
      id: source.id,
      name: !source.learned
        ? source.file
        : alone
          ? "Learned memory"
          : `Learned memory · ${source.file}`,
      agent: source.provider,
      where: source.personal ? "yours · goes to Personal" : "this project",
    };
  });
}
