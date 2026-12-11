import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { providerGuardNotice } from "./providerGuardNotice.logic";

const provider = (driver: string) => ({
  instanceId: ProviderInstanceId.make(driver),
  driverKind: ProviderDriverKind.make(driver),
  displayName: driver,
});
const session = (driver: string, enforcement: "native" | "client-boundary") =>
  ({
    providerInstanceId: ProviderInstanceId.make(driver),
    capabilities: { runtimePolicy: { enforcement } },
  }) as Parameters<typeof providerGuardNotice>[2][number];

describe("providerGuardNotice", () => {
  const antigravity = provider("antigravity");
  const boundary = session("antigravity", "client-boundary");

  it("names a provider whose session cannot hold the Hub's policy", () => {
    expect(providerGuardNotice(true, antigravity, [boundary])).toBe(
      "Antigravity uses its own permission prompts here. Hub guards apply only when it asks.",
    );
  });

  it("says nothing when the provider's latest session enforces the policy", () => {
    expect(
      providerGuardNotice(true, provider("opencode"), [session("opencode", "native"), boundary]),
    ).toBeNull();
    expect(
      providerGuardNotice(true, antigravity, [boundary, session("antigravity", "native")]),
    ).toBeNull();
  });

  it("says nothing outside a company thread, before a session, or without an integration", () => {
    expect(providerGuardNotice(false, antigravity, [boundary])).toBeNull();
    expect(providerGuardNotice(true, antigravity, [])).toBeNull();
    expect(
      providerGuardNotice(true, provider("pi"), [session("pi", "client-boundary")]),
    ).toBeNull();
  });
});
