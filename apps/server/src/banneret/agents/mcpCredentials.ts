import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import type { McpCapability, McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";

const capabilityNames = {
  preview: true,
  orchestration: true,
  worktree: true,
  device: true,
  "pull-requests": true,
  issues: true,
  "background-wait": true,
} satisfies Record<McpCapability, true>;
const isCapability = (value: string): value is McpCapability =>
  Object.hasOwn(capabilityNames, value);
const capability = Schema.String.pipe(Schema.refine(isCapability));

const secretName = "provider-mcp-credentials";
const schema = Schema.fromJsonString(
  Schema.Struct({
    environmentId: EnvironmentId,
    records: Schema.Array(
      Schema.Struct({
        tokenHash: Schema.String,
        thread: Schema.Struct({
          threadId: ThreadId,
          providerSessionId: Schema.String,
          providerInstanceId: ProviderInstanceId,
          subagent: Schema.optionalKey(Schema.Boolean),
        }),
        capabilities: Schema.Array(capability),
        issuedAt: Schema.Finite,
        lastAliveWallMs: Schema.Finite,
        expired: Schema.Boolean,
      }),
    ),
  }),
);

type Snapshot = typeof schema.Type;
interface AliveMark {
  readonly wallMs: number;
  readonly monotonicMs: number;
}

interface RegistryState {
  readonly records: ReadonlyMap<
    string,
    {
      readonly tokenHash: string;
      readonly scope: McpThreadInvocationScope;
      readonly lastAlive: AliveMark;
      readonly expired: boolean;
    }
  >;
}

const CHECKPOINT_MS = 60_000;

const make = Effect.fn("McpCredentialState.make")(function* <State extends RegistryState>(
  initial: State,
) {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config)) {
    return {
      ref: yield* SynchronizedRef.make<RegistryState>(initial),
      save: (_previous: RegistryState, _next: RegistryState) => Effect.void,
    };
  }
  const secrets = yield* ServerSecretStore.make.pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(ServerConfig.ServerConfig, config.value),
    Effect.orDie,
  );
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const stored = yield* secrets.get(secretName).pipe(Effect.orDie);
  const snapshot = Option.isNone(stored)
    ? undefined
    : yield* Schema.decodeEffect(schema)(new TextDecoder().decode(stored.value)).pipe(Effect.orDie);
  const wallMs = yield* Clock.currentTimeMillis;
  const monotonicMs = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
  const records = new Map(initial.records);
  const saved = new Map<string, AliveMark>();
  let rolledBack = false;
  if (snapshot?.environmentId === environmentId) {
    for (const record of snapshot.records) {
      const age = wallMs - record.lastAliveWallMs;
      rolledBack ||= age < 0 && !record.expired;
      // A monotonic reading belongs to the old process. Rebase elapsed wall time and
      // expire a credential if the wall clock moved behind its checkpoint.
      const lastAlive = { wallMs: record.lastAliveWallMs, monotonicMs: monotonicMs - age };
      records.set(record.tokenHash, {
        tokenHash: record.tokenHash,
        scope: {
          environmentId,
          requestNamespace: record.thread.providerSessionId,
          thread: record.thread,
          client: undefined,
          capabilities: new Set(record.capabilities),
          issuedAt: record.issuedAt,
        },
        lastAlive,
        expired: record.expired || age < 0,
      });
      saved.set(record.tokenHash, lastAlive);
    }
  }
  const persist = (current: RegistryState, next: RegistryState) => {
    if (current.records === next.records) return Effect.void;
    const needsWrite =
      current.records.size !== next.records.size ||
      Array.from(next.records).some(([hash, record]) => {
        const previous = current.records.get(hash);
        const checkpoint = saved.get(hash);
        return (
          checkpoint === undefined ||
          previous?.expired !== record.expired ||
          Math.max(
            record.lastAlive.wallMs - checkpoint.wallMs,
            record.lastAlive.monotonicMs - checkpoint.monotonicMs,
          ) >= CHECKPOINT_MS
        );
      });
    if (!needsWrite) return Effect.void;
    const snapshot: Snapshot = {
      environmentId,
      records: Array.from(next.records.values(), (record) => ({
        tokenHash: record.tokenHash,
        thread: record.scope.thread,
        capabilities: [...record.scope.capabilities],
        issuedAt: record.scope.issuedAt,
        lastAliveWallMs: record.lastAlive.wallMs,
        expired: record.expired,
      })),
    };
    return Schema.encodeEffect(schema)(snapshot).pipe(
      Effect.flatMap((encoded) => secrets.set(secretName, new TextEncoder().encode(encoded))),
      Effect.tap(() =>
        Effect.sync(() => {
          saved.clear();
          for (const record of next.records.values()) saved.set(record.tokenHash, record.lastAlive);
        }),
      ),
      Effect.orDie,
    );
  };
  if (rolledBack) yield* persist(initial, { records });
  return { ref: yield* SynchronizedRef.make<RegistryState>({ records }), save: persist };
});

type CredentialState = Effect.Success<ReturnType<typeof make>>;

const modify = <A>(
  state: CredentialState,
  transition: (current: RegistryState) => readonly [A, RegistryState],
) =>
  SynchronizedRef.modifyEffect(state.ref, (current) => {
    const result = transition(current);
    return Effect.as(state.save(current, result[1]), result);
  }).pipe(Effect.uninterruptible);

const update = (state: CredentialState, transition: (current: RegistryState) => RegistryState) =>
  modify(state, (current) => [undefined, transition(current)] as const);

export const McpCredentialState = { make, modify, update };
