// Banneret Hub: repairs an unreadable No project ownership file, only when a person asks and
// confirms. The server backs the file up first; the ownership subscription clears the warning.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  describeScratchOwnersRepair,
  type EnvironmentId,
  type ScratchOwnersRepairResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { create } from "zustand";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { MenuItem } from "../components/ui/menu";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useScratchOwners } from "./scratchOwnership";

export const repairCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:scratch-owners:repair",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair,
});

type Row = {
  readonly environmentId: EnvironmentId;
  readonly result?: ScratchOwnersRepairResult;
  readonly message?: string;
};
export const useScratchOwnersRepair = create<{
  open: boolean;
  busy: boolean;
  rows: ReadonlyArray<Row>;
}>(() => ({
  open: false,
  busy: false,
  rows: [],
}));

export const scratchOwnersRepairRpc = { call };

async function call(environmentId: EnvironmentId, confirm?: string): Promise<Row> {
  try {
    const outcome = await runAtomCommand(appAtomRegistry, repairCommand, {
      environmentId,
      input: confirm === undefined ? {} : { confirm },
    });
    if (outcome._tag === "Success") return { environmentId, result: outcome.value };
    const error = Cause.squash(outcome.cause);
    const message =
      typeof error === "object" && error !== null && "message" in error
        ? String(error.message)
        : "This machine could not repair the file.";
    return { environmentId, message };
  } catch {
    return { environmentId, message: "This machine could not be reached." };
  }
}

async function run(rows: ReadonlyArray<Row>, apply: boolean) {
  useScratchOwnersRepair.setState({ open: true, busy: true, rows });
  const next = await Promise.all(
    rows.map((row) =>
      apply && row.result?.state !== "preview"
        ? row
        : scratchOwnersRepairRpc.call(
            row.environmentId,
            apply ? row.result?.fingerprint : undefined,
          ),
    ),
  );
  useScratchOwnersRepair.setState({ busy: false, rows: next });
}

/** The switcher's warning line, which opens the repair when this session may run it. */
export function ScratchOwnersRepairItem() {
  const unreadable = useScratchOwners((state) => state.unreadable);
  const environments = Object.keys(unreadable) as EnvironmentId[];
  const first = environments[0];
  const allowed = useAtomValue(repairCommand.permissionAtom(first ?? ("" as EnvironmentId)));
  if (first === undefined) return null;
  return (
    <MenuItem
      disabled={!allowed}
      onClick={() =>
        void run(
          environments.map((environmentId) => ({ environmentId })),
          false,
        )
      }
    >
      No project ownership (banneret/scratch-owners.json) could not be read · Its threads show in
      Personal and cannot move until it is repaired{allowed ? " · Repair…" : ""}
    </MenuItem>
  );
}

export function ScratchOwnersRepairDialog() {
  const { open, busy, rows } = useScratchOwnersRepair();
  const pending = rows.some((row) => row.result?.state === "preview");
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !next && useScratchOwnersRepair.setState({ open: false })}
    >
      <AlertDialogPopup bottomStickOnMobile={false}>
        <AlertDialogHeader>
          <AlertDialogTitle>Repair No project ownership?</AlertDialogTitle>
          {rows.map((row) => (
            <AlertDialogDescription key={row.environmentId}>
              {row.result
                ? describeScratchOwnersRepair(row.result)
                : (row.message ?? "Reading what can be recovered…")}
            </AlertDialogDescription>
          ))}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            {pending ? "Cancel" : "Close"}
          </AlertDialogClose>
          {pending && (
            <Button disabled={busy} onClick={() => void run(rows, true)}>
              Repair
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
