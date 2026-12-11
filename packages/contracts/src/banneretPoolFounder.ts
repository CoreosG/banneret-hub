import * as S from "effect/Schema";

export const poolSizeName = S.String.check(S.isMinLength(1));
export const poolSlots = S.Record(poolSizeName, S.Int.check(S.isGreaterThanOrEqualTo(0)));
export const poolSwitches = {
  workspaces: S.Literals(["on", "off"]),
  showNames: S.Literals(["on", "off"]),
};

const size = S.Struct({ cpu: S.Natural, memory: S.String, disk: S.String });
export const PoolCeilings = S.Struct({
  limits: S.Struct({
    id: S.String,
    ...poolSwitches,
    noSeatBookings: S.optionalKey(S.Literals(["on", "off"])),
    workspaceLimits: S.Struct({
      max: S.Number,
      each: S.Struct({
        cpu: S.Number,
        tasks: S.Number,
        disk: S.String,
        memory_floor: S.String,
        memory_max: S.String,
      }),
    }),
    sandbox_slots: poolSlots,
  }),
  sizes: S.Record(poolSizeName, size),
});
export type PoolCeilings = typeof PoolCeilings.Type;
export const PoolFounderAction = S.Union([
  S.Struct({ action: S.Literal("confirm"), pairingId: S.String, code: S.String }),
  S.Struct({ action: S.Literal("refuse"), pairingId: S.String }),
  S.Struct({ action: S.Literal("approve"), requestId: S.String }),
  S.Struct({ action: S.Literal("limits"), requested: PoolCeilings }),
]);
export type PoolFounderAction = typeof PoolFounderAction.Type;
/** A seat a shared machine reports. */
export const PoolSeat = S.Struct({
  hostId: S.String,
  personId: S.String,
  /** The relay's number for the seat, the same for as long as the host reports it. */
  number: S.Int.check(S.isGreaterThan(0)),
  /** The person's sandboxes running on that host. */
  sandboxes: S.Int.check(S.isGreaterThanOrEqualTo(0)),
  /** The host is removing the seat: it reports it as suspended. */
  removing: S.Boolean,
  /** When the host sent the report that lists the seat. */
  reportedAt: S.String,
});
export type PoolSeat = typeof PoolSeat.Type;
export const PoolFounderView = S.Struct({
  /** Absent from a relay that does not list seats. */
  seats: S.optionalKey(S.Array(PoolSeat)),
  enrolments: S.Array(S.Struct({ pairingId: S.String, hostId: S.String })),
  hosts: S.Array(
    S.Struct({
      requested: PoolCeilings,
      local: S.NullOr(PoolCeilings),
      effective: S.NullOr(
        S.Struct({
          ...PoolCeilings.fields,
          sizes: S.Record(
            poolSizeName,
            S.Struct({ ...size.fields, cpu: S.Int.check(S.isGreaterThan(0)) }),
          ),
        }),
      ),
    }),
  ),
  requests: S.Array(
    S.Struct({
      requestId: S.String,
      hostId: S.String,
      personId: S.String,
      state: S.Literals(["asked", "approved"]),
    }),
  ),
});
export type PoolFounderView = typeof PoolFounderView.Type;
