// oxlint-disable effecttsgo/node-builtin-import -- A per-server capability is shared with the host's desktop app.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeProcess from "node:process";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Request from "effect/http/HttpServerRequest";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import { ServerAuthInvalidCredentialError } from "../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../config.ts";
import { ServerActivation } from "../serverActivation.ts";
import { privateHostStateDirectory } from "./withdrawalReceiptFile.ts";

const publishDesktopAttachCredential = Effect.fn("Banneret.desktopAttachCredential")(
  function* (stateDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* privateHostStateDirectory(stateDir, true, "desktop");
    const name = path.join(directory, `desktop-attach-${NodeProcess.pid}`);
    const credential = NodeCrypto.randomBytes(32).toString("hex");
    return yield* Effect.acquireRelease(
      fs
        .remove(name, { force: true })
        .pipe(
          Effect.andThen(fs.writeFileString(name, credential, { mode: 0o600, flag: "wx" })),
          Effect.as(credential),
        ),
      () => fs.remove(name, { force: true }).pipe(Effect.ignore),
    );
  },
  Effect.catch(() =>
    Effect.logWarning("Could not enable local desktop attachment.").pipe(Effect.as(undefined)),
  ),
);

const protectDesktopBootstrap = Layer.effect(
  ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    // Activation is installed by the running server after it acquires the home lock.
    const activation = yield* ServerActivation;
    if (!activation || config.desktopBootstrapToken || config.desktopBootstrapSecret) return config;
    const desktopBootstrapSecret = yield* publishDesktopAttachCredential(config.stateDir);
    return { ...config, ...(desktopBootstrapSecret && { desktopBootstrapSecret }) };
  }),
);

function isDirectDesktopRequest(request: Request.HttpServerRequest, wslLaunch: boolean): boolean {
  const socket = (request.source as { socket?: { remoteAddress?: string } } | undefined)?.socket;
  const address = socket?.remoteAddress?.replace(/^::ffff:/i, "") ?? "";
  return (
    (address === "::1" ||
      (NodeNet.isIP(address) !== 0 &&
        (address.startsWith("127.") || (wslLaunch && isPrivateNetworkHost(address))))) &&
    request.headers.forwarded === undefined &&
    !Object.keys(request.headers).some((name) => name.startsWith("x-forwarded-"))
  );
}

export const requireLocalDesktopRequest = Effect.fnUntraced(function* (
  subject: string,
  request?: Request.HttpServerRequest,
) {
  if (subject !== "desktop-bootstrap") return;
  if (!(yield* ServerActivation)) return;
  const incoming =
    request ?? (yield* Effect.serviceOption(Request.HttpServerRequest)).valueOrUndefined;
  // The desktop launcher supplies a readiness secret when it launches WSL over its private NAT address.
  const config = (yield* Effect.serviceOption(ServerConfig)).valueOrUndefined;
  if (incoming && !isDirectDesktopRequest(incoming, config?.desktopReadinessSecret !== undefined))
    return yield* new ServerAuthInvalidCredentialError({});
});

export const localBootstrapGrants = Layer.effect(
  PairingGrantStore.PairingGrantStore,
  Effect.map(PairingGrantStore.PairingGrantStore, (grants) => ({
    ...grants,
    consume: (credential, input) =>
      grants.consume(credential, input).pipe(
        Effect.tap(({ subject }) =>
          requireLocalDesktopRequest(subject).pipe(
            // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
            Effect.mapError(() => new PairingGrantStore.UnknownBootstrapCredentialError({})),
          ),
        ),
      ),
  })),
).pipe(Layer.provide(PairingGrantStore.layer), Layer.provide(protectDesktopBootstrap));
