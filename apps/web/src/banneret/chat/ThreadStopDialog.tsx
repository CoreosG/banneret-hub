import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import { useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import { changePause, pauseKey, usePause } from "../Pause";
import { useEnrolmentViews } from "../enrolmentStore";
import { StopMachineDialog } from "./StopMachineDialog";

export function ThreadStopDialog({
  id,
  origin,
  open,
  onClose,
  disabled,
  finalFocus,
}: {
  id: EnvironmentId;
  origin: string | undefined;
  open: boolean;
  onClose: () => void;
  disabled: boolean;
  finalFocus: () => HTMLElement | null;
}) {
  const [choice, setChoice] = useState<string | null>(null);
  const enrolments = useEnrolmentViews(id);
  const joined = enrolments.filter((view) => view.state === "configured");
  const needsChoice = origin === undefined && joined.length > 0;
  const selected = needsChoice ? choice || undefined : origin;
  const valid = !needsChoice || choice === "" || joined.some((view) => view.relayOrigin === choice);
  const busy = usePause((state) => state[pauseKey(id, selected)]?.busy);
  return (
    <StopMachineDialog
      company={selected !== undefined}
      open={open}
      onClose={() => {
        setChoice(null);
        onClose();
      }}
      finalFocus={finalFocus}
      stop={
        disabled || busy || !valid
          ? undefined
          : () =>
              void changePause(
                id,
                { kind: "stopAll", ...(selected !== undefined && { relayOrigin: selected }) },
                { noticeKey: pauseKey(id, origin), ...(finalFocus && { opener: finalFocus }) },
              )
      }
    >
      {needsChoice && (
        <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
          Workspace
          <select
            value={choice ?? "choose"}
            onChange={(event) => setChoice(event.currentTarget.value)}
          >
            <option value="choose" disabled>
              Choose a workspace
            </option>
            <option value="">{DEFAULT_WORKSPACE_LABEL}</option>
            {joined.map(({ relayOrigin, displayName }) => (
              <option key={relayOrigin} value={relayOrigin}>
                {displayName ?? relayOrigin}
              </option>
            ))}
          </select>
        </label>
      )}
    </StopMachineDialog>
  );
}
