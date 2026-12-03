import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as EventNdjsonLogger from "../../provider/EventNdjsonLogger.ts";
import { layerPrivacy, threadIdsReader } from "./providerLogFiles.ts";

export const makeEventNdjsonLogStore = (
  path: string,
  options: EventNdjsonLogger.EventNdjsonLogStoreOptions,
) =>
  Effect.flatMap(threadIdsReader, (loadThreadIds) =>
    EventNdjsonLogger.makeEventNdjsonLogStore(path, { ...options, loadThreadIds }),
  );

export const provideThreadIds = Layer.provide(SqlitePersistence.layerConfig);
export { layerPrivacy };
