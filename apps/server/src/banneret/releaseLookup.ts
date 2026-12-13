import { ServerNpmReleaseError, type ServerNpmReleaseInput } from "@t3tools/contracts";
import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliReleaseAssetUrl,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as HttpObservability from "@t3tools/shared/httpObservability";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import { resolveMirrorVersion } from "../cli/update.ts";
import { isExactServiceVersion } from "../cloud/serviceProtocol.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror } from "../policy/managedUpdates.ts";
import { skipsPrereleases } from "./releaseSource.ts";

const releases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    prerelease: Schema.optional(Schema.Boolean),
  }),
);

/**
 * A managed update mirror's answer: a track from its feed file, an exact version from that
 * release's checksum file. Errors name the organization, never the URL, which can hold a token.
 */
const lookupMirrorRelease = Effect.fn("Banneret.lookupMirrorRelease")(function* (
  mirror: NonNullable<ReturnType<typeof managedUpdateMirror>>,
  spec: string,
) {
  if (spec === "latest" || spec === "nightly") {
    const version = yield* resolveMirrorVersion(
      mirror,
      spec === "latest" ? "stable" : "nightly",
    ).pipe(Effect.mapError((error) => new ServerNpmReleaseError({ reason: error.reason })));
    return { version };
  }
  if (!isExactServiceVersion(spec)) return null;
  const unreadable = new ServerNpmReleaseError({
    reason: `Could not read releases from ${mirror.organization}'s update mirror.`,
  });
  const http = yield* HttpClient.HttpClient;
  const { status } = yield* http
    .get(cliReleaseAssetUrl(spec, CLI_RELEASE_CHECKSUMS_FILE, mirror.feedUrl))
    .pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError(() => unreadable),
    );
  if (status === 404) return null;
  if (status < 200 || status >= 300) return yield* unreadable;
  return { version: spec };
});

// The mobile and web RPC contract accepts an exact version or a track. The fork publishes to GitHub;
// a managed policy's update mirror replaces it.
export const banneretReleaseService = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const mirror = managedUpdateMirror((yield* ManagedPolicy.ManagedPolicy).document);
  const skipPrereleases = skipsPrereleases(yield* HostProcess.Environment);
  const lookupGithubRelease = Effect.fn("Banneret.lookupRelease")(function* (spec: string) {
    for (let page = 1; page <= 10; page++) {
      const rows = yield* http.get(cliReleaseIndexPageUrl(page)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(releases)),
        Effect.timeout("15 seconds"),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- Remote errors can include private URLs and response bodies.
            new ServerNpmReleaseError({
              reason: "Could not read Banneret Hub releases from GitHub.",
            }),
        ),
      );
      const version =
        spec === "latest" || spec === "nightly"
          ? newestCliReleaseVersion(rows, spec === "latest" ? "stable" : "nightly", {
              skipPrereleases,
            })
          : rows.some((row) => !row.draft && row.tag_name === "v" + spec)
            ? spec
            : undefined;
      if (version !== undefined) return { version };
      if (rows.length < 100) break;
    }
    return null;
  });
  const cache = yield* Cache.make({
    capacity: 32,
    timeToLive: Duration.minutes(1),
    lookup: (spec: string) =>
      mirror === undefined
        ? lookupGithubRelease(spec)
        : lookupMirrorRelease(mirror, spec).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            HttpObservability.redactingEveryUrlParam,
          ),
  });
  return { get: (input: ServerNpmReleaseInput) => Cache.get(cache, input.spec) };
});
