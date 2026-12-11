// Banneret Hub: reinstalling the desktop app restarts every server it hosts. When that would stop
// work, the plain "Install update?" question becomes the dialog that says what
// (PRD-MACH-restart-keeps-background-jobs R6). Otherwise the question is asked as before.
import { useState } from "react";

import { UpdateEverythingDialog } from "../components/sidebar/UpdateEverythingDialog";
import type { UpdateEverythingRow } from "../components/sidebar/updateEverything.logic";
import { isHostedByThisApp } from "../components/sidebar/useUpdateEverything";
import { useEnvironments } from "../state/environments";
import { mayStopWork, type RestartReadings } from "./restartImpact.logic";
import { readRestartImpact } from "./restartImpactRead";

interface Question {
  readonly rows: ReadonlyArray<UpdateEverythingRow>;
  readonly readings: RestartReadings;
  readonly answer: (confirmed: boolean) => void;
}

export function useReinstallConfirm() {
  const { environments } = useEnvironments();
  const [question, setQuestion] = useState<Question | null>(null);

  const confirm = async (askAsBefore: () => Promise<boolean>): Promise<boolean> => {
    const hosted = environments.filter(isHostedByThisApp);
    const readings: RestartReadings = new Map(
      await Promise.all(
        hosted.map(
          async (environment) =>
            [
              environment.environmentId,
              await readRestartImpact({
                environmentId: environment.environmentId,
                restart: "restart",
                connected: environment.connection.phase === "connected",
              }),
            ] as const,
        ),
      ),
    );
    if (!mayStopWork(readings)) return askAsBefore();
    return new Promise((resolve) =>
      setQuestion({
        rows: hosted.map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.label,
          app: environment.entry.target._tag === "PrimaryConnectionTarget" ? "this-app" : "server",
          providers: [],
          skipped: null,
        })),
        readings,
        answer: (confirmed) => {
          setQuestion(null);
          resolve(confirmed);
        },
      }),
    );
  };

  const dialog =
    question === null ? null : (
      <UpdateEverythingDialog
        open
        onOpenChange={(open) => !open && question.answer(false)}
        title="Reinstall Banneret Hub?"
        confirmLabel="Reinstall"
        stopLabel="Stop work and reinstall"
        notes={["This restarts every server this app runs."]}
        version={null}
        providerCount={0}
        rows={question.rows}
        restarts={[]}
        restartImpact={question.readings}
        onConfirm={() => question.answer(true)}
      />
    );

  return { confirm, dialog };
}
