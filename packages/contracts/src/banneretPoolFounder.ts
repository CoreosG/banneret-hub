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
export const PoolFounderView = S.Struct({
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
