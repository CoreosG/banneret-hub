// Banneret Hub: shared fixtures for the Orchestrator surface's browser tests. The tests mock the hooks that
// read this machine (thread shells, the relay feed, held calls, the orchestrator role) and set them here.
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult } from "effect/reactivity";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { vi } from "vite-plus/test";

import {
  readThreadShell,
  useDescendantSubagentShells,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { forgetOpenItems, setOpenItemsClient, type OpenItem } from "./openItems";
import { useOrchestratorRole } from "./role";
import { useSurfaceState } from "./surfaceState";

const held = { calls: [] as unknown[] };
/** Where each thread is for the workspace under test; a thread not listed is the workspace's own. */
export const places = new Map<string, "here" | "other" | "absent">();
export const placeOf = (_environmentId: string, threadId: string) => places.get(threadId) ?? "here";
export const heldAtom = () => Atom.make(AsyncResult.success(held.calls as never));

export const thread = { environmentId: "desk", threadId: "orch" } as unknown as ScopedThreadRef;
export const main = {
  role: "main",
  environmentId: "desk",
  relayOrigin: "https://relay.test",
  projectId: null,
} as never;
export const shell = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    environmentId: "desk",
    title: `Thread ${id}`,
    runtime: { status: "idle", activityStartedAt: "2026-12-06T11:48:00.000Z" },
    lineage: { parentThreadId: "orch", relationshipToParent: "subagent", rootThreadId: "orch" },
    archivedAt: null,
    updatedAt: "2026-12-06T11:00:00.000Z",
    ...extra,
  }) as never;
/** An agent under the orchestrator, as the Subagents tab's tree reads it. */
export const agent = (id: string, status: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    title: `Thread ${id}`,
    status,
    activityRunStatus: status === "running" ? "running" : null,
    activityRunStartedAt: DateTime.makeUnsafe("2026-12-06T11:48:00.000Z"),
    createdAt: DateTime.makeUnsafe("2026-12-06T11:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-12-06T11:00:00.000Z"),
    creationSource: "agent",
    pendingBackgroundTasks: [],
    lineage: { parentThreadId: "orch", relationshipToParent: "subagent", rootThreadId: "orch" },
    ...extra,
  }) as never;
export const call = {
  id: "c1",
  threadId: "t-release",
  threadTitle: "Release",
  name: "banneret_chat_post",
  state: "pending",
  created: 4_102_444_800_000,
};
export const item = (extra: Record<string, unknown> = {}) =>
  ({
    id: "oi_000000000000000000000001",
    workspace: "w1",
    thread: "orch",
    role: "main",
    project: null,
    title: "The retry test fails: change the test or the fix?",
    summary: "The merge is paused.",
    kind: "answer",
    status: "open",
    createdAt: "2026-12-06T11:48:00.000Z",
    updatedAt: "2026-12-06T11:55:00.000Z",
    updated: true,
    revision: 2,
    entries: 2,
    resolution: null,
    options: [
      { id: "o1", label: "Change the test.", recommended: true },
      { id: "o2", label: "Keep the test and rework the fix.", recommended: false },
    ],
    briefing: [
      {
        seq: 1,
        at: "2026-12-06T11:48:00.000Z",
        happened: "The retry test expects two deliveries.",
      },
      {
        seq: 2,
        at: "2026-12-06T11:55:00.000Z",
        findings: ["The merge is paused."],
        done: ["Paused the merge."],
        links: [{ title: "Pull request 475", url: "https://github.com/acme/web/pull/475" }],
      },
    ],
    ...extra,
  }) as unknown as OpenItem;

/** What the list sends: no briefing and no options. */
const summary = ({ options: _options, briefing: _briefing, ...rest }: OpenItem) => rest;

export function setUp(options: {
  calls?: unknown[];
  shells?: unknown[];
  agents?: unknown[];
  items?: OpenItem[];
  needs?: unknown[];
}) {
  held.calls = options.calls ?? [];
  vi.mocked(useOrchestratorRole).mockReturnValue(main);
  vi.mocked(useQuietThreadShells).mockReturnValue((options.shells ?? []) as never);
  vi.mocked(useDescendantSubagentShells).mockReturnValue((options.agents ?? []) as never);
  vi.mocked(readThreadShell).mockImplementation(() => ({}) as never);
  vi.mocked(useEnterpriseFeed).mockReturnValue(
    options.needs
      ? ({
          environmentId: "desk",
          target: { environmentId: "desk", relayOrigin: "https://relay.test" },
          workspace: { id: "w1", name: "Company workspace" },
          enrolment: { me: { login: "person-a" } },
          feed: { sectionsKnown: true, sections: ["needs"], needs: options.needs },
        } as never)
      : null,
  );
  const acted: unknown[] = [];
  const listed: string[] = [];
  const store = new Map((options.items ?? []).map((i) => [i.id, i]));
  setOpenItemsClient({
    list: async (_environmentId, _workspaceId, show) => {
      listed.push(show);
      const closed = (i: OpenItem) => ["answered", "approved", "dismissed"].includes(i.status);
      return [...store.values()].filter((i) => closed(i) === (show === "closed")).map(summary);
    },
    act: async (input) => {
      acted.push({
        id: input.id,
        action: input.action,
        option: input.option,
        text: input.text,
        revision: input.revision,
      });
      const current = store.get(input.id)!;
      const decided = !["open", "seen"].includes(input.action);
      // A decision names the revision the person saw; a changed item refuses it.
      if (decided && input.action !== "reopen" && input.revision !== current.revision)
        throw Object.assign(new Error("stale"), { code: "stale" });
      const status = {
        answer: "answered",
        approve: "approved",
        dismiss: "dismissed",
        decideLater: "decided_later",
        reopen: "open",
      }[input.action as string];
      const next = {
        ...current,
        updated:
          input.action === "open" || input.action === "seen" || input.action === "answer"
            ? false
            : current.updated,
        ...(status ? { status } : {}),
      } as unknown as OpenItem;
      store.set(next.id, next);
      return next;
    },
  });
  return { acted, store, listed };
}
export const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    setOpenItemsClient({ list: async () => [], act: () => Promise.reject(new Error("no client")) });
    forgetOpenItems();
    places.clear();
    vi.mocked(useOrchestratorRole).mockReset();
    vi.mocked(useQuietThreadShells).mockRestore();
    vi.mocked(useDescendantSubagentShells).mockRestore();
    vi.mocked(readThreadShell).mockRestore();
    useSurfaceState.setState({ byPerson: {}, foldedStrips: [] });
  },
});
