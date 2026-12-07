import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as PreviewAgentActivity from "../../preview/PreviewAgentActivity.ts";
import * as EventNdjsonLogger from "../../provider/EventNdjsonLogger.ts";
import { layerPrivacy, threadIdsReader, type Options } from "./providerLogFiles.ts";

export const makePrivateEventNdjsonLogStore = (
  path: string,
  options: EventNdjsonLogger.EventNdjsonLogStoreOptions = {},
  privacy: Options = {},
) => EventNdjsonLogger.makeEventNdjsonLogStore(path, { ...options, privacy });

export const makeEventNdjsonLogStore = (
  path: string,
  options: EventNdjsonLogger.EventNdjsonLogStoreOptions,
) =>
  Effect.flatMap(threadIdsReader, (loadThreadIds) =>
    makePrivateEventNdjsonLogStore(path, options, { loadThreadIds }),
  );

export const provideThreadIds = Layer.provide(SqlitePersistence.layerConfig);
export const layerHostPrivacy = Layer.merge(layerPrivacy, PreviewAgentActivity.layer);
