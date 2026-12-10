// Relay-issued source tokens: the routes a Hub calls and what a source's server learns from a token.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { RelayClient } from "./client.ts";
import { type FakeRelay, startFakeRelay } from "./fake.ts";
import { generateMachineKey } from "./signing.ts";
import { loadSpec } from "./spec.ts";

const spec = loadSpec();
const source = (id: string, auth: { kind: "bearer_per_person"; issuer?: "relay" }) => ({
  id,
  title: "Example server",
  url: `https://${id}.example.test/mcp`,
  provides: ["search" as const],
  auth,
});
const sources = [
  source("issued", { kind: "bearer_per_person", issuer: "relay" }),
  source("pasted", { kind: "bearer_per_person" }),
];

const relays: FakeRelay[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

const joined = async (admission: "member" | "outside" = "member") => {
  const relay = await startFakeRelay({ autoApprove: false, sources });
  relays.push(relay);
  const client = new RelayClient(relay.url);
  const key = generateMachineKey();
  const started = (
    await client.send(key, "POST", "/relay/v1/enroll/start", {
      body: {
        publicKey: key.publicKey,
        machine: {
          environmentId: "env_source_tokens",
          label: "Source token test",
          kind: "server",
          hostname: "test-host",
          os: "Ubuntu 24.04",
          hubVersion: "0.4.2",
          policyFingerprint: null,
          sandbox: { enabled: false, image: null },
        },
      },
    })
  ).body as { pairingId: string; confirmCode: string };
  relay.approve(started.confirmCode, {
    login: "member-a",
    admission,
    role: admission === "outside" ? "outside" : "founder",
  });
  const approved = (
    await client.send(key, "POST", "/relay/v1/enroll/poll", {
      body: { pairingId: started.pairingId },
    })
  ).body as { token: string; machineId: string };
  const call = (method: "POST" | "DELETE", sourceId: string, body: unknown = {}) =>
    client.send(key, method, `/relay/v1/sources/${sourceId}/token`, {
      token: approved.token,
      device: approved.machineId,
      ...(method === "POST" ? { body } : {}),
    });
  return { relay, call };
};

describe("relay-issued source tokens", () => {
  it("issues one live token for each source and machine, and revokes it", async () => {
    // Only the date is fixed, so the 30 days can be read exactly.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
    const { relay, call } = await joined();
    const first = await call("POST", "issued");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(spec.check("SourceToken", first.body)).toBeNull();
    const { token, expiresAt } = first.body as { token: string; expiresAt: string };
    expect(Date.parse(expiresAt)).toBe(Date.parse("2026-01-31T00:00:00Z"));
    const seen = relay.introspectSource("issued", token);
    expect(seen).toMatchObject({ active: true, login: "member-a" });
    expect(spec.check("SourceIntrospection", seen)).toBeNull();
    // It is a token for that source only.
    expect(relay.introspectSource("pasted", token)).toEqual({ active: false });

    const next = (await call("POST", "issued")).body as { token: string };
    expect(next.token).not.toBe(token);
    expect(relay.introspectSource("issued", token)).toEqual({ active: false });
    expect(relay.introspectSource("issued", next.token)).toMatchObject({ active: true });

    expect((await call("DELETE", "issued")).status).toBe(204);
    expect(relay.introspectSource("issued", next.token)).toEqual({ active: false });
    // Also when there is none.
    expect((await call("DELETE", "issued")).status).toBe(204);
  });

  it("takes no other body than {}", async () => {
    const { call } = await joined();
    for (const body of [{ days: 90 }, [], null, "", 1]) {
      const reply = await call("POST", "issued", body);
      expect(reply.status, JSON.stringify(body)).toBe(400);
      expect(reply.body).toMatchObject({ error: { code: "malformed" } });
    }
  });

  it("ends a token with the person's access", async () => {
    const { relay, call } = await joined();
    const { token } = (await call("POST", "issued")).body as { token: string };
    relay.removeStaff("member-a");
    expect(relay.introspectSource("issued", token)).toEqual({ active: false });
  });

  it("issues nothing for an unknown source or one whose token a person pastes", async () => {
    const { call } = await joined();
    for (const sourceId of ["pasted", "unknown"]) {
      const reply = await call("POST", sourceId);
      expect(reply.status).toBe(404);
      expect(reply.body).toMatchObject({ error: { code: "not_found" } });
    }
  });

  it("refuses an outside collaborator", async () => {
    const { call } = await joined("outside");
    const reply = await call("POST", "issued");
    expect(reply.status).toBe(403);
    expect(reply.body).toMatchObject({ error: { code: "forbidden" } });
  });

  it("takes `issuer` only with a bearer sign-in", async () => {
    await expect(
      startFakeRelay({
        sources: [{ ...sources[0]!, auth: { kind: "oauth", issuer: "relay" } as never }],
      }),
    ).rejects.toThrow();
  });
});
