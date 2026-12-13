// oxlint-disable effecttsgo/node-builtin-import -- Finds the system temp folder for the suite home.
// `test` for the regression suite: the upstream scenario fixture, on a home outside the checkout.
// The upstream scenario home sits inside the repository, where the server turns No project chats
// off, and most manual checks start in a No project chat.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { test as base, type Cookie } from "@e2e-dev/web";
import { EnvironmentHttpApi } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schedule from "effect/Schedule";
import { Cookies, FetchHttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { environmentId, makeState, runPromise, type T3 } from "../../scenarios/t3.ts";

/** Recreated on every run by the app command. Never the person's own T3 or Banneret home. */
export const HUB_HOME = NodePath.join(NodeOS.tmpdir(), "banneret-hub-regression", "home");

const sameSite = { lax: "Lax", strict: "Strict", none: "None" } as const;

/** Signs in the way the pairing page does; mirror of the upstream fixture's sign-in. */
const signIn = Effect.fn("regression.signIn")(function* (baseUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const credential = yield* fs.readFileString(NodePath.join(HUB_HOME, "browser-dev-token"));
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl });
  const response = yield* client.auth
    .browserSession({ payload: { credential }, responseMode: "response-only" })
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.retry({
        schedule: Schedule.spaced("500 millis"),
        while: (error) =>
          HttpClientError.isHttpClientError(error) &&
          (error.reason._tag === "TransportError" ||
            [502, 503, 504].includes(error.response?.status ?? 0)),
      }),
      Effect.timeout("15 seconds"),
    );
  const cookies = Cookies.mergeIntoArray(
    [],
    baseUrl,
    response.cookies,
    yield* Clock.currentTimeMillis,
  );
  return cookies.map(({ name, value, options = {} }): Cookie => ({
    name,
    value,
    url: baseUrl,
    ...(options.expires && { expires: Math.floor(options.expires.getTime() / 1000) }),
    ...(options.httpOnly !== undefined && { httpOnly: options.httpOnly }),
    ...(options.secure !== undefined && { secure: options.secure }),
    ...(options.sameSite && { sameSite: sameSite[options.sameSite] }),
  }));
}, Effect.provide(FetchHttpClient.layer));

export const test = base.extend<{ t3: T3 }>({
  t3: async ({ app, browser }, use) => {
    const { state, cleanup, trackProject } = makeState(HUB_HOME);
    await use({
      ...state,
      trackProject,
      open: async (target = "/") => {
        const baseUrl = app.baseUrl ?? "";
        await browser.setCookies(await runPromise(signIn(baseUrl)));
        await app.open(
          typeof target === "string"
            ? target
            : `/${await runPromise(environmentId(baseUrl))}/${target.threadId}`,
        );
        // The first page after the dev server starts compiles for a while behind the splash.
        await expect(browser.locator("#boot-shell-card")).toBeHidden({
          timeout: 120_000,
        });
      },
    });
    await runPromise(cleanup);
  },
});

export { WEB } from "../../scenarios/t3.ts";
