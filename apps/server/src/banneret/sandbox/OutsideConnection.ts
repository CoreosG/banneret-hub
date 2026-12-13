// oxlint-disable effecttsgo/node-builtin-import -- the booking connection needs the verified TLS leaf and Ed25519 key.
import * as NodeCrypto from "node:crypto";
import * as NodeHttps from "node:https";
import * as NodeTls from "node:tls";
import { BanneretRelayError, type OutsideSandboxEndpoint } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { MachineKey } from "../relay/RelaySigning.ts";

const id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,128}$/));
const hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Challenge = Schema.Struct({
  bookingId: id,
  requestingMachineId: id,
  sandboxMachineId: id,
  target: hex,
  nonce: hex,
});
const Connected = Schema.Struct({
  bookingId: id,
  sandboxMachineId: id,
  tool: Schema.optionalKey(Schema.Struct({ ok: Schema.Boolean, output: Schema.String })),
});
const decodeChallenge = Schema.decodeUnknownEffect(Challenge);
const decodeConnected = Schema.decodeUnknownEffect(Connected);

const failure = () =>
  new BanneretRelayError({
    code: "outside_connection_unavailable",
    message: "Couldn't verify the connection to the outside sandbox.",
  });

const post = Effect.fn("SandboxOutsideConnection.request")(function* (
  endpoint: typeof OutsideSandboxEndpoint.Type,
  path: "challenge" | "connect",
  body: Readonly<Record<string, string>>,
) {
  return yield* Effect.tryPromise({
    try: (signal) =>
      new Promise<unknown>((resolve, reject) => {
        const url = new URL(endpoint.origin);
        if (url.protocol !== "https:" || url.origin !== endpoint.origin)
          return reject(new Error("Invalid outside sandbox origin."));
        const raw = Buffer.from(JSON.stringify(body));
        const request = NodeHttps.request(
          new URL("/outside/v1/" + path, url),
          {
            method: "POST",
            agent: false,
            signal,
            headers: { "Content-Type": "application/json", "Content-Length": raw.length },
            checkServerIdentity: (host, certificate) =>
              NodeTls.checkServerIdentity(host, certificate) ??
              (NodeCrypto.createHash("sha256").update(certificate.raw).digest("hex") ===
              endpoint.certificateSha256
                ? undefined
                : new Error("Outside sandbox certificate does not match the booking host.")),
          },
          (response) => {
            if (response.statusCode !== 200) {
              response.destroy();
              reject(new Error("Outside sandbox did not accept the connection."));
              return;
            }
            let bytes = 0;
            const chunks: Buffer[] = [];
            response.on("error", reject);
            response.on("data", (chunk: Buffer) => {
              bytes += chunk.byteLength;
              if (bytes > (body.operation === undefined ? 2048 : 80_000)) {
                response.destroy(new Error("Outside sandbox response exceeded the size limit."));
                return;
              }
              chunks.push(chunk);
            });
            response.on("end", () => {
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        request.once("error", reject);
        request.end(raw);
      }),
    catch: failure,
  }).pipe(Effect.timeoutOrElse({ duration: "8 seconds", orElse: () => Effect.fail(failure()) }));
});

export const connectOutsideSandbox = Effect.fn("SandboxOutsideConnection.connect")(function* (
  endpoint: typeof OutsideSandboxEndpoint.Type,
  booking: { bookingId: string; requestingMachineId: string; sandboxMachineId: string },
  key: MachineKey,
  operation?: string,
) {
  const requestedAt = String(Math.floor((yield* Clock.currentTimeMillis) / 1000));
  const requestNonce = NodeCrypto.randomBytes(32).toString("hex");
  const sign = (fields: ReadonlyArray<string>) =>
    NodeCrypto.sign(null, Buffer.from(fields.join("\n"), "utf8"), key.privateKey).toString(
      "base64",
    );
  const binding = [
    endpoint.origin,
    endpoint.certificateSha256,
    booking.bookingId,
    booking.requestingMachineId,
    booking.sandboxMachineId,
  ];
  const challenge = yield* post(endpoint, "challenge", {
    ...booking,
    requestedAt,
    requestNonce,
    signature: sign(["banneret-outside/v1/challenge", ...binding, requestedAt, requestNonce]),
  }).pipe(Effect.flatMap(decodeChallenge), Effect.mapError(failure));
  if (
    challenge.bookingId !== booking.bookingId ||
    challenge.requestingMachineId !== booking.requestingMachineId ||
    challenge.sandboxMachineId !== booking.sandboxMachineId
  )
    return yield* failure();
  const proof = ["banneret-outside/v1/connect", ...binding, challenge.target, challenge.nonce];
  const signature = sign(
    operation === undefined
      ? proof
      : [
          "banneret-outside/v1/tool",
          ...proof,
          NodeCrypto.createHash("sha256").update(operation).digest("hex"),
        ],
  );
  const connected = yield* post(endpoint, "connect", {
    nonce: challenge.nonce,
    signature,
    ...(operation === undefined ? {} : { operation }),
  }).pipe(Effect.flatMap(decodeConnected), Effect.mapError(failure));
  if (
    connected.bookingId !== booking.bookingId ||
    connected.sandboxMachineId !== booking.sandboxMachineId ||
    (operation !== undefined && connected.tool === undefined)
  )
    return yield* failure();
  return connected;
});
