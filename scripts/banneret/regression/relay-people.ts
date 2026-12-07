export interface FakeRelay {
  readonly url: string;
  readonly close: () => Promise<void>;
  readonly approve: (code: string, person: { login: string; role: "founder" }) => unknown;
  readonly removeStaff: (login: string) => void;
}

export type FakeRelayOptions = Readonly<Record<string, unknown>>;

interface RelayReply {
  readonly status: number;
  readonly body: unknown;
}

interface FixtureKey {
  readonly publicKey: string;
}

interface TestRelayClient {
  readonly send: (
    key: FixtureKey,
    method: string,
    target: string,
    options: { readonly token?: string; readonly device?: string; readonly body?: unknown },
  ) => Promise<RelayReply>;
  readonly control: (path: string, body: unknown) => Promise<unknown>;
}

interface FakeRelayModule {
  readonly startFakeRelay: (options: FakeRelayOptions) => Promise<FakeRelay>;
  readonly RelayClient: new (origin: string) => TestRelayClient;
  readonly generateMachineKey: () => FixtureKey;
  readonly keyFromSeed: (seed: Uint8Array) => FixtureKey;
}

// Resolve the fake and its dependencies from its own package.
const FAKE_RELAY = new URL("../../../packages/banneret-relay-fake/src/index.ts", import.meta.url);
export const fakeRelayModule = () => import(FAKE_RELAY.href) as Promise<FakeRelayModule>;

export async function enrolPerson(relay: FakeRelay, login: string, sandboxImage?: string) {
  const { RelayClient, generateMachineKey } = await fakeRelayModule();
  const client = new RelayClient(relay.url);
  const key = generateMachineKey();
  const deviceSuffix =
    sandboxImage === undefined ? "fixture" : key.publicKey.replace(/[^a-z0-9]/gi, "").slice(0, 12);
  const bodyOf = (reply: RelayReply) => {
    if (reply.status >= 400) {
      throw new Error(`Relay returned ${reply.status}: ${JSON.stringify(reply.body)}`);
    }
    return reply.body;
  };
  const pending = bodyOf(
    await client.send(key, "POST", "/relay/v1/enroll/start", {
      body: {
        publicKey: key.publicKey,
        machine: {
          environmentId: `env-${login}-${deviceSuffix}`,
          label: "Relay fixture",
          kind: "laptop",
          hostname: "test-host",
          os: "Linux",
          hubVersion: "0.4.2",
          policyFingerprint: null,
          sandbox: { enabled: sandboxImage !== undefined, image: sandboxImage ?? null },
        },
      },
    }),
  ) as { confirmCode: string; pairingId: string };
  relay.approve(pending.confirmCode, { login, role: "founder" });
  const { token, machineId } = bodyOf(
    await client.send(key, "POST", "/relay/v1/enroll/poll", {
      body: { pairingId: pending.pairingId },
    }),
  ) as { token: string; machineId: string };
  const send = (method: string, path: string, body?: unknown) =>
    client.send(key, method, `/relay/v1/${path}`, { token, device: machineId, body });
  const call = async (method: string, path: string, body?: unknown) =>
    bodyOf(await send(method, path, body));
  const {
    me: { id, login: confirmedLogin },
  } = (await call("GET", "capabilities")) as {
    me: { id: string; login: string };
  };
  return {
    me: { id, login: confirmedLogin },
    machineId,
    call,
    send,
    control: client.control.bind(client),
  };
}
