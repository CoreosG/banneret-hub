// @effect-diagnostics globalFetch:off globalFetchInEffect:off - one bounded fetch per relay call; redirects, size and time are capped here.
import {
  ApprovalDecisionInput,
  CAPABILITIES_PATH,
  type CapabilitiesStamp,
  type CapabilitiesTrust,
  CHAT_SECRET_NOTICE,
  CHAT_SECRET_PATTERNS_NOTICE,
  LEASE_TAKEOVER_PATH,
  SECRET_DETECTED,
  SECRET_PATTERNS_UNAVAILABLE,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { builtInSecrets, type SecretScanner } from "../safety/secretScan.ts";
import { verifyCapabilitiesResponse } from "./CapabilitiesSignature.ts";
import { type MachineKey, rfc3339, sign } from "./RelaySigning.ts";

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_SECRET_PATTERN_BYTES = 128 * 1024;

/**
 * Any relay call that did not answer 2xx (or 304). `status` 0 means no HTTP answer at all; `code`
 * is the relay's error code, or `network`, `timeout`, `redirect`, `too_large_response`, `bad_response`.
 */
export class RelayCallError extends Schema.TaggedError<RelayCallError>()("RelayCallError", {
  status: Schema.Number,
  code: Schema.String,
  message: Schema.String,
  retryable: Schema.Boolean,
  retryAfterMs: Schema.optional(Schema.Number),
  details: Schema.optional(Schema.Unknown),
  /** The relay said why, so `message` is its own wording rather than ours. */
  relayExplained: Schema.optional(Schema.Boolean),
}) {}

export const invalidCapabilities = () =>
  new RelayCallError({
    status: 0,
    code: "invalid_capabilities",
    message: "Could not verify the relay's settings.",
    retryable: true,
  });

export const secretRefusal = () =>
  new RelayCallError({
    status: 400,
    code: SECRET_DETECTED,
    message: CHAT_SECRET_NOTICE,
    retryable: false,
  });

export const secretPatternsUnavailable = () =>
  new RelayCallError({
    status: 0,
    code: SECRET_PATTERNS_UNAVAILABLE,
    message: CHAT_SECRET_PATTERNS_NOTICE,
    retryable: false,
  });

export const RELAY_BODY_SCAN_EXEMPTIONS: ReadonlySet<string> = new Set([
  "POST /relay/v1/enroll/poll", // The relay issued the pairing ID.
  "POST /relay/v1/pool/workspaces", // The only field is the selected host's ID.
  `POST ${LEASE_TAKEOVER_PATH}`, // Tracker coordinates and a request ID identify the lease.
]);

const approvalDecisionRoute = /^POST \/relay\/v1\/approval-requests\/[a-f0-9]{64}\/decide$/;
const isApprovalDecision = Schema.is(ApprovalDecisionInput);

export function relayBodyNeedsScan(
  method: string,
  target: string,
  body: unknown,
  wireBytes?: Uint8Array,
): boolean {
  const route = `${method} ${target}`;
  if (body === undefined || RELAY_BODY_SCAN_EXEMPTIONS.has(route)) return false;
  if (!approvalDecisionRoute.test(route)) return true;
  const decision = wireBytes === undefined ? body : parseJson(wireBytes);
  // Approval decisions are exempt only when they contain the fixed outcome and fingerprint.
  return !isApprovalDecision(decision) || Object.keys(decision).length !== 2;
}

export function scanRelayBody(scanner: SecretScanner, bytes: Uint8Array) {
  const json = new TextDecoder().decode(bytes);
  // Match wire JSON and decoded values for patterns that depend on whitespace or anchors.
  if (scanner.has(json) || scanner.has(JSON.parse(json))) return secretRefusal();
}

export type CapabilitiesProof =
  | { readonly mode: "unpinned" }
  | {
      readonly mode: "pinned";
      readonly trust: CapabilitiesTrust;
      readonly previous: CapabilitiesStamp | undefined;
    };

export const isCapabilitiesTarget = (target: string) =>
  target.split("?", 1)[0] === CAPABILITIES_PATH;

export interface RelayReply {
  readonly status: number;
  readonly etag: string | undefined;
  readonly body: unknown;
  readonly capabilitiesStamp?: CapabilitiesStamp;
  /** Set when a rotation record moved this verified answer to the relay's next signing key. */
  readonly capabilitiesNextKey?: string;
  /** The exact body bytes, for content-addressed snapshot files. */
  readonly bytes: Uint8Array;
}

export type RelaySigner =
  /** Enrolment calls: no token or device, counter 0, signed with the pairing's key. */
  | { readonly kind: "enrolment"; readonly key: MachineKey }
  | {
      readonly kind: "device";
      readonly key: MachineKey;
      readonly token: string;
      readonly machineId: string;
      readonly counter: bigint;
    };

const isRelayCallError = Schema.is(RelayCallError);

export interface RelayRequest {
  readonly origin: string;
  readonly method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
  /** Path and query exactly as sent and signed. */
  readonly target: string;
  readonly body?: unknown;
  readonly checkBody?: (body: Uint8Array) => RelayCallError | undefined;
  readonly signer?: RelaySigner;
  /**
   * Required on a device-signed capabilities read. Unpinned enrolments rely on HTTPS, as before relays
   * signed; pinned ones verify every 200 and 304 against the pinned key and last accepted stamp.
   */
  readonly capabilities?: CapabilitiesProof;
  readonly relayLogin?: string;
  readonly ifNoneMatch?: string;
  /** Snapshot files may be larger than other answers. */
  readonly maxResponseBytes?: number;
  readonly nowMs: number;
}

const jsonBytes = (value: unknown): Uint8Array => Buffer.from(JSON.stringify(value), "utf8");

const network = (message: string) =>
  new RelayCallError({ status: 0, code: "network", message, retryable: true });

export async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const retryAfterMs = (header: string | null, nowMs: number): number | undefined => {
  const value = header?.trim();
  if (!value) return undefined;
  const delay = Number(value) * 1000;
  if (Number.isFinite(delay)) return delay >= 0 ? delay : undefined;
  const at = DateTime.make(value);
  return Option.isSome(at) ? Math.max(0, DateTime.toEpochMillis(at.value) - nowMs) : undefined;
};

const parseJson = (bytes: Uint8Array): unknown => {
  if (bytes.byteLength === 0) return null;
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return undefined;
  }
};

