import { EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { UpdateEverythingDialog } from "~/components/sidebar/UpdateEverythingDialog";
import type { UpdateEverythingRow } from "~/components/sidebar/updateEverything.logic";
import {
  type RestartReading,
  RestartImpactLine,
  RestartImpactSummary,
  RestartKeptJobs,
} from "~/banneret/RestartImpact";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { byText, Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { MACHINE, THREADS, threadPath } from "../world";

const row = (
  id: string,
  label: string,
  app: UpdateEverythingRow["app"],
  providers: ReadonlyArray<string>,
): UpdateEverythingRow => ({
  environmentId: EnvironmentId.make(id),
  label,
  app,
  providers,
  skipped: null,
});

const UPDATE_ROWS = [
  row(MACHINE, "This computer", "this-app", ["Claude"]),
  row("environment-build", "Build server", "server", ["Claude", "Codex"]),
  row("environment-studio", "Studio PC", "server", ["Codex"]),
];
const REINSTALL_ROWS = [
  row(MACHINE, "This computer", "this-app", []),
  row("environment-linux", "Linux in this computer", "server", []),
];

const work = (
  replies: number,
  terminalCommands: number,
  otherProcesses: number,
  threads: number,
  keptJobs = 0,
) => ({ replies, terminalCommands, otherProcesses, threads, keptJobs });
const idle = work(0, 0, 0, 0);

function readings(state: string): ReadonlyArray<RestartReading> {
  if (state === "reinstall") return [work(1, 0, 2, 2, 1), work(0, 1, 0, 1)];
  if (state === "checking") return ["checking", "checking", "checking"];
  if (state === "idle") return [idle, idle, idle];
  return [work(2, 1, 3, 3, 2), work(1, 0, 0, 1), state === "unreachable" ? null : idle];
}

const rowElement = (label: string) =>
  [...document.querySelectorAll('[role="row"]')].find(
    (element) => element.querySelector(".sr-only")?.textContent === label,
  );
const footer = () => document.querySelector('[data-slot="alert-dialog-footer"]');

function CancelledToast() {
  useEffect(() => {
    const id = toastManager.add({
      type: "info",
      title: "Nothing changed",
      description: "No machine was updated or restarted.",
      timeout: 0,
    });
    return () => toastManager.close(id);
  }, []);
  return null;
}

function Layer({ state }: { readonly state: string }) {
  if (state === "cancelled") return <CancelledToast />;
  const reinstall = state === "reinstall";
  const rows = reinstall ? REINSTALL_ROWS : UPDATE_ROWS;
  const machines = readings(state).map((reading, index) => ({
    label: rows[index]!.label,
    reading,
  }));
  const stops = state === "running" || state === "unreachable" || reinstall;
  const counted = machines.flatMap(({ label, reading }) =>
    reading === "checking" ? [] : [{ label, impact: reading }],
  );
  const keptJobs = counted.reduce((sum, machine) => sum + (machine.impact?.keptJobs ?? 0), 0);
  return (
    <>
      <UpdateEverythingDialog
        open
        onOpenChange={noop}
        version={reinstall ? null : "0.1.1500"}
        providerCount={reinstall ? 0 : 2}
        rows={rows}
        restarts={[]}
        selectable={!reinstall}
        {...(reinstall
          ? {
              title: "Reinstall Banneret Hub?",
              confirmLabel: "Stop work and reinstall",
              notes: ["This restarts every server this app runs."],
            }
          : {})}
        {...(state === "checking" ? { disabledReason: "Counting running work…" } : {})}
        onConfirm={noop}
      />
      {machines.map((machine) => (
        <Inject key={machine.label} anchor={() => rowElement(machine.label)} place="last">
          <RestartImpactLine reading={machine.reading} />
        </Inject>
      ))}
      {keptJobs > 0 ? (
        <Inject anchor={() => document.querySelector('[role="table"]')} place="after">
          <RestartKeptJobs jobs={keptJobs} />
        </Inject>
      ) : null}
      {stops ? (
        <Inject anchor={footer} place="first">
          <RestartImpactSummary machines={counted} />
        </Inject>
      ) : null}
      {stops && !reinstall ? (
        <Inject
          anchor={() => {
            const root = footer();
            return root && byText("button", "Update 3 machines", root);
          }}
          place="replace"
        >
          <Button>Stop work and update</Button>
        </Inject>
      ) : null}
    </>
  );
}

const scene: Scene = { path: () => threadPath(THREADS.header), Layer };
export default scene;
