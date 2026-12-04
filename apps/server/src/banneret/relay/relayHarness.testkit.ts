// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - a real HTTP relay (the fake) behind a recording forwarder.
import * as NodeZlib from "node:zlib";
import * as NodeHttp from "node:http";

import { type FakeRelay, startFakeRelay } from "@t3tools/banneret-relay-fake";
import {
  CAPABILITIES_EXPIRES,
  CAPABILITIES_PATH,
  CAPABILITIES_REVISION,
  CAPABILITIES_SIGNATURE,
  CAPABILITIES_TTL_SECONDS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  /** The status the client got, once the answer is sent. */
  status?: number;
}

export interface Interception {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

/**
 * Sits in front of the fake and records every request. It can be closed and reopened on the same
 * port (the fake itself always restarts empty), answer a request itself, or rewrite an answer.
 */
export interface Forwarder {
  readonly origin: string;
  readonly requests: Recorded[];
  intercept: ((request: Recorded) => Interception | Promise<Interception> | undefined) | undefined;
  rewrite: ((request: Recorded, body: string) => string) | undefined;
  rewriteSignedCapabilities: ((body: string) => string) | undefined;
  /** Answers as a relay from before signing: no pin in approved polls, no capability proofs. */
  unsigned: boolean;
  /** After the relay has answered: true loses the answer (the client's connection is cut). */
  drop: ((request: Recorded, body: string) => boolean) | undefined;
  readonly close: () => Promise<void>;
  readonly reopen: () => Promise<void>;
}

export function signedCapability(
  fake: FakeRelay,
  request: Recorded,
  body: string,
  options: {
    memberId: string;
    etag: string;
    revision: number;
    expires?: number;
    status?: 200 | 304;
    requestSignature?: string;
  },
): Interception {
  const status = options.status ?? 200;
  return {
    status,
    body,
    headers: fake.signCapabilities(
      {
        origin: `http://${request.headers.host}`,
        device: String(request.headers["x-banneret-device"]),
        memberId: options.memberId,
        requestSignature:
          options.requestSignature ?? String(request.headers["x-banneret-signature"]),
        ifNoneMatch: String(request.headers["if-none-match"] ?? ""),
        status,
        etag: options.etag,
        revision: String(options.revision),
        expires: String(
          options.expires ?? Math.floor(Date.now() / 1000) + CAPABILITIES_TTL_SECONDS,
        ),
      },
      Buffer.from(body),
    ),
  };
}

const startForwarder = async (fake: FakeRelay): Promise<Forwarder> => {
  const targetUrl = new URL(fake.url);
  const forwarder: Forwarder = {
    origin: "",
    requests: [],
    intercept: undefined,
    rewrite: undefined,
    rewriteSignedCapabilities: undefined,
    unsigned: false,
    drop: undefined,
    close: async () => undefined,
    reopen: async () => undefined,
  };
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const recorded: Recorded = {
        method: request.method ?? "GET",
        url: request.url ?? "/",
        body: Buffer.concat(chunks).toString("utf8"),
        headers: request.headers,
      };
      forwarder.requests.push(recorded);
      const intercepted = await forwarder.intercept?.(recorded);
      if (intercepted !== undefined) {
        recorded.status = intercepted.status;
        response.writeHead(intercepted.status, {
          "content-type": "application/json",
          ...intercepted.headers,
        });
        response.end(intercepted.body ?? "");
        return;
      }
      const upstream = NodeHttp.request(
        {
          host: targetUrl.hostname,
          port: targetUrl.port,
          method: recorded.method,
          path: recorded.url,
          // The Host header passes through: the fake builds browserUrl from it.
          headers: request.headers,
        },
        (reply) => {
          // An event stream passes through as it arrives; it never ends on its own.
          if (String(reply.headers["content-type"] ?? "").startsWith("text/event-stream")) {
            response.writeHead(reply.statusCode ?? 502, reply.headers);
            reply.pipe(response);
            response.on("close", () => reply.destroy());
            return;
          }
          const replyChunks: Buffer[] = [];
          reply.on("data", (chunk: Buffer) => replyChunks.push(chunk));
          reply.on("end", () => {
            const bytes = Buffer.concat(replyChunks);
            const gzip = reply.headers["content-encoding"] === "gzip";
            const text = (gzip ? NodeZlib.gunzipSync(bytes) : bytes).toString("utf8");
            if (forwarder.drop?.(recorded, text) === true) {
              recorded.status = 0;
              response.destroy();
              return;
            }
            const headers = { ...reply.headers };
            const path = recorded.url.split("?", 1)[0];
            if (forwarder.unsigned && path === CAPABILITIES_PATH) {
              for (const name of [
                CAPABILITIES_REVISION,
                CAPABILITIES_EXPIRES,
                CAPABILITIES_SIGNATURE,
              ])
                delete headers[name.toLowerCase()];
            }
            const unsigned =
              forwarder.unsigned &&
              reply.statusCode === 200 &&
              (path === "/relay/v1/enroll/poll" || path === CAPABILITIES_PATH)
                ? JSON.stringify(
                    ((body) => {
                      delete body.memberId;
                      delete body.capabilitiesPublicKey;
                      if (body.me) delete body.me.machineId;
                      return body;
                    })(JSON.parse(text)),
                  )
                : text;
            const rewritten =
              reply.statusCode === 200 &&
              recorded.url === CAPABILITIES_PATH &&
              recorded.headers.authorization &&
              forwarder.rewriteSignedCapabilities
                ? forwarder.rewriteSignedCapabilities(unsigned)
                : unsigned;
            const edited = forwarder.rewrite?.(recorded, rewritten) ?? rewritten;
            if (rewritten !== unsigned) {
              const signed = signedCapability(fake, recorded, rewritten, {
                memberId: JSON.parse(text).me.id,
                etag: String(headers.etag),
                revision: Number(headers[CAPABILITIES_REVISION.toLowerCase()]),
                expires: Number(headers[CAPABILITIES_EXPIRES.toLowerCase()]),
              }).headers;
              for (const [name, value] of Object.entries(signed ?? {}))
                headers[name.toLowerCase()] = value;
            }
            delete headers["content-length"];
            delete headers["transfer-encoding"];
            recorded.status = reply.statusCode ?? 502;
            response.writeHead(reply.statusCode ?? 502, headers);
            response.end(edited === text ? bytes : gzip ? NodeZlib.gzipSync(edited) : edited);
          });
        },
      );
      upstream.on("error", () => {
        response.writeHead(502);
        response.end();
      });
      upstream.end(Buffer.concat(chunks));
    });
  });
  const listen = (port: number) =>
    new Promise<number>((resolve) => {
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address !== null ? address.port : 0);
      });
    });
  const port = await listen(0);
  return Object.assign(forwarder, {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
    reopen: async () => {
      await listen(port);
    },
  });
};

/**
 * The relay of the innermost `withFake` that started last. Most tests use one relay, and their
 * helpers read its origin here; tests with two relays pass each origin explicitly.
 */
export const focus = { origin: "" };

export const withFake = <A, E, R>(
  body: (fake: FakeRelay, relay: Forwarder) => Effect.Effect<A, E, R>,
  options: Parameters<typeof startFakeRelay>[0] = {},
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const fake = await startFakeRelay({
        port: 0,
        autoApprove: false,
        retryAfterMs: 20,
        ...options,
      });
      const relay = await startForwarder(fake);
      return { fake, relay };
    }),
    ({ fake, relay }) => Effect.promise(() => Promise.all([relay.close(), fake.close()])),
  ).pipe(
    Effect.flatMap(({ fake, relay }) => {
      focus.origin = relay.origin;
      return body(fake, relay);
    }),
    Effect.scoped,
  );
