// The invented company every mockup shows: "Northstar", three projects and a few chats.
import { EnvironmentId, ProjectId, ThreadId, type BanneretWorkspace } from "@t3tools/contracts";

import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeThread,
} from "../test/fakeEnvironment";

export const MACHINE = ENVIRONMENT_ID as EnvironmentId;
export const RELAY = "https://relay.northstar.example";
export const NORTHSTAR_ID = "ent-0123456789abcdef";
const NOTES = ProjectId.make("project-notes");
const DOCS = ProjectId.make("project-docs");

function chat(
  id: string,
  title: string,
  question: string,
  answer: string,
  projectId: ProjectId = PROJECT_ID,
): FakeThread {
  const thread = threadWithHistory(id, 1);
  const [user, assistant] = thread.items;
  return {
    ...thread,
    id: ThreadId.make(id),
    title,
    projectId,
    items: [{ ...user!, text: question } as never, { ...assistant!, text: answer } as never],
  };
}

export const THREADS = {
  orchestrator: chat(
    "my-orchestrator",
    "My orchestrator",
    "Keep the website redesign moving.",
    "On it. Two agents are on the redesign:\n\n- the header spacing fix is in review\n- the release notes draft is waiting for the final list of changes\n\nI'll report back here when either one needs a decision.",
  ),
  header: chat(
    "fix-header",
    "Fix header spacing",
    "Tighten the header spacing on small screens.",
    "Done. The header now uses less vertical space below 640px:\n\n- padding went from `py-4` to `py-2`\n- the logo no longer wraps onto a second line\n\nThe targeted checks pass.",
  ),
  redesign: chat(
    "plan-redesign",
    "Plan the redesign",
    "Plan the website redesign.",
    "Here is a plan in three steps: header, navigation, then the landing page.",
  ),
  notes: chat(
    "release-notes",
    "Draft release notes",
    "Draft the release notes.",
    "Here is a first draft. It groups the changes into **New**, **Fixed** and **Changed**.",
  ),
  review: chat(
    "weekly-review",
    "Weekly review",
    "Summarise last week.",
    "Last week closed six changes and opened two.",
    NOTES,
  ),
  docs: chat(
    "setup-guide",
    "Update setup guide",
    "Update the setup guide.",
    "The guide now covers the new install step.",
    DOCS,
  ),
} satisfies Record<string, FakeThread>;

export const threadPath = (thread: FakeThread) => `/${MACHINE}/${thread.id}`;

export const northstar: BanneretWorkspace = {
  id: NORTHSTAR_ID,
  name: "Northstar",
  kind: "enterprise",
  updatedAt: "2026-03-01T00:00:00.000Z",
  projectKeys: [
    `path:${ENVIRONMENT_ID}:/workspace/render`,
    `path:${ENVIRONMENT_ID}:/workspace/Notes`,
    `path:${ENVIRONMENT_ID}:/workspace/Docs`,
  ],
  relay: { origin: RELAY, displayName: "Northstar" },
};

/** Called once before the app loads; a scene calls it again to change what the machine offers. */
export function installWorld(options?: {
  readonly capabilities?: Record<string, unknown>;
  readonly settings?: Record<string, unknown>;
  /** Threads left out of the sidebar. */
  readonly without?: ReadonlyArray<FakeThread>;
}) {
  const shown = Object.values(THREADS).filter((thread) => !options?.without?.includes(thread));
  installFakeEnvironment(shown, {
    ...(options?.capabilities ? { capabilities: options.capabilities } : {}),
    ...(options?.settings ? { settings: options.settings } : {}),
    names: { machine: "This computer", project: "Website" },
    extraProjects: [
      { id: NOTES, title: "Notes" },
      { id: DOCS, title: "Docs" },
    ],
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
}