const errorFields = (body: unknown) => {
  const error =
    typeof body === "object" && body !== null && "error" in body
      ? (body as { error: unknown }).error
      : undefined;
  if (typeof error !== "object" || error === null) return {};
  const fields = error as Record<string, unknown>;
  return {
    code: typeof fields.code === "string" ? fields.code : undefined,
    message: typeof fields.message === "string" ? fields.message.slice(0, 500) : undefined,
    retryable: typeof fields.retryable === "boolean" ? fields.retryable : undefined,
    details: fields.details,
  };
};

/**
 * Signed calls go only to the relay API: a bare origin and a `/relay/v1/` target with no `//`,
 * `.` or `..` segment, backslash or fragment. The relay refuses signing headers on any other path
 * (its browser pages), so a signed call there could only ever fail, and a token must not leave.
 */
export function isRelayApiCall(origin: string, target: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin || !target.startsWith("/relay/v1/")) return false;
  const path = target.split("?", 1)[0]!;
  return !target.includes("#") && !/\/\/|\\|(^|\/)\.\.?(\/|$)/.test(path);
}

export const notRelayApiError = () =>
  new RelayCallError({
    status: 0,
    code: "not_relay_api",
    message: "Banneret Hub signs only relay API calls under /relay/v1.",
    retryable: false,
  });

