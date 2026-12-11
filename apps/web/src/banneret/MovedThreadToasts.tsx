// Banneret Hub: when a move the app watched finishes and left scheduled tasks behind, says so, with the
// way to them and to the old copy. A move that left none says nothing more than T3 does.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent } from "react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useConnectedEnvironmentIds } from "../state/environments";
import { environmentThreadShells } from "../state/threads";
import { movedToast } from "./MoveFollowUps";
import { newlyMoved, tasksLeftBehind, type MovedThread } from "./moveFollowUps.logic";
import { showOldCopy } from "./oldCopy";
import { callOrchestrator, PERSONAL_ORIGIN } from "./orchestratorStore";

export function MovedThreadToasts() {
  const navigate = useNavigate();
  const connected = useConnectedEnvironmentIds();

  const say = useEffectEvent(async (thread: MovedThread, tasks: number) => {
    // The machine it went to is the one that knows whether it took the main orchestrator role.
    const there = connected.includes(thread.to.environmentId)
      ? await callOrchestrator(
          { environmentId: thread.to.environmentId, relayOrigin: PERSONAL_ORIGIN },
          { action: "get", relayOrigin: PERSONAL_ORIGIN },
        )
      : null;
    const id = toastManager.add(
      movedToast({
        machine: thread.to.label,
        pausedTasks: tasks,
        roleMoved: there?.ok === true && there.value.main === thread.to.threadId,
        onReviewTasks: () => {
          toastManager.close(id);
          void navigate({ to: "/needs" });
        },
        onShowOldCopy: () => {
          toastManager.close(id);
          showOldCopy(thread);
          const old = scopeThreadRef(thread.environmentId, thread.threadId);
          void navigate({ to: "/$environmentId/$threadId", params: old });
        },
      }),
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds registry subscriptions that raise an imperative toast while mounted
  useEffect(() => {
    const seen = new Map<string, string | null>();
    const waiting = new Set<() => void>();
    const stop = appAtomRegistry.subscribe(
      environmentThreadShells.threadShellsAtom,
      (shells) => {
        for (const thread of newlyMoved(seen, shells)) {
          const tasks = serverEnvironment.scheduledTasksLive({
            environmentId: thread.environmentId,
            input: {},
          });
          let done = false;
          const read = appAtomRegistry.subscribe(
            tasks,
            (result) => {
              if (done || !AsyncResult.isSuccess(result)) return;
              done = true;
              const left = tasksLeftBehind(result.value.tasks, thread.threadId).length;
              if (left > 0) void say(thread, left);
              // Read once. Released afterwards: `immediate` runs this before `read` exists.
              queueMicrotask(() => {
                if (waiting.delete(read)) read();
              });
            },
            { immediate: true },
          );
          waiting.add(read);
        }
      },
      { immediate: true },
    );
    return () => {
      stop();
      for (const read of waiting) read();
    };
  }, []);
  return null;
}
