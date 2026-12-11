import { EnvironmentId } from "@t3tools/contracts";

import { UpdateEverythingDialog } from "~/components/sidebar/UpdateEverythingDialog";
import type { UpdateEverythingRow } from "~/components/sidebar/updateEverything.logic";
import type { RestartReading } from "~/banneret/restartImpact.logic";
import { ShowToast } from "../ShowToast";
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

const CANCELLED = {
  type: "info",
  title: "Nothing changed",
  description: "No machine was updated or restarted.",
  timeout: 0,
};

function Layer({ state }: { readonly state: string }) {
  if (state === "cancelled") return <ShowToast toast={CANCELLED} />;
  const reinstall = state === "reinstall";
  const rows = reinstall ? REINSTALL_ROWS : UPDATE_ROWS;
  const restartImpact = new Map(
    readings(state).map((reading, index) => [rows[index]!.environmentId!, reading]),
  );
  return (
    <UpdateEverythingDialog
      open
      onOpenChange={noop}
      version={reinstall ? null : "0.1.1500"}
      providerCount={reinstall ? 0 : 2}
      rows={rows}
      restarts={[]}
      restartImpact={restartImpact}
      selectable={!reinstall}
      {...(reinstall
        ? {
            title: "Reinstall Banneret Hub?",
            confirmLabel: "Reinstall",
            stopLabel: "Stop work and reinstall",
            notes: ["This restarts every server this app runs."],
          }
        : {})}
      onConfirm={noop}
    />
  );
}

const scene: Scene = { path: () => threadPath(THREADS.header), Layer };
export default scene;