/** One relay call: no redirects, 10 s, a 1 MiB response at most unless the caller allows more. */
export const relayFetch = Effect.fn("BanneretRelay.fetch")(function* (request: RelayRequest) {
  if (request.signer !== undefined && !isRelayApiCall(request.origin, request.target)) {
    return yield* notRelayApiError();
  }
  const bodyBytes = request.body === undefined ? new Uint8Array() : jsonBytes(request.body);
  const scanBody = relayBodyNeedsScan(request.method, request.target, request.body, bodyBytes);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (request.body !== undefined) headers["Content-Type"] = "application/json";
  if (request.ifNoneMatch !== undefined) headers["If-None-Match"] = request.ifNoneMatch;
  if (request.signer !== undefined) {
    const counter = request.signer.kind === "device" ? request.signer.counter.toString() : "0";
    const device = request.signer.kind === "device" ? request.signer.machineId : "";
    const sentAt = rfc3339(request.nowMs);
    headers["X-Banneret-Counter"] = counter;
    headers["X-Banneret-Sent-At"] = sentAt;
    headers["X-Banneret-Signature"] = sign(request.signer.key, {
      method: request.method,
      target: request.target,
      device,
      counter,
      sentAt,
      body: bodyBytes,
    });
    if (request.signer.kind === "device") {
      headers.Authorization = `Bearer ${request.signer.token}`;
      headers["X-Banneret-Device"] = device;
    }
  }

  const maxBytes =
    request.target === "/relay/v1/chat/secret-patterns"
      ? MAX_SECRET_PATTERN_BYTES
      : (request.maxResponseBytes ?? MAX_RESPONSE_BYTES);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const { response, bytes } = yield* Effect.tryPromise({
    try: async (signal) => {
      if (scanBody) {
        const check = request.checkBody;
        const refusal = check
          ? check(bodyBytes)
          : request.signer?.kind === "device"
            ? secretPatternsUnavailable()
            : scanRelayBody(builtInSecrets, bodyBytes);
        if (refusal) throw refusal;
      }
      const response = await fetch(`${request.origin}${request.target}`, {
        method: request.method,
        headers,
        ...(request.body === undefined ? {} : { body: bodyBytes }),
        // A relay that redirects is refused, never followed: the next hop would get the token.
        redirect: "manual",
        ...(request.target === CAPABILITIES_PATH && { cache: "no-store" }),
        signal: AbortSignal.any([signal, timeout]),
      });
      return {
        response,
        bytes: await readCapped(response, maxBytes),
      };
    },
    catch: (error) => {
      if (isRelayCallError(error)) return error;
      return timeout.aborted
        ? new RelayCallError({
            status: 0,
            code: "timeout",
            message: "The relay did not reply in time.",
            retryable: true,
          })
        : network("The relay could not be reached.");
    },
  });

  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    return yield* new RelayCallError({
      status: response.status,
      code: "redirect",
      message: "The relay answered with a redirect, which Banneret Hub does not follow.",
      retryable: false,
    });
  }
  if (bytes === null) {
    return yield* new RelayCallError({
      status: response.status,
      code: "too_large_response",
      message: "The relay's answer was too large.",
      retryable: false,
    });
  }
  const success = response.status >= 200 && response.status < 300;
  let proven: Pick<RelayReply, "capabilitiesStamp" | "capabilitiesNextKey"> = {};
  if (
    (success || response.status === 304) &&
    request.signer?.kind === "device" &&
    isCapabilitiesTarget(request.target) &&
    request.capabilities?.mode !== "unpinned"
  ) {
    if (!request.capabilities) return yield* invalidCapabilities();
    const verified = verifyCapabilitiesResponse({
      trust: request.capabilities.trust,
      previous: request.capabilities.previous,
      origin: request.origin,
      device: request.signer.machineId,
      requestSignature: headers["X-Banneret-Signature"]!,
      ifNoneMatch: request.ifNoneMatch?.trim() ?? "",
      response,
      bytes,
      nowMs: yield* Clock.currentTimeMillis,
    });
    if (!verified) return yield* invalidCapabilities();
    proven = {
      capabilitiesStamp: verified.stamp,
      ...(verified.nextPublicKey && { capabilitiesNextKey: verified.nextPublicKey }),
    };
  }
  const body = parseJson(bytes);
  if (success) {
    if (body === undefined) {
      return yield* new RelayCallError({
        status: response.status,
        code: "bad_response",
        message: "The relay's answer was not valid JSON.",
        retryable: true,
      });
    }
    return {
      status: response.status,
      etag: response.headers.get("etag") ?? undefined,
      ...proven,
      body,
      bytes,
    };
  }
  if (response.status === 304) {
    return {
      status: 304,
      etag: response.headers.get("etag") ?? undefined,
      ...proven,
      body: null,
      bytes: new Uint8Array(),
    };
  }
  const fields = errorFields(body);
  const status = response.status;
  if (status === 400 && fields.code === SECRET_DETECTED) return yield* secretRefusal();
  // The relay says whether to try again. A reply without that is judged by its HTTP status.
  const retryable = fields.retryable ?? (status === 429 || status >= 500);
  const retryAfter = retryAfterMs(
    response.headers.get("retry-after"),
    yield* Clock.currentTimeMillis,
  );
  const message = fields.message ?? `The relay answered ${status}.`;
  const details = fields.details;
  const login =
    request.relayLogin ??
    (typeof details === "object" &&
    details !== null &&
    "login" in details &&
    typeof details.login === "string"
      ? details.login
      : "Not available");
  return yield* new RelayCallError({
    status,
    code: fields.code ?? `http_${status}`,
    message: status === 401 || status === 403 ? `${message} Relay account: ${login}.` : message,
    retryable,
    ...(retryAfter === undefined ? {} : { retryAfterMs: retryAfter }),
    ...(fields.details === undefined ? {} : { details: fields.details }),
    ...(fields.message?.trim() ? { relayExplained: true } : {}),
  });
});
