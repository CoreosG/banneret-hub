// Banneret Hub: what a finished thread's desktop notification does on Windows. The harness is the
// part of ThreadNotificationCoordinator.badge.browser.test.ts this case needs.
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../../test/render";
import { startThreadNotifications } from "../components/ThreadNotificationCoordinator";

const state = vi.hoisted(() => ({ badge: vi.fn() }));
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: (() => shellAtom) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      // Read lazily: the factory runs before this module's own bindings exist.
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  subscribeClientSettings: (() => () => undefined) as never,
  getClientSettings: (() => ({
    notificationMode: "notifications",
    inAppNotificationsEnabled: false,
  })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  setNotificationBadge: state.badge,
}));

const shellAtom = Atom.make<unknown>(null);
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>(["one"]);
const noRequestsAtom = Atom.make(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());

const NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function shell(turnId: string, completedAt: string | null) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          id: "thread",
          projectId: "project",
          title: "Test thread",
          providerInstanceId: "codex",
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: "thread", parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          latestRunId: turnId,
          activeRunId: null,
          status: completedAt === null ? "running" : "completed",
          pendingRuntimeRequest: null,
          latestVisibleMessage: null,
          latestUserMessageAt: null,
          hasActionableProposedPlan: false,
          itemCount: 0,
          visibleItemCount: 0,
          createdAt: NOW,
          updatedAt: NOW,
          latestRunRequestedAt: NOW,
          latestRunStartedAt: NOW,
          latestRunCompletedAt: completedAt === null ? undefined : DateTime.makeUnsafe(completedAt),
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      ],
    }),
  };
}

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

// Windows keeps a requireInteraction toast on screen until dismissed.
it("lets completion toasts time out on Windows and replaces a thread's earlier one", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  using _notification = stubGlobal("Notification", TestNotification);
  await using stack = new AsyncDisposableStack();
  const registry = stack.adopt(AtomRegistry.make(), (made) => made.dispose());
  registry.set(shellAtom, shell("turn", null));
  stack.defer(
    startThreadNotifications(registry, {
      state: { matches: [{ params: {} }] },
      subscribe: () => () => undefined,
    } as unknown as AnyRouter),
  );

  registry.set(shellAtom, shell("turn-1", "2026-09-13T07:00:01.000Z"));
  registry.set(shellAtom, shell("turn-2", null));
  registry.set(shellAtom, shell("turn-2", "2026-09-13T07:00:02.000Z"));

  const [first, second] = TestNotification.sent;
  expect(TestNotification.sent.map(({ options }) => options.requireInteraction)).toEqual([
    undefined,
    undefined,
  ]);
  // Windows closes a toast that reuses a tag, so each has its own and the earlier one is closed.
  expect(second!.tag).not.toBe(first!.tag);
  expect(first!.close).toHaveBeenCalledOnce();
  expect(second!.close).not.toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
});
