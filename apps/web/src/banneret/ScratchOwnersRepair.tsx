// Banneret Hub: repairs an unreadable No project ownership file, and gives threads that lost their
// owner one, only when a person asks and confirms. The server backs the file up first. A thread left
// without a choice stays unassigned: hidden from agents and peers, listed here.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  describeScratchOwnersRepair,
  type EnvironmentId,
  type ScratchOwnersRepairResult,
  UNASSIGNED_SCRATCH_OWNER,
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { HeldMessageCard } from "./HeldContinue";
import { useScratchOwners } from "./scratchOwnership";

export const repairCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:scratch-owners:repair",
  tag: BANNERET_WORKSPACES_WS_METHODS.scratchOwnersRepair,
});

const LEAVE = "leave";
type Row = {
  readonly environmentId: EnvironmentId;
  readonly result?: ScratchOwnersRepairResult;
  readonly message?: string;
  /** Thread id to the chosen owner; a thread without one stays unassigned. */
  readonly choices: Readonly<Record<string, string>>;
};
export const useScratchOwnersRepair = create<{
  open: boolean;
  busy: boolean;
  rows: ReadonlyArray<Row>;
}>(() => ({ open: false, busy: false, rows: [] }));

export const scratchOwnersRepairRpc = { call };

async function call(
  environmentId: EnvironmentId,
  input: { confirm?: string; assign?: Record<string, string> },
): Promise<Pick<Row, "result" | "message">> {
  try {
    const outcome = await runAtomCommand(appAtomRegistry, repairCommand, {
      environmentId,
      input: input as never,
    });
    if (outcome._tag === "Success") return { result: outcome.value };
    const error = Cause.squash(outcome.cause);
    return {
      message:
        typeof error === "object" && error !== null && "message" in error
          ? String(error.message)
          : "This machine could not repair the file.",
    };
  } catch {
    return { message: "This machine could not be reached." };
  }
}

async function run(rows: ReadonlyArray<Row>, apply: boolean) {
  useScratchOwnersRepair.setState({ open: true, busy: true, rows });
  const next = await Promise.all(
    rows.map(async (row): Promise<Row> => {
      if (apply && row.result?.state !== "preview") return row;
      const answer = await scratchOwnersRepairRpc.call(
        row.environmentId,
        apply ? { confirm: row.result?.fingerprint ?? "", assign: { ...row.choices } } : {},
      );
      return { environmentId: row.environmentId, choices: {}, ...answer };
    }),
  );
  useScratchOwnersRepair.setState({ busy: false, rows: next });
}

const choose = (environmentId: EnvironmentId, threadId: string, owner: string) =>
  useScratchOwnersRepair.setState((state) => ({
    rows: state.rows.map((row) => {
      if (row.environmentId !== environmentId) return row;
      const { [threadId]: _, ...rest } = row.choices;
      return { ...row, choices: owner === LEAVE ? rest : { ...rest, [threadId]: owner } };
    }),
  }));

/** The machines whose ownership needs a person: unreadable, or holding unassigned threads. */
function useNeedy() {
  const unreadable = useScratchOwners((state) => state.unreadable);
  const byEnvironment = useScratchOwners((state) => state.byEnvironment);
  const unassigned = Object.entries(byEnvironment).flatMap(([environmentId, owners]) => {
    const count = Object.values(owners).filter(
      (owner) => owner === UNASSIGNED_SCRATCH_OWNER,
    ).length;
    return count > 0 ? [{ environmentId: environmentId as EnvironmentId, count }] : [];
  });
  return { unreadable: Object.keys(unreadable) as EnvironmentId[], unassigned };
}

/** The switcher's lines: the unreadable warning, and the threads waiting for an owner. */
export function ScratchOwnersRepairItems() {
  const { unreadable, unassigned } = useNeedy();
  const first = unreadable[0] ?? unassigned[0]?.environmentId;
  const allowed = useAtomValue(repairCommand.permissionAtom(first ?? ("" as EnvironmentId)));
  if (first === undefined) return null;
  const everyone = [...new Set([...unreadable, ...unassigned.map((entry) => entry.environmentId)])];
  const open = () =>
    void run(
      everyone.map((environmentId) => ({ environmentId, choices: {} })),
      false,
    );
  const waiting = unassigned.reduce((sum, entry) => sum + entry.count, 0);
  return (
    <>
      {unreadable.length > 0 && (
        <MenuItem disabled={!allowed} onClick={open}>
          No project ownership (banneret/scratch-owners.json) could not be read · Its threads show
          in the Default workspace and cannot move until it is repaired{allowed ? " · Repair…" : ""}
        </MenuItem>
      )}
      {waiting > 0 && (
        <MenuItem disabled={!allowed} onClick={open}>
          {waiting} No project {waiting === 1 ? "thread is" : "threads are"} unassigned · Moved here
          or lost {waiting === 1 ? "its" : "their"} workspace: choose{" "}
          {waiting === 1 ? "its" : "their"} workspace, hidden from agents until then
          {allowed ? " · Assign…" : ""}
        </MenuItem>
      )}
    </>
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
          <AlertDialogTitle>No project ownership</AlertDialogTitle>
          {rows.map((row) => (
            <div key={row.environmentId} className="grid gap-2">
              <AlertDialogDescription>
                {row.result
                  ? describeScratchOwnersRepair(row.result)
                  : (row.message ?? "Reading what can be recovered…")}
              </AlertDialogDescription>
              {row.result?.state === "repaired" && row.result.continuable.length > 0 && (
                <section aria-label="Continue" className="grid gap-1">
                  <p className="text-sm">
                    These hand-offs waited for you. Read the message each one holds, then continue
                    it. The thread keeps offering it until it is sent.
                  </p>
                  {row.result.continuable.map((thread) => (
                    <HeldMessageCard
                      key={thread.threadId}
                      environmentId={row.environmentId}
                      held={thread}
                    />
                  ))}
                </section>
              )}
              {row.result?.state === "preview" && row.result.unassigned.length > 0 && (
                <ul aria-label="Unassigned" className="grid max-h-64 gap-1.5 overflow-y-auto">
                  {row.result.unassigned.map((thread) => (
                    <li key={thread.threadId} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-sm">
                        {thread.title || thread.threadId}
                      </span>
                      <Select
                        value={row.choices[thread.threadId] ?? LEAVE}
                        onValueChange={(value) =>
                          choose(row.environmentId, thread.threadId, String(value))
                        }
                        items={[
                          { value: LEAVE, label: "Leave unassigned" },
                          ...(row.result?.targets ?? []).map((target) => ({
                            value: target.id,
                            label: target.name,
                          })),
                        ]}
                      >
                        <SelectTrigger
                          aria-label={`Owner of ${thread.title || thread.threadId}`}
                          className="w-48 shrink-0"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={LEAVE}>Leave unassigned</SelectItem>
                          {(row.result?.targets ?? []).map((target) => (
                            <SelectItem key={target.id} value={target.id}>
                              {target.name}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            {pending ? "Cancel" : "Close"}
          </AlertDialogClose>
          {pending && (
            <Button disabled={busy} onClick={() => void run(rows, true)}>
              Apply
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
