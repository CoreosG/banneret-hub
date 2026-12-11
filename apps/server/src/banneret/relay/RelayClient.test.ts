// @effect-diagnostics globalFetch:off - the test counts calls to a stubbed global fetch.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  isRelayApiCall,
  RELAY_BODY_SCAN_EXEMPTIONS,
  relayFetch,
  scanRelayBody,
} from "./RelayClient.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { keyFromSeed } from "./RelaySigning.ts";

const ORIGIN = "https://banneret-dev.tail1a1d69.ts.net:10000";
const key = keyFromSeed(Uint8Array.from({ length: 32 }, (_, index) => index));

describe("isRelayApiCall", () => {
  it("accepts a bare origin and a /relay/v1/ target", () => {
    expect(isRelayApiCall(ORIGIN, "/relay/v1/enroll/poll")).toBe(true);
    expect(isRelayApiCall(ORIGIN, "/relay/v1/machines?limit=100&cursor=a%2Fb")).toBe(true);
  });

  it("refuses browser paths, path tricks and origins with a path", () => {
    for (const target of [
      "/admin/hub/enroll/pr_1",
      "/relay/v1",
      "/relay/v2/capabilities",
      "//relay/v1/capabilities",
      "/relay/v1//capabilities",
      "/relay/v1/../admin/hub/enroll",
      "/relay/v1/./capabilities",
      "/relay/v1\\..\\admin",
      "/relay/v1/capabilities#x",
    ]) {
      expect(isRelayApiCall(ORIGIN, target), target).toBe(false);
    }
    expect(isRelayApiCall(`${ORIGIN}/`, "/relay/v1/capabilities")).toBe(false);
    expect(isRelayApiCall(`${ORIGIN}/admin`, "/relay/v1/capabilities")).toBe(false);
  });
});

describe("relayFetch", () => {
  it("only exempts the known identifier-only relay writes", () => {
    expect([...RELAY_BODY_SCAN_EXEMPTIONS].sort()).toEqual([
      "POST /relay/v1/enroll/poll",
      "POST /relay/v1/leases/takeover",
      "POST /relay/v1/pool/workspaces",
    ]);
  });

  it.effect("exempts fixed approval decisions and scans any added text", () =>
    Effect.gen(function* () {
      const original = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return new Response("{}");
      };
      try {
        const fingerprint = "a".repeat(64);
        const decision = { outcome: "approved", fingerprint };
        const comment = ["xox", "b-", "FAKE".repeat(4)].join("");
        const request = {
          origin: ORIGIN,
          method: "POST",
          target: `/relay/v1/approval-requests/${fingerprint}/decide`,
          nowMs: 0,
          signer: { kind: "device", key, token: "t", machineId: "m_1", counter: 1n },
        } as const;
        yield* relayFetch({ ...request, body: decision });
        for (const body of [
          { ...decision, comment },
          { ...decision, toJSON: () => ({ ...decision, note: comment }) },
        ]) {
          const refusal = yield* relayFetch({
            ...request,
            body,
            checkBody: (bytes) => scanRelayBody(builtInSecrets, bytes),
          }).pipe(Effect.flip);
          expect(refusal.code).toBe("secret_detected");
        }
        expect(calls).toBe(1);
      } finally {
        globalThis.fetch = original;
      }
    }),
  );

  it.effect("blocks a body on a new device route without a policy and scans bootstrap writes", () =>
    Effect.gen(function* () {
      const original = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return new Response("{}");
      };
      try {
        const request = {
          origin: ORIGIN,
          method: "POST",
          nowMs: 0,
          body: { text: ["xox", "b-", "FAKE".repeat(4)].join("") },
        } as const;
        const device = yield* relayFetch({
          ...request,
          target: "/relay/v1/new-route",
          signer: { kind: "device", key, token: "t", machineId: "m_1", counter: 1n },
        }).pipe(Effect.flip);
        expect(device.code).toBe("secret_patterns_unavailable");
        const bootstrap = yield* relayFetch({
          ...request,
          target: "/relay/v1/enroll/start",
          signer: { kind: "enrolment", key },
        }).pipe(Effect.flip);
        expect(bootstrap.code).toBe("secret_detected");
        expect(calls).toBe(0);
      } finally {
        globalThis.fetch = original;
      }
    }),
  );

  it.effect("caps secret pattern documents before decoding", () =>
    Effect.gen(function* () {
      const original = globalThis.fetch;
      globalThis.fetch = async () => new Response(JSON.stringify("a".repeat(128 * 1024)));
      try {
        const result = yield* relayFetch({
          origin: ORIGIN,
          method: "GET",
          target: "/relay/v1/chat/secret-patterns",
          nowMs: 0,
        }).pipe(Effect.result);
        expect(result._tag === "Failure" && result.failure.code).toBe("too_large_response");
      } finally {
        globalThis.fetch = original;
      }
    }),
  );

  it.effect("never sends a signed request outside /relay/v1", () =>
    Effect.gen(function* () {
      const original = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response("{}", { status: 200 });
      }) as typeof fetch;
      try {
        const error = yield* relayFetch({
          origin: ORIGIN,
          method: "GET",
          target: "/admin/hub/enroll/pr_1",
          signer: { kind: "device", key, token: "t", machineId: "m_1", counter: 1n },
          nowMs: 0,
        }).pipe(Effect.flip);
        expect(error.code).toBe("not_relay_api");
        expect(error.retryable).toBe(false);
        expect(calls).toBe(0);
        // The same relay, unsigned and on the API path, is sent.
        yield* relayFetch({
          origin: ORIGIN,
          method: "GET",
          target: "/relay/v1/capabilities",
          nowMs: 0,
        });
        expect(calls).toBe(1);
      } finally {
        globalThis.fetch = original;
      }
    }),
  );

  it.effect("takes retryable from the error body, and from the status when it has none", () =>
    Effect.gen(function* () {
      const original = globalThis.fetch;
      try {
        for (const [status, error, retryable] of [
          [409, { code: "capacity", retryable: true }, true],
          [503, { code: "unavailable", retryable: false }, false],
          [409, { code: "capacity" }, false],
          [429, { code: "rate_limited" }, true],
          [500, { code: "internal", retryable: "no" }, true],
        ] as const) {
          globalThis.fetch = async () => new Response(JSON.stringify({ error }), { status });
          const failure = yield* relayFetch({
            origin: ORIGIN,
            method: "GET",
            target: "/relay/v1/capabilities",
            nowMs: 0,
          }).pipe(Effect.flip);
          expect(failure.retryable, `${status} ${JSON.stringify(error)}`).toBe(retryable);
        }
      } finally {
        globalThis.fetch = original;
      }
    }),
  );
});
