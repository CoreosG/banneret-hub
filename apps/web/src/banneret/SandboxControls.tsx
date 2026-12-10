import { OutsideChatBooking } from "./OutsideChat";
import { useEffect, useEffectEvent, useId, useState } from "react";
import type {
  EnvironmentId,
  PoolControlMode,
  PoolResources,
  SandboxReceipt,
  SandboxAction,
} from "@t3tools/contracts";
import { Select, SelectTrigger, SelectItem, SelectPopup } from "../components/ui/select";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Button } from "../components/ui/button";
import {
  SandboxControlSelect,
  sandboxControlLabel,
  useSandboxControlDefault,
} from "./SandboxControlSettings";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects } from "../state/entities";
import {
  enrolmentRpc,
  useEnrolmentStore,
  type RelayOutcome,
  type RelayTarget,
} from "./enrolmentStore";

type SandboxRequest = (
  action: typeof SandboxAction.Type,
) => Promise<RelayOutcome<typeof SandboxReceipt.Type>>;
const providerNames = { claudeAgent: "Claude", codex: "Codex", cursor: "Cursor" };

function Booking({
  id,
  target,
  enabled,
  canExtend,
  request,
  personalLabel,
}: {
  id: string;
  target: RelayTarget;
  enabled: boolean;
  canExtend: boolean;
  request?: SandboxRequest | undefined;
  personalLabel?: string | undefined;
}) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [data, setData] = useState<typeof SandboxReceipt.Type | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { environmentId, relayOrigin } = target;
  const ended = data?.state === "ended";
  const machine = useEnrolmentStore((state) =>
    personalLabel && !request && data?.machineId
      ? Object.entries(state.views).find(([, views]) =>
          views?.some(
            (view) => view.relayOrigin === relayOrigin && view.machineId === data.machineId,
          ),
        )?.[0]
      : request && data?.machineId
        ? data.machineId
        : undefined,
  );
  const project = useProjects().find((candidate) => candidate.environmentId === machine);
  const newThread = useNewThreadHandler();
  const fetchBooking = useEffectEvent(
    (environmentId: EnvironmentId, relayOrigin: string, id: string) =>
      request
        ? request({ kind: "read", id })
        : enrolmentRpc.sandbox({ environmentId, relayOrigin }, { kind: "read", id }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the owner's relay booking while this card is visible
  useEffect(() => {
    if (ended || pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await fetchBooking(environmentId, relayOrigin, id);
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
    const r = await (request ? request({ kind, id }) : enrolmentRpc.sandbox(target, { kind, id }));
    if (r.ok) {
      setData(r.value);
      setError("");
    } else setError(r.message);
    setPending(false);
    setConfirmCancel(false);
  };
  return (
    <div className="space-y-2 border-t pt-3">
      <p role="status">
        {personalLabel ? `Sandbox on ${personalLabel}` : `Sandbox ${id}`}:{" "}
        {data?.state.replace("_", " ") ?? "Loading"}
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
      {data?.state === "running" && data.control === "outside" && enabled && !request && (
        <OutsideChatBooking target={target} bookingId={id} />
      )}
      {data?.state === "starting" && personalLabel && <p>The host is starting your sandbox.</p>}
      {data?.state === "starting" && !personalLabel && data.control !== "outside" && (
        <p>
          In your SSH login, find your container with{" "}
          <code>podman ps --filter label=banneret.sandbox={id}</code>. Forward desktop port 3793 to
          the loopback port listed for that container. Run{" "}
          <code>podman exec CONTAINER banneret pair</code>, open its link on your desktop and join
          that environment in your company's Machines dialog.
        </p>
      )}
      {data?.state === "running" &&
        data.control !== "outside" &&
        personalLabel &&
        (project ? (
          <Button
            size="sm"
            onClick={() => void newThread(scopeProjectRef(project.environmentId, project.id))}
          >
            Open sandbox chat
          </Button>
        ) : (
          <p>Pair the sandbox environment and open a project there to start a chat.</p>
        ))}
      {data?.state === "running" && data.control !== "outside" && !personalLabel && (
        <p>
          Select the paired sandbox environment for machine {data.machineId}. Open a project there
          and start a thread. If the host shares your provider sign-ins, the sandbox uses them
          read-only. Sign in inside the sandbox if the host has not configured shared sign-ins.
        </p>
      )}
      {data && ["offered", "waiting", "starting", "running"].includes(data.state) && (
        <Button
          disabled={!enabled || pending}
          onClick={() => (personalLabel ? setConfirmCancel(true) : void change("cancel"))}
        >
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
      {personalLabel && (
        <Dialog open={confirmCancel} onOpenChange={setConfirmCancel}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Cancel this sandbox?</DialogTitle>
              <DialogDescription>
                Save your work outside the sandbox first. Files left inside are deleted.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmCancel(false)}>
                Keep sandbox
              </Button>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() => void change("cancel")}
              >
                Cancel sandbox
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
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
  request,
  personalLabel,
  signInsUnavailable = false,
  checkingSignIns = false,
  hideBookingForm = false,
}: {
  pool: PoolResources;
  hostId: string;
  target: RelayTarget;
  enabled: boolean;
  taskId?: string | undefined;
  canChooseMode: boolean;
  request?: SandboxRequest | undefined;
  personalLabel?: string | undefined;
  signInsUnavailable?: boolean;
  checkingSignIns?: boolean;
  hideBookingForm?: boolean;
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
  const offered = (controlPolicy ?? (personalLabel ? (["inside"] as const) : undefined))?.filter(
    (mode) =>
      mode === "outside" || (!needsTemporaryAccount && !signInsUnavailable && !checkingSignIns),
  );
  const [pickedControl, setPickedControl] = useState<PoolControlMode>();
  const [defaultControl] = useSandboxControlDefault(
    target.environmentId,
    offered !== undefined && (!canChooseMode || offered.length > 1),
    // A local Pool has no company default.
    request ? undefined : target.relayOrigin,
  );
  const selectedControl = pickedControl ?? defaultControl;
  const control =
    selectedControl && offered?.includes(selectedControl)
      ? selectedControl
      : offered?.length === 1 || selectedControl
        ? offered?.[0]
        : undefined;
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
    const r = await (request ? request(action) : enrolmentRpc.sandbox(target, action));
    if (r.ok) {
      setCreated((previous) => [...previous, r.value.id]);
      setError("");
    } else setError(r.message);
    setPending(false);
  }
  return (
    <div className="space-y-3">
      {policy && size && !hideBookingForm && (!personalLabel || host?.reporting) && (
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
          {checkingSignIns && (
            <p className="text-sm text-muted-foreground">
              Connect to this machine to check sign-in support.
            </p>
          )}
          {signInsUnavailable && (
            <p className="text-sm text-muted-foreground">
              This machine cannot safely mount sign-ins.{" "}
              {offered?.includes("outside")
                ? "Choose From this machine to use your sign-ins here."
                : "From this machine is unavailable on this host."}
            </p>
          )}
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
          {...{ id, target, enabled, request, personalLabel }}
          canExtend={policy?.extension === "always" || policy?.extension === "when_line_empty"}
        />
      ))}
    </div>
  );
}
