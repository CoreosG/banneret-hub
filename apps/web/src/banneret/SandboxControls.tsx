import { useEffect, useId, useState } from "react";
import type {
  PoolControlMode,
  PoolResources,
  SandboxReceipt,
  SandboxAction,
} from "@t3tools/contracts";
import { Select, SelectTrigger, SelectItem, SelectPopup } from "../components/ui/select";
import { Button } from "../components/ui/button";
import {
  SandboxControlSelect,
  sandboxControlLabel,
  useSandboxControlDefault,
} from "./SandboxControlSettings";
import { enrolmentRpc, type RelayTarget } from "./enrolmentStore";

const providerNames = { claudeAgent: "Claude", codex: "Codex", cursor: "Cursor" };

function Booking({
  id,
  target,
  enabled,
  canExtend,
}: {
  id: string;
  target: RelayTarget;
  enabled: boolean;
  canExtend: boolean;
}) {
  const [data, setData] = useState<typeof SandboxReceipt.Type | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { environmentId, relayOrigin } = target;
  const ended = data?.state === "ended";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the owner's relay booking while this card is visible
  useEffect(() => {
    if (ended || pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await enrolmentRpc.sandbox(
        { environmentId, relayOrigin },
        { kind: "read", id },
      );
      if (!live) return;
      if (result.ok) {
        setData(result.value);
        setError("");
      } else setError(result.message);
      timer = setTimeout(() => void refresh(), 5000);
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ended, pending, environmentId, relayOrigin, id]);
  const change = async (kind: "extend" | "cancel") => {
    setPending(true);
    const r = await enrolmentRpc.sandbox(target, { kind, id });
    if (r.ok) {
      setData(r.value);
      setError("");
    } else setError(r.message);
    setPending(false);
  };
  return (
    <div className="space-y-2 border-t pt-3">
      <p role="status">
        Sandbox {id}: {data?.state.replace("_", " ") ?? "Loading"}
      </p>
      {data?.place != null && (
        <p>
          Place in line: {data.place}
          {data.waitSeconds != null && ` · Estimated wait: ${Math.ceil(data.waitSeconds / 60)} min`}
        </p>
      )}
      {data?.endsAt && <p>End time: {new Date(data.endsAt).toLocaleString()}</p>}
      {data?.proposedEndsAt && (
        <p>Pending extension: {new Date(data.proposedEndsAt).toLocaleString()}</p>
      )}
      {data?.control === "outside" && (
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>No sign-ins in this sandbox</p>
          {data.temporaryAccount && (
            <p>Runs under a temporary account, removed when the booking ends</p>
          )}
          {data.state === "running" && <p>Your machine runs the agent. Keep it connected.</p>}
        </div>
      )}
      {!!data?.missingSignIns?.length && (
        <p>
          Missing sign-ins:{" "}
          {data.missingSignIns.map((provider) => providerNames[provider]).join(", ")}.
        </p>
      )}
      {data?.reason && <p>{data.reason.replaceAll("_", " ")}</p>}
      {data?.state === "starting" && data.control !== "outside" && (
        <p>
          In your SSH login, find your container with{" "}
          <code>podman ps --filter label=banneret.sandbox={id}</code>. Forward desktop port 3793 to
          the loopback port listed for that container. Run{" "}
          <code>podman exec CONTAINER banneret pair</code>, open its link on your desktop and join
          that environment in your company's Machines dialog.
        </p>
      )}
      {data?.state === "running" && data.control !== "outside" && (
        <p>
          Select the paired sandbox environment for machine {data.machineId}. Open a project there
          and start a thread. If the host shares your provider sign-ins, the sandbox uses them
          read-only. Sign in inside the sandbox if the host has not configured shared sign-ins.
        </p>
      )}
      {data && ["offered", "waiting", "starting", "running"].includes(data.state) && (
        <Button disabled={!enabled || pending} onClick={() => void change("cancel")}>
          Cancel sandbox
        </Button>
      )}
      {data?.state === "running" && canExtend && data.endsAt && (
        <Button
          disabled={!enabled || pending || !!data.proposedEndsAt}
          onClick={() => void change("extend")}
        >
          Extend sandbox
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function SandboxControls({
  pool,
  hostId,
  target,
  enabled,
  taskId,
  canChooseMode,
}: {
  pool: PoolResources;
  hostId: string;
  target: RelayTarget;
  enabled: boolean;
  taskId?: string | undefined;
  canChooseMode: boolean;
}) {
  const policy = pool.sandboxes;
  const [selectedSize, setSize] = useState("");
  const [image, setImage] = useState("");
  const [created, setCreated] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const host = pool.hosts.find((entry) => entry.hostId === hostId);
  const controlPolicy = host?.policy?.control;
  const needsTemporaryAccount = host?.needsTemporaryAccount === true;
  const seatReason = useId();
  const offered = controlPolicy?.filter((mode) => !needsTemporaryAccount || mode === "outside");
  const [pickedControl, setPickedControl] = useState<PoolControlMode>();
  const [defaultControl] = useSandboxControlDefault(
    target.environmentId,
    offered !== undefined && (!canChooseMode || offered.length > 1),
  );
  const selectedControl = pickedControl ?? defaultControl;
  const control =
    selectedControl && offered?.includes(selectedControl) ? selectedControl : offered?.[0];
  const slots = host?.policy?.limits.sandbox_slots;
  const sizes = Object.entries(slots ?? {})
    .filter(([, count]) => count > 0)
    .map(([name]) => name);
  const size = sizes.includes(selectedSize) ? selectedSize : sizes[0];
  const digest = image || policy?.images[0]?.digest;
  const ids = new Set([
    ...pool.bookings.filter((b) => b.hostId === hostId).map((b) => b.id),
    ...created,
  ]);
  async function launch() {
    if (!size || !digest) return;
    setPending(true);
    const action: typeof SandboxAction.Type = {
      kind: "launch",
      hostId,
      size,
      image: digest,
      ...(taskId && { taskId }),
      ...(canChooseMode && control && { control }),
    };
    const r = await enrolmentRpc.sandbox(target, action);
    if (r.ok) {
      setCreated((previous) => [...previous, r.value.id]);
      setError("");
    } else setError(r.message);
    setPending(false);
  }
  return (
    <div className="space-y-3">
      {policy && size && (
        <div className="space-y-2 border-t pt-3">
          <p>
            Time limit: {policy.time_limit ?? "none"} · Idle limit: {policy.idle_limit ?? "none"} ·
            Extension:{" "}
            {policy.extension === "always" || policy.extension === "when_line_empty"
              ? policy.extend
              : "off"}
          </p>
          <p>
            Unkept work is deleted at expiry. Push your commits or copy files out before it ends.
          </p>
          {taskId && <p>For task {taskId}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Select value={size} onValueChange={(v) => v && setSize(v)}>
              <SelectTrigger size="sm" className="w-auto max-w-full" aria-label="Sandbox size">
                Size: {size}
              </SelectTrigger>
              <SelectPopup>
                {sizes.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Select value={digest ?? null} onValueChange={(v) => v && setImage(v)}>
              <SelectTrigger size="sm" className="w-auto max-w-full" aria-label="Sandbox image">
                Image: {policy.images.find((i) => i.digest === digest)?.name ?? "Unavailable"}
              </SelectTrigger>
              <SelectPopup>
                {policy.images.map((i) => (
                  <SelectItem key={i.digest} value={i.digest}>
                    {i.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {offered &&
              (canChooseMode ? (
                <SandboxControlSelect
                  label="Control mode"
                  {...(needsTemporaryAccount && { describedBy: seatReason })}
                  mode={control}
                  offered={offered}
                  disabled={!offered.length || pending}
                  onChange={setPickedControl}
                />
              ) : (
                <span className="text-sm">
                  Control mode ·{" "}
                  {defaultControl ? sandboxControlLabel[defaultControl] : "Unavailable"}
                </span>
              ))}
            <Button
              disabled={!enabled || !digest || pending || (offered !== undefined && !control)}
              onClick={() => void launch()}
            >
              Book sandbox
            </Button>
          </div>
          {needsTemporaryAccount && (
            <p id={seatReason} className="text-sm text-muted-foreground">
              You have no seat on this machine, so the agent runs from your machine.
            </p>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {[...ids].map((id) => (
        <Booking
          key={id}
          {...{ id, target, enabled }}
          canExtend={policy?.extension === "always" || policy?.extension === "when_line_empty"}
        />
      ))}
    </div>
  );
}
