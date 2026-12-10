import {
  poolControlModes,
  poolSignInProviders,
  type Resources,
  type PoolWarnings,
} from "./banneretPool.ts";
import * as S from "effect/Schema";
import { HostPressure as MachinePressure } from "./resourceTelemetry.ts";
import { poolSizeName, poolSlots, poolSwitches } from "./banneretPoolFounder.ts";

export * from "./banneretWorktrees.ts";
export * from "./banneretCrossWorkspace.ts";

const nullableNumber = S.NullOr(S.Number);
const meter = S.Struct({ used: S.Number, limit: nullableNumber, warn: S.Boolean });
const avg = S.Struct({ avg10: S.Number, avg60: S.Number });
const psi = S.Struct({ some: avg, full: avg });
const pressure = S.Struct({ cpu: S.NullOr(psi), io: S.NullOr(psi), memory: S.NullOr(psi) });
const ownPsi = S.NullOr(S.Struct({ sample: psi, limit: S.Number, warn: S.Boolean }));
const reason = S.NullOr(S.Literals(["macos", "windows", "missing_files"]));
const HostPressure = S.Struct({
  pressure,
  busy: S.Boolean,
  memAvailableBytes: nullableNumber,
  poolMemoryUsedBytes: nullableNumber,
  poolMemoryLimitBytes: nullableNumber,
});
const OwnReading = S.Struct({
  measuredAt: S.String,
  notMeasured: reason,
  disk: S.NullOr(meter),
  inodes: S.NullOr(meter),
  memory: S.NullOr(S.Struct({ ...meter.fields, floor: S.Number, oomKills: S.Number })),
  cpu: S.NullOr(
    S.Struct({
      quotaUsec: nullableNumber,
      periodUsec: S.Number,
      throttledPercent: S.Number,
      warn: S.Boolean,
    }),
  ),
  pids: S.NullOr(meter),
  pressure: S.Struct({ cpu: ownPsi, memory: ownPsi, io: ownPsi }),
});
export const ResourceReport = S.Struct({
  /** Upstream's judgement of this machine, as the sidebar warning gets it. Older servers omit it. */
  machine: S.optionalKey(S.Struct({ pressure: MachinePressure, memoryTotalBytes: S.Number })),
  recentOomKill: S.Boolean,
  own: OwnReading,
  host: HostPressure,
  cpuCores: nullableNumber,
  coreLimit: nullableNumber,
});
export type ResourceReport = Omit<typeof ResourceReport.Type, "own"> & { readonly own: Resources };
export const WarningPolicy = S.Struct({
  quota_percent: S.Number,
  memory_percent: S.Number,
  cpu_throttled_percent: S.Number,
  pids_percent: S.Number,
  pressure: S.Struct({ memory: S.Number, io: S.Number, cpu: S.Number }),
  host_busy: S.Struct({
    memory_full_avg60: S.Number,
    io_some_avg60: S.Number,
    cpu_some_avg60: S.Number,
  }),
});
export type WarningPolicy = PoolWarnings;
export const WorkspaceReceipt = S.Struct({
  hostId: S.String,
  state: S.Literals(["asked", "approved", "ready_to_join", "active", "suspended", "removed"]),
});
export const OutsideSandboxEndpoint = S.Struct({
  origin: S.String,
  certificateSha256: S.String.check(S.isPattern(/^[0-9a-f]{64}$/)),
});
export const SandboxControlMode = S.Literals(poolControlModes);
export const SandboxControlSetting = S.Union([
  // `relayOrigin` names the company whose default applies while the person has saved none.
  S.Struct({ kind: S.Literal("read"), relayOrigin: S.optionalKey(S.String) }),
  S.Struct({ kind: S.Literal("set"), control: SandboxControlMode }),
]);
export const SandboxReceipt = S.Struct({
  temporaryAccount: S.optionalKey(S.Literal(true)),
  control: S.optionalKey(SandboxControlMode),
  missingSignIns: S.optionalKey(S.Array(S.Literals(poolSignInProviders))),
  proposedEndsAt: S.optionalKey(S.String),
  taskId: S.NullOr(S.String),
  id: S.String,
  state: S.Literals([
    "waiting",
    "offered",
    "starting",
    "running",
    "ending",
    "ended",
    "cleanup_failed",
  ]),
  place: nullableNumber,
  waitSeconds: nullableNumber,
  machineId: S.NullOr(S.String),
  endsAt: S.NullOr(S.String),
  reason: S.NullOr(S.String),
});
export const SandboxAction = S.Union([
  S.Struct({
    kind: S.Literal("launch"),
    control: S.optionalKey(SandboxControlMode),
    hostId: S.String,
    size: poolSizeName,
    image: S.String,
    taskId: S.optional(S.String),
  }),
  S.Struct({
    kind: S.Literals(["read", "cancel", "extend"]),
    id: S.String.check(S.isPattern(/^[a-zA-Z0-9_-]+$/)),
  }),
]);
const poolDuration = S.String.check(S.isPattern(/^(none|[1-9][0-9]*[smh])$/));
const poolRuntimePolicy = S.Struct({
  time_limit: S.optionalKey(poolDuration),
  idle_limit: S.optionalKey(poolDuration),
});
export const PoolResources = S.Struct({
  personal: S.optionalKey(S.Literals(["on", "off"])),
  sandboxes: S.NullOr(
    S.Struct({
      ...poolRuntimePolicy.fields,
      wait_limit: S.optionalKey(poolDuration),
      extension: S.optionalKey(S.Literals(["never", "when_line_empty", "always"])),
      extend: S.optionalKey(S.String),
      per_person: S.optionalKey(
        S.Struct({ running: S.optionalKey(S.Natural), waiting: S.optionalKey(S.Natural) }),
      ),
      control: S.optionalKey(S.Array(SandboxControlMode)),
      required: S.optionalKey(S.Literals(["on", "off"])),
      images: S.Array(S.Struct({ name: S.String, digest: S.String })),
    }),
  ),
  bookings: S.Array(S.Struct({ id: S.String, hostId: S.String })),
  hosts: S.Array(
    S.Struct({
      needsTemporaryAccount: S.optionalKey(S.Literal(true)),
      hostId: S.String,
      kind: S.optionalKey(S.Literal("personal")),
      personalLabel: S.optionalKey(S.String),
      reporting: S.Boolean,
      ...poolSwitches,
      heldCount: S.Natural,
      waitingCount: S.Natural,
      policy: S.NullOr(
        S.Struct({
          warnings: WarningPolicy,
          outsideEndpoint: S.optionalKey(OutsideSandboxEndpoint),
          control: S.optionalKey(S.Array(SandboxControlMode)),
          queuePolicy: S.optionalKey(poolRuntimePolicy),
          limits: S.Struct({
            noSeatBookings: S.optionalKey(S.Literals(["on", "off"])),
            workspaceLimits: S.Struct({ max: S.Number }),
            sandbox_slots: poolSlots,
          }),
        }),
      ),
      contention: S.NullOr(
        S.Struct({
          ...HostPressure.fields,
          freeSlots: poolSlots,
        }),
      ),
    }),
  ),
  me: S.Struct({
    workspaces: S.Array(
      S.Struct({
        ...WorkspaceReceipt.fields,
        resources: S.NullOr(
          S.Struct({
            disk: S.NullOr(meter),
            inodes: S.NullOr(meter),
            warnings: S.optionalKey(
              S.Struct({
                memory: S.Boolean,
                cpu: S.Boolean,
                pids: S.Boolean,
                pressure: S.Boolean,
                oomKill: S.optionalKey(S.Boolean),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
});
export type PoolResources = typeof PoolResources.Type;
export const PersonalPoolStatus = S.Struct({
  configured: S.Boolean,
  registered: S.Boolean,
  removed: S.optionalKey(S.Boolean),
  allowlist: S.Array(S.String),
  signInsUnavailable: S.Boolean,
  pool: S.NullOr(PoolResources),
});
export const PersonalHostRuntime = S.Struct({
  hostId: S.String,
  allowlist: S.Array(S.String),
  signInsUnavailable: S.Boolean,
});
export const PersonalPoolSettingsAction = S.Union([
  S.Struct({ kind: S.Literal("read") }),
  S.Struct({ kind: S.Literal("enable"), workspaceId: S.NullOr(S.String), enabled: S.Boolean }),
  S.Struct({
    kind: S.Literal("network"),
    allowlist: S.Array(S.String.check(S.isMaxLength(100))).check(S.isMaxLength(64)),
  }),
]);
export const FolderSizes = S.Array(S.Struct({ name: S.String, bytes: S.Number }));
