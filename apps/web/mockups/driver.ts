// Stands in for client-runtime's connection driver while the mockups are served (vite/mockups.ts).
import * as Layer from "effect/Layer";

import { ConnectionDriver } from "../../../packages/client-runtime/src/connection/driver.ts";
import { fakeDriver } from "../test/fakeEnvironment";

export * from "../../../packages/client-runtime/src/connection/driver.ts";
export const layer = Layer.succeed(ConnectionDriver, fakeDriver as never);
