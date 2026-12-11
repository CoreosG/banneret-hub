// Banneret Hub: adding a folder or repository that has an archived project asks which the person
// wants, instead of bringing it back unasked. `ArchivedProjectDialog.tsx` shows the question.

export type ArchivedProjectChoice = "restore" | "fresh";

export interface ArchivedProjectQuestion {
  readonly title: string;
  readonly resolve: (choice: ArchivedProjectChoice | null) => void;
}

let question: ArchivedProjectQuestion | null = null;
const listeners = new Set<() => void>();

function publish(next: ArchivedProjectQuestion | null) {
  question = next;
  for (const listener of listeners) listener();
}

export const readArchivedProjectQuestion = () => question;

export function subscribeArchivedProjectQuestion(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Answers the open question; null is a dismissal, which does nothing. */
export function answerArchivedProject(choice: ArchivedProjectChoice | null) {
  const asked = question;
  if (!asked) return;
  publish(null);
  asked.resolve(choice);
}

export function askAboutArchivedProject(title: string) {
  // A newer question replaces an unanswered one.
  answerArchivedProject(null);
  return new Promise<ArchivedProjectChoice | null>((resolve) => publish({ title, resolve }));
}

/** What adding a folder does, given the project already on it. */
export async function resolveReAdd<
  TProject extends {
    readonly title: string;
    readonly archivedAt?: string | null | undefined;
  },
>(existing: TProject | undefined, ask = askAboutArchivedProject) {
  if (existing === undefined) return { action: "create", startFresh: false } as const;
  if (existing.archivedAt == null) {
    return { action: "open", project: existing, restore: false } as const;
  }
  const choice = await ask(existing.title);
  if (choice === "restore") return { action: "open", project: existing, restore: true } as const;
  if (choice === "fresh") return { action: "create", startFresh: true } as const;
  return { action: "cancel" } as const;
}
