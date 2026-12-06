import { sameBoxes, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { hubServes, unavailable } from "./access.ts";
import { agentAccess } from "./agentAccess.ts";
import { safeMemoryPayload } from "./files.ts";

type Access = Effect.Success<ReturnType<typeof agentAccess>>;
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Model-facing memory output: rendered under the thread's boxes and checked again after. */
export const modelOutput = Effect.fn("BanneretMemory.modelOutput")(function* <A, E, R>(
  thread: ThreadId,
  environment: EnvironmentId,
  render: (access: Access) => Effect.Effect<A, E, R>,
) {
  const access = yield* agentAccess(thread, environment);
  if (!(yield* hubServes(thread, environment, "memory"))) return yield* unavailable();
  const value = yield* render(access);
  const current = yield* agentAccess(thread, environment);
  if (
    current.storeId !== access.storeId ||
    current.root !== access.root ||
    current.providerInstanceId !== access.providerInstanceId ||
    !sameBoxes(current.boxes, access.boxes) ||
    !(yield* hubServes(thread, environment, "memory"))
  )
    return yield* unavailable();
  const scan = yield* current.secretScan;
  const serialized = yield* encode(value ?? null).pipe(Effect.mapError(() => unavailable()));
  if (!safeMemoryPayload(serialized, scan) || !safeMemoryPayload({ value }, scan))
    return yield* unavailable();
  return { value, serialized };
});
