import { EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClientResponse } from "effect/http";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Path from "effect/Path";

export const scenarioCredential = Effect.fn("scenario.projectCredential")(function* (
  home: string,
  origin: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const credential = (yield* fs.readFileString(path.join(home, "browser-dev-token"))).trim();
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin });
  const response = yield* client.auth
    .browserSession({
      payload: { credential },
      responseMode: "response-only",
    })
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  return yield* Effect.fromNullishOr(response.cookies.cookies[0]?.value);
});

export const issueScenarioSession = (home: string, origin: string) =>
  scenarioCredential(home, origin).pipe(Effect.map((stdout) => ({ stdout })));
