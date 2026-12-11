import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect } from "react";

import {
  movedToast,
  OldCopyNotice,
  PausedAfterMove,
  RoleMovesAlert,
  RoleStaysNote,
  WakeMachine,
} from "~/banneret/MoveFollowUps";
import { openMovePicker, useMovePicker } from "~/banneret/threadMoveStore";
import { QuietLine } from "~/banneret/ui/QuietLine";
import { Badge } from "~/components/ui/badge";
import { toastManager } from "~/components/ui/toast";
import { openThreadHandoffDialog } from "~/state/threadHandoff";
import { answerRpc } from "../../test/fakeEnvironment";
import { byText, Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { installWorld, MACHINE, THREADS, threadPath } from "../world";

const ref = scopeThreadRef(MACHINE, THREADS.orchestrator.id);
const GONE = ["moved", "needs", "recreateFailed", "needsEmpty"];
const MACHINES = ["machines", "offline", "waking", "wakeFailed"];
const STUDIO_REASON: Record<string, string> = {
  offline: "Asleep or off",
  waking: "Waking… this can take a minute",
  wakeFailed: "Still not answering after the wake command",
};

/** The picker needs the thread loaded before it can open. */
function OpenPicker() {
  useEffect(() => {
    const timer = setInterval(() => {
      if (useMovePicker.getState().ref) clearInterval(timer);
      else void openMovePicker(ref);
    }, 400);
    return () => clearInterval(timer);
  }, []);
  return null;
}

function OpenHandoff() {
  useEffect(() => openThreadHandoffDialog(ref), []);
  return null;
}

function MovedToast() {
  useEffect(() => {
    const id = toastManager.add(
      movedToast({ machine: "Laptop", pausedTasks: 2, onReviewTasks: noop, onShowOldCopy: noop }),
    );
    return () => toastManager.close(id);
  }, []);
  return null;
}

const studioOption = () =>
  byText('[role="dialog"] label span.truncate', "Studio PC")?.closest("label");
const quietLine = () => document.querySelector('[data-slot="quiet-line"]');
const TASKS = [
  { id: "morning", name: "Morning summary", schedule: "Every weekday at 9:00" },
  { id: "friday", name: "Friday review", schedule: "Fridays at 16:00" },
];

function Layer({ state }: { readonly state: string }) {
  if (state === "picker")
    return (
      <>
        <OpenPicker />
        <Inject anchor={() => document.querySelector('[data-slot="command-footer"]')} place="last">
          <RoleStaysNote />
        </Inject>
      </>
    );
  if (MACHINES.includes(state))
    return (
      <>
        <OpenHandoff />
        {state === "machines" ? null : (
          <Inject anchor={studioOption} place="after">
            <WakeMachine
              state={state === "offline" ? "asleep" : state === "waking" ? "waking" : "failed"}
              command="wake studio-pc"
              onWake={noop}
              onCopy={noop}
            />
          </Inject>
        )}
        <Inject
          anchor={() => document.querySelector('[role="dialog"] [role="radiogroup"]')}
          place="after"
        >
          <div className="pt-4">
            <RoleMovesAlert machine="Laptop" />
          </div>
        </Inject>
      </>
    );
  if (state === "moved") return <MovedToast />;
  if (state === "oldCopy")
    return (
      <>
        <Inject
          anchor={() => document.querySelector('[aria-label="Thread actions for My orchestrator"]')}
          place="after"
        >
          <Badge variant="outline" className="ms-2">
            Old copy
          </Badge>
        </Inject>
        <Inject
          anchor={() => document.querySelector('[data-chat-composer-form="true"]')}
          place="replace"
        >
          <OldCopyNotice machine="Laptop" onHide={noop} onOpen={noop} />
        </Inject>
      </>
    );
  return (
    <Inject anchor={quietLine} place="replace">
      {state === "needsEmpty" ? (
        <QuietLine fact="Things waiting on you show up here." />
      ) : (
        <PausedAfterMove
          thread="My orchestrator"
          machine="Laptop"
          tasks={TASKS.map((task) => ({
            ...task,
            failed: state === "recreateFailed" && task.id === "morning",
          }))}
          onRecreate={noop}
          onDelete={noop}
        />
      )}
    </Inject>
  );
}

const scene: Scene = {
  path: (state) =>
    state === "moved"
      ? threadPath(THREADS.notes)
      : GONE.includes(state)
        ? "/needs"
        : threadPath(THREADS.orchestrator),
  setup: (state) => {
    installWorld({
      capabilities: { peerLinks: true },
      settings: { linkedEnvironmentsEnabled: true },
      without: GONE.includes(state) ? [THREADS.orchestrator] : [],
    });
    const option = (id: string, label: string, reason: string | null) => ({
      environmentId: id,
      label,
      projectId: "project-render",
      reason,
    });
    answerRpc(WS_METHODS.threadHandoffOptions, () =>
      Effect.succeed({
        options: [
          option("environment-laptop", "Laptop", null),
          option("environment-studio", "Studio PC", STUDIO_REASON[state] ?? null),
        ],
      }),
    );
  },
  Layer,
};
export default scene;
