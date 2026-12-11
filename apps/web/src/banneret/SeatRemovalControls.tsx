// Banneret Hub: the seats on Offer a machine, and removing one. The app previews the removal, hands
// the admin the command and watches the machine's reports; it runs nothing there.
import type { PoolSeat } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState } from "react";

import { toastManager } from "../components/ui/toast";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { relayKey, type RelayTarget } from "./enrolmentStore";
import {
  RemoveSeatCommandDialog,
  RemoveSeatPreviewDialog,
  SeatList,
  SeatRemovalProblemDialog,
  SeatRemovedAlert,
} from "./SeatRemoval";
import { hostSeats } from "./seatRemoval.logic";
import {
  forgetRemovedSeats,
  noRemovals,
  startSeatRemoval,
  useSeatRemovals,
} from "./seatRemovalStore";
import { openWorkspaceDialog } from "./workspacesStore";

type Open = {
  readonly step: "preview" | "command" | "stopped" | "stillInCompany";
  readonly seat: Omit<PoolSeat, "removing">;
  readonly deleteFiles: boolean;
};

async function copy(command: string) {
  try {
    await writeTextToClipboard(command);
    toastManager.add({ type: "success", title: "Command copied" });
  } catch {
    toastManager.add({ type: "error", title: "Couldn’t copy the command" });
  }
}

export function SeatRemovalSection({
  target,
  company,
  hosts,
  seats,
  reread,
}: {
  readonly target: RelayTarget;
  readonly company: string;
  readonly hosts: ReadonlyArray<string>;
  readonly seats: ReadonlyArray<PoolSeat>;
  readonly reread: () => Promise<void>;
}) {
  const relay = relayKey(target);
  const { waiting, removed } = useSeatRemovals((state) => state[relay]) ?? noRemovals;
  const [open, setOpen] = useState<Open | null>(null);
  const pending = Object.keys(waiting).length > 0 || seats.some((seat) => seat.removing);
  const poll = useEffectEvent(() => void reread());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches for the machine's next report while a removal waits on it
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => poll(), 15_000);
    return () => clearInterval(timer);
  }, [pending]);
  // A removal stays announced until the admin leaves the page.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the announcements on leaving
  useEffect(() => () => forgetRemovedSeats(relay), [relay]);
  const close = () => setOpen(null);
  return (
    <>
      {removed.map((removal) => (
        <SeatRemovedAlert
          key={`${removal.hostId} ${removal.number}`}
          seat={removal.number}
          deletedFiles={removal.deleteFiles}
          onProblem={() =>
            setOpen({
              step: "stillInCompany",
              seat: { ...removal, sandboxes: 0 },
              deleteFiles: removal.deleteFiles,
            })
          }
        />
      ))}
      {hosts.map((host) => {
        const rows = hostSeats(seats, host, waiting);
        const find = (number: number) => rows.find((row) => row.number === number);
        return (
          <SeatList
            key={host}
            host={host}
            seats={rows}
            onRemove={(number) => {
              const row = find(number);
              if (row) setOpen({ step: "preview", seat: row.seat, deleteFiles: false });
            }}
            onShowCommand={(number) => {
              const row = find(number);
              if (!row?.removing) return;
              setOpen({
                step: row.stopped ? "stopped" : "command",
                seat: row.seat,
                deleteFiles: row.deleteFiles,
              });
            }}
          />
        );
      })}
      {open?.step === "preview" && (
        <RemoveSeatPreviewDialog
          open
          seat={open.seat.number}
          host={open.seat.hostId}
          company={company}
          sandboxes={open.seat.sandboxes}
          deleteFiles={open.deleteFiles}
          onDeleteFilesChange={(deleteFiles) => setOpen({ ...open, deleteFiles })}
          onCancel={close}
          onContinue={() => setOpen({ ...open, step: "command" })}
        />
      )}
      {open?.step === "command" && (
        <RemoveSeatCommandDialog
          open
          host={open.seat.hostId}
          personId={open.seat.personId}
          deleteFiles={open.deleteFiles}
          onCopy={(command) => void copy(command)}
          onClose={close}
          onRan={() => {
            const { hostId, personId, number, reportedAt } = open.seat;
            startSeatRemoval(relay, {
              hostId,
              personId,
              number,
              reportedAt,
              deleteFiles: open.deleteFiles,
            });
            close();
          }}
        />
      )}
      {(open?.step === "stopped" || open?.step === "stillInCompany") && (
        <SeatRemovalProblemDialog
          open
          seat={open.seat.number}
          problem={open.step}
          company={company}
          personId={open.seat.personId}
          deleteFiles={open.deleteFiles}
          onCopy={(command) => void copy(command)}
          onOpenMachines={() => {
            close();
            openWorkspaceDialog({ kind: "machines", origin: target.relayOrigin });
          }}
          onClose={close}
        />
      )}
    </>
  );
}
