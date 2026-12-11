// Shared machine wire types. The canonical schemas live in relay-v1/openapi.yaml.

export const poolControlModes = ["inside", "outside"] as const;
export type PoolControlMode = (typeof poolControlModes)[number];

export type PoolSlots = Readonly<Record<string, number>>;

type PoolSwitches = {
  readonly workspaces: "on" | "off";
  readonly showNames: "on" | "off";
};

export type PoolHostLimits = PoolSwitches & {
  readonly id: string;
  readonly workspaceLimits: {
    readonly max: number;
    readonly each: {
      readonly cpu: number;
      readonly memory_floor: string;
      readonly memory_max: string;
      readonly disk: string;
      readonly tasks: number;
    };
  };
  readonly sandbox_slots: PoolSlots;
  readonly noSeatBookings?: "on" | "off";
};

export type PoolWarnings = {
  readonly quota_percent: number;
  readonly memory_percent: number;
  readonly cpu_throttled_percent: number;
  readonly pids_percent: number;
  readonly pressure: {
    readonly cpu: number;
    readonly memory: number;
    readonly io: number;
  };
  readonly host_busy: {
    readonly memory_full_avg60: number;
    readonly io_some_avg60: number;
    readonly cpu_some_avg60: number;
  };
};

export type PoolFlag =
  | "queue_policy"
  | "missing_sign_ins"
  | "oom_kill"
  | "sandbox_control"
  | "seat_machine_id";

export type PoolRuntimePolicy = {
  readonly time_limit?: string;
  readonly idle_limit?: string;
};

export type PoolQueuePolicy = PoolRuntimePolicy & {
  readonly wait_limit?: string;
  readonly extension?: "never" | "when_line_empty" | "always";
  readonly extend?: string;
  readonly per_person?: {
    readonly running?: number;
    readonly waiting?: number;
  };
};

export type PoolRequirement = { readonly sandboxes: { readonly required: "on" } };

/** The Pool rules on the signed caller's capabilities. A relay may vary the default by person. */
export type PoolCallerPolicy = {
  readonly sandboxes: {
    readonly required?: "on";
    readonly default_control?: PoolControlMode;
  };
};

type PoolPersonal =
  | "on"
  | "off"
  | (Required<PoolRuntimePolicy> & {
      readonly enabled: "on";
      readonly sizes: PoolConfig["sandboxes"]["sizes"];
      readonly sandbox_slots: PoolSlots;
    });

export type PoolConfig = {
  readonly enabled: boolean;
  readonly personal?: PoolPersonal;
  readonly queue_policy?: boolean;
  readonly missing_sign_ins?: boolean;
  readonly oom_kill?: boolean;
  readonly sandbox_control?: boolean;
  readonly seat_machine_id?: boolean;
  readonly hosts: ReadonlyArray<PoolHostLimits>;
  readonly warnings: PoolWarnings;
  readonly sandboxes: PoolQueuePolicy & {
    readonly required?: "on" | "off";
    readonly control?: readonly PoolControlMode[];
    readonly default_control?: PoolControlMode;
    readonly allow_outside_collaborators?: "on" | "off";
    readonly sizes: Readonly<
      Record<string, { readonly cpu: number; readonly memory: string; readonly disk: string }>
    >;
    readonly images: ReadonlyArray<{
      readonly name: string;
      readonly digest: string;
    }>;
  };
};

export type PoolMeter = {
  readonly used: number;
  readonly limit: number | null;
  readonly warn: boolean;
};

export type PoolPsi = {
  readonly some: {
    readonly avg10: number;
    readonly avg60: number;
  };
  readonly full: {
    readonly avg10: number;
    readonly avg60: number;
  };
};

export type PoolQuota = {
  readonly notMeasured: "macos" | "windows" | "missing_files" | null;
  readonly disk: PoolMeter | null;
  readonly inodes: PoolMeter | null;
  readonly warnings: {
    readonly memory: boolean;
    readonly oomKill?: boolean;
    readonly cpu: boolean;
    readonly pids: boolean;
    readonly pressure: boolean;
  };
};

export type Resources = {
  readonly measuredAt: string;
  readonly notMeasured: "macos" | "windows" | "missing_files" | null;
  readonly disk: PoolMeter | null;
  readonly inodes: PoolMeter | null;
  readonly memory: {
    readonly used: number;
    readonly limit: number | null;
    readonly floor: number;
    readonly oomKills: number;
    readonly warn: boolean;
  } | null;
  readonly cpu: {
    readonly throttledPercent: number;
    readonly quotaUsec: number | null;
    readonly periodUsec: number;
    readonly warn: boolean;
  } | null;
  readonly pids: PoolMeter | null;
  readonly pressure: {
    readonly memory: {
      readonly sample: PoolPsi;
      readonly limit: number;
      readonly warn: boolean;
    } | null;
    readonly cpu: {
      readonly sample: PoolPsi;
      readonly limit: number;
      readonly warn: boolean;
    } | null;
    readonly io: {
      readonly sample: PoolPsi;
      readonly limit: number;
      readonly warn: boolean;
    } | null;
  };
};

export type HostContention = {
  readonly measuredAt: string;
  readonly notMeasured: "macos" | "windows" | "missing_files" | null;
  readonly pressure: {
    readonly memory: PoolPsi | null;
    readonly cpu: PoolPsi | null;
    readonly io: PoolPsi | null;
  };
  readonly memAvailableBytes: number | null;
  readonly poolMemoryUsedBytes: number | null;
  readonly poolMemoryLimitBytes: number | null;
  readonly freeSlots: PoolSlots;
  readonly busy: boolean;
};

