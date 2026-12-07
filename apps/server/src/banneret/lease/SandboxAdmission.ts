import { outsideChatProof, outsideCheckOperation } from "../sandbox/OutsideProof.ts";
import { PoolResources, TaskLeaseError, type TaskLeaseRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { relayHash, type RelayEnrolment } from "../relay/Enrolment.ts";
import { reshapeTask } from "../relay/Snapshot.ts";
import { readWorkflow, SANDBOX_CLAIM_REQUIRED } from "../relay/WorkflowDocument.ts";

type PolicyRelay = Pick<
  RelayEnrolment,
  "capabilitiesVersion" | "confirmCapabilitiesVersion" | "signedGet"
>;
type ClaimRelay = PolicyRelay & Pick<RelayEnrolment, "sandbox" | "status" | "connectSandbox">;
type Proof = { readonly bookingId?: string | undefined; readonly claimAgent?: string | undefined };

export class OutsideClaimAuthority extends Context.Reference<
  | {
      readonly relayOrigin: string;
      readonly bookingId: string;
      readonly sandboxMachineId?: string;
      readonly host?: string;
    }
  | undefined
>("t3/banneret/OutsideClaimAuthority", { defaultValue: () => undefined }) {}

const unknownPolicy = () =>
  new TaskLeaseError({
    reason: "unavailable",
    detail: "Couldn't confirm the company's sandbox rule; try again.",
  });

const missingBooking = () =>
  new TaskLeaseError({ reason: "refused", detail: SANDBOX_CLAIM_REQUIRED });

const decodePoolResources = Schema.decodeUnknownEffect(PoolResources);
const bookingAgent = (id: string) => "sandbox-" + relayHash(id);

export const readSandboxPolicy = Effect.fn("SandboxAdmission.policy")(function* (
  relay: PolicyRelay | undefined,
) {
  if (!relay) return yield* unknownPolicy();
  const read = relay.signedGet("/relay/v1/capabilities").pipe(Effect.mapError(unknownPolicy));
  let reply = yield* read;
  let current = yield* relay.capabilitiesVersion;
  // A relay-side change shows here before the next heartbeat reports it: confirm it now, once.
  if (current !== undefined && reply.etag !== `"${current}"`) {
    if (!relay.confirmCapabilitiesVersion) return yield* unknownPolicy();
    yield* relay.confirmCapabilitiesVersion;
    reply = yield* read;
    // The live version after this read, not the one confirmed before it.
    current = yield* relay.capabilitiesVersion;
    if (current === undefined || reply.etag !== `"${current}"`) return yield* unknownPolicy();
  }
  const body = reply.body as { sections?: unknown; pool?: { sandboxes?: { required?: unknown } } };
  const required = body?.pool?.sandboxes?.required;
  if (
    !Array.isArray(body?.sections) ||
    (body.pool !== undefined &&
      (!body.pool?.sandboxes ||
        typeof body.pool.sandboxes !== "object" ||
        Array.isArray(body.pool.sandboxes))) ||
    (required !== undefined && required !== "off" && required !== "on")
  )
    return yield* unknownPolicy();
  return { workflow: readWorkflow(body), version: current, etag: reply.etag };
});

type AdmissionTask = Pick<TaskLeaseRef, "taskId" | "tracker" | "host" | "scope" | "key">;

// Identity-checked so only a rule change during admission retries; every other refusal stands.
const changedDuringAdmission = unknownPolicy();

const admitOnce = Effect.fn("SandboxAdmission.require")(function* (
  task: AdmissionTask | undefined,
  relay: ClaimRelay | undefined,
  proof: Proof,
) {
  const { workflow, version, etag } = yield* readSandboxPolicy(relay);
  if (!workflow.pool && proof.bookingId === undefined) return { workflow, agent: undefined };
  if (!relay || !task?.taskId) return yield* missingBooking();

  let id = proof.bookingId;
  if (id === undefined && proof.claimAgent?.startsWith("sandbox-")) {
    // Finish has a stored claim marker, while the signed pool view supplies actual booking IDs.
    const pool = yield* relay.signedGet("/relay/v1/pool").pipe(
      Effect.flatMap((reply) => decodePoolResources(reply.body)),
      Effect.mapError(missingBooking),
    );
    id = pool.bookings.find((booking) => bookingAgent(booking.id) === proof.claimAgent)?.id;
  }
  if (id === undefined) return yield* missingBooking();
  const before = yield* relay.status;
  const booking = yield* relay.sandbox({ kind: "read", id }).pipe(Effect.mapError(missingBooking));
  const signedTask = yield* relay
    .signedGet(`/relay/v1/tasks/${encodeURIComponent(task.taskId)}`)
    .pipe(
      Effect.map((reply) => reshapeTask(reply.body)?.task),
      Effect.mapError(missingBooking),
    );
  const now = yield* relay.status;
  if (
    !before.me ||
    !now.me ||
    before.me.id !== now.me.id ||
    before.state !== "configured" ||
    now.state !== "configured" ||
    signedTask?.id !== task.taskId ||
    signedTask.ref.tracker !== task.tracker ||
    signedTask.ref.host !== task.host ||
    signedTask.ref.scope !== task.scope ||
    signedTask.ref.key !== task.key ||
    booking.id !== id ||
    booking.taskId !== task.taskId ||
    booking.state !== "running" ||
    !booking.machineId ||
    before.machineId !== now.machineId ||
    (proof.claimAgent !== undefined && proof.claimAgent !== bookingAgent(id))
  )
    return yield* missingBooking();
  if (booking.control === "outside") {
    const authority = yield* OutsideClaimAuthority;
    if (
      authority?.bookingId !== id ||
      (authority.sandboxMachineId !== undefined &&
        authority.sandboxMachineId !== booking.machineId) ||
      authority.relayOrigin !== before.relayOrigin
    )
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "Take this outside booking from its bound chat or a confirmed device.",
      });
    const attended = yield* outsideChatProof();
    if (
      !attended ||
      attended.relayOrigin !== authority.relayOrigin ||
      (authority.host !== undefined && authority.host !== attended.host) ||
      !relay.connectSandbox
    )
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "The outside sandbox tool connection is unavailable.",
      });
    const connected = yield* relay
      .connectSandbox(id, outsideCheckOperation, booking.machineId, attended.host)
      .pipe(Effect.mapError(missingBooking));
    if (connected.sandboxMachineId !== booking.machineId || connected.tool?.ok !== true)
      return yield* missingBooking();
  } else if (booking.machineId !== now.machineId) {
    return yield* missingBooking();
  }
  // A first heartbeat during admission may name the rule read; any other version change refuses.
  const latest = yield* relay.capabilitiesVersion;
  if (latest === undefined ? version !== undefined : `"${latest}"` !== etag)
    return yield* changedDuringAdmission;
  return { workflow, agent: bookingAgent(id) };
});

export const requireSandboxAdmission = (
  task: AdmissionTask | undefined,
  relay: ClaimRelay | undefined,
  proof: Proof = {},
) =>
  admitOnce(task, relay, proof).pipe(
    Effect.catchIf(
      (error) => error === changedDuringAdmission,
      () => admitOnce(task, relay, proof),
    ),
  );
