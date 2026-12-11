// Banneret Hub: under a sleeping machine in "Continue on another machine", the button that runs its
// wake command. Nothing shows for a machine without one.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { toastManager } from "../components/ui/toast";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { askMachineWake, wakeableAtom } from "./machineWake";
import { WakeMachine } from "./MoveFollowUps";

export function HandoffWake({
  from,
  machine,
  onAwake,
}: {
  /** The machine the thread is on: it holds the link and runs the command. */
  readonly from: EnvironmentId;
  readonly machine: EnvironmentId;
  readonly onAwake: () => void;
}) {
  const listed = useAtomValue(wakeableAtom(from));
  const [attempt, setAttempt] = useState<"waking" | "failed" | "woken" | null>(null);
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: "Copied the wake command" }),
  });
  const found = AsyncResult.isSuccess(listed)
    ? listed.value.find((candidate) => candidate.environmentId === machine)
    : undefined;
  if (!found || found.answers || attempt === "woken") return null;

  const wake = async () => {
    setAttempt("waking");
    const after = await askMachineWake(from, { kind: "wake", environmentId: machine });
    const answered = after.some((one) => one.environmentId === machine && one.answers);
    setAttempt(answered ? "woken" : "failed");
    if (answered) onAwake();
  };

  return (
    <WakeMachine
      state={attempt === null ? "asleep" : attempt}
      command={found.command}
      onWake={() => void wake()}
      onCopy={() => copyToClipboard(found.command, undefined)}
    />
  );
}