export const poolSignInProviders = ["claudeAgent", "codex", "cursor"] as const;
export type PoolMissingSignIns = ReadonlyArray<(typeof poolSignInProviders)[number]>;

export type PoolSandbox = {
  readonly temporaryAccount?: true;
  readonly control?: PoolControlMode;
  readonly missingSignIns?: PoolMissingSignIns;
  readonly proposedEndsAt?: string;
  readonly taskId: string | null;
  readonly id: string;
  readonly state:
    | "waiting"
    | "offered"
    | "starting"
    | "running"
    | "ending"
    | "ended"
    | "cleanup_failed";
  readonly place: number | null;
  readonly waitSeconds: number | null;
  readonly machineId: string | null;
  readonly endsAt: string | null;
  readonly reason: string | null;
};

export type PoolWorkspace = {
  readonly hostId: string;
  readonly state: "asked" | "approved" | "ready_to_join" | "active" | "suspended" | "removed";
};

export type PoolDirective = {
  readonly sandboxId: string;
  readonly offerId: string;
} & ({ readonly action: "cancel" } | { readonly action: "extend"; readonly endsAt: string });

export type PoolCurrent = {
  readonly sandboxId: string;
  readonly state: PoolSandbox["state"];
  readonly offerId?: string;
};

export type PoolPolicy = PoolLimitsPolicy & {
  readonly flags?: readonly PoolFlag[];
  readonly directives: readonly PoolDirective[];
};

export type PoolOutsideEndpoint = {
  readonly origin: string;
  readonly certificateSha256: string;
};

export type PoolLimitsPolicy = {
  readonly outsideEndpoint?: PoolOutsideEndpoint;
  readonly control?: readonly PoolControlMode[];
  readonly queuePolicy?: PoolRuntimePolicy;
  readonly limits: PoolHostLimits;
  readonly sizes: PoolConfig["sandboxes"]["sizes"];
  readonly warnings: PoolWarnings;
};

export type PoolView = {
  readonly personal?: "on" | "off";
  readonly sandboxes: PoolConfig["sandboxes"] | null;
  readonly bookings: ReadonlyArray<{ readonly id: string; readonly hostId: string }>;
  readonly hosts: ReadonlyArray<
    PoolSwitches & {
      readonly kind?: "personal";
      readonly hostId: string;
      readonly needsTemporaryAccount?: true;
      readonly policy: PoolLimitsPolicy | null;
      readonly reporting: boolean;
      readonly contention: HostContention | null;
      readonly holders: ReadonlyArray<{
        readonly id: string;
        readonly personId: string;
        readonly size: string;
        readonly taskId: string | null;
      }>;
      readonly line: ReadonlyArray<{
        readonly id: string;
        readonly personId: string;
        readonly size: string;
        readonly taskId: string | null;
      }>;
      readonly heldCount: number;
      readonly waitingCount: number;
    }
  >;
  readonly me: {
    readonly workspaces: ReadonlyArray<{
      readonly hostId: string;
      readonly state: "asked" | "approved" | "ready_to_join" | "active" | "suspended" | "removed";
      readonly resources: PoolQuota | null;
    }>;
  };
};

export type PoolWorkspaceRequest = {
  readonly hostId: string;
};

export type PoolSandboxRequest = {
  readonly control?: PoolControlMode;
  readonly hostId: string;
  readonly size: string;
  readonly image: string;
  readonly taskId?: string | null;
  /** The booked sandbox takes its owner's duty runs. Absent is false. Needs `personas.dutyRuns`. */
  readonly dutyRuns?: boolean;
};

export type PoolHostFacts = {
  readonly personalRuntime?: PoolRuntimePolicy;
  readonly outsideEndpoint?: PoolOutsideEndpoint;
  readonly control?: readonly PoolControlMode[];
  readonly mappedAccountCount?: number;
  readonly limits: PoolHostLimits;
  readonly sizes: PoolConfig["sandboxes"]["sizes"];
  readonly contention: HostContention;
  readonly workspaces: ReadonlyArray<{
    readonly personId: string;
    readonly state: "asked" | "approved" | "ready_to_join" | "active" | "suspended" | "removed";
    readonly resources: PoolQuota;
    /** The machine the seat's Hub joined as. Sent under the `seat_machine_id` flag. */
    readonly machineId?: string;
  }>;
  readonly running: ReadonlyArray<string>;
};

export type PoolNextRequest = {
  readonly size: string;
};

export type PoolOffer = {
  readonly publicKey: string;
  readonly offerId: string;
  readonly id: string;
  readonly personId: string;
  readonly machineId: string;
  readonly deadline: string;
  readonly counter: string;
  readonly sentAt: string;
  readonly signature: string;
  readonly bodyBase64: string;
} | null;

export type PoolNextResponse = {
  readonly offer: PoolOffer;
  readonly directives: readonly PoolDirective[];
};

export type PoolStateUpdate = {
  readonly temporaryAccount?: true;
  readonly missingSignIns?: PoolMissingSignIns;
  readonly endsAt?: string;
  readonly offerId: string;
  readonly state: "starting" | "running" | "ending" | "ended" | "cleanup_failed";
  readonly machineId: string | null;
  readonly reason: string | null;
};
