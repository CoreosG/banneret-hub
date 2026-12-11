// Company personas against the fake relay, for browser tests and the server's desk tests. Signing
// keys stay in the test runner. The Hub's persona desk (apps/server) runs here unchanged.
import * as Effect from "effect/Effect";
import {
  startFakeRelay,
  RelayClient,
  generateMachineKey,
} from "../../packages/banneret-relay-fake/src/index.ts";
import { makePersonaDesk } from "../../apps/server/src/banneret/relay/Personas.ts";

export const PERSONA_ID = "release-guide";
const OPERATOR = {
  name: "Persona operator",
  forOutside: false,
  permissions: Object.fromEntries(
    ["manage", "assume", "use", "approve", "reports"].map((name) => ["persona." + name, true]),
  ),
};
const config = {
  name: "Release guide",
  models: [{ provider: "codex", id: "release-model" }],
  repositories: ["github.com/example-org/example-app"],
  requestPolicies: [],
  bufferWhileHeld: false,
  showUsage: false,
  delegatePermissions: {},
};
const bundle = (instructions, settings = {}) => ({ instructions, skills: [], tools: [], settings });

async function enrol(relay, login, role, { usage, saved, toolCalls, network, dutyLoop } = {}) {
  const client = new RelayClient(relay.url);
  const key = generateMachineKey();
  const start = await client.send(key, "POST", "/relay/v1/enroll/start", {
    body: {
      publicKey: key.publicKey,
      machine: {
        environmentId: "env_" + login,
        label: "Test laptop",
        kind: "laptop",
        hostname: "test-host",
        os: "Linux",
        hubVersion: "0.4.2",
        policyFingerprint: null,
        sandbox: { enabled: false, image: null },
      },
    },
  });
  relay.approve(start.body.confirmCode, { login, admission: "member", role });
  const approved = await client.send(key, "POST", "/relay/v1/enroll/poll", {
    body: { pairingId: start.body.pairingId },
  });
  const send = (method, path, body) =>
    client.send(key, method, path, {
      token: approved.body.token,
      device: approved.body.machineId,
      body,
    });
  const call = async (method, path, body) => {
    const reply = await send(method, "/relay/v1/" + path, body);
    if (reply.status >= 400)
      throw Object.assign(new Error(reply.body.error.message), { code: reply.body.error.code });
    return reply.body;
  };
  const relayError = (reply) => ({ status: reply.status, code: reply.body?.error?.code ?? "" });
  // `network` cuts the desk off: `down` sends nothing, `losesReplies` sends and hears nothing back.
  const unreachable = Effect.fail({ status: 0, code: "network" });
  const port = (method, path, body) =>
    Effect.suspend(() =>
      network?.down
        ? unreachable
        : Effect.flatMap(
            Effect.promise(() => send(method, path, body)),
            (reply) => {
              if (network?.losesReplies) return unreachable;
              return reply.status >= 400 ? Effect.fail(relayError(reply)) : Effect.succeed(reply);
            },
          ),
    );
  const capabilities = await call("GET", "capabilities");
  /** The Hub as it starts: a desk with nothing in memory. */
  const restart = () => {
    const desk = makePersonaDesk({
      get: (path) => port("GET", path),
      post: (personaId, command) => port("POST", "/relay/v1/personas/" + personaId, command),
      ...(usage && { usage }),
      ...(saved && { saved }),
      ...(dutyLoop && { dutyLoop }),
      ...(toolCalls && { toolCalls }),
    });
    desk.capabilities(capabilities);
    return { desk, run: (action) => Effect.runPromise(desk.run(action)) };
  };
  return { login, me: capabilities.me, call, ...restart(), restart };
}

/**
 * A company with one approved persona and one still waiting for a bundle. `ada` is the Hub's
 * person (persona operator unless `viewOnly`), `kim` another operator, `ria` a staff requester.
 */
export async function startPersonaCompany(options = {}) {
  const relay = await startFakeRelay({
    autoApprove: false,
    chat: true,
    personas: {
      dutyTimeoutSeconds: options.dutyTimeoutSeconds ?? 3600,
      ...(options.lateToolCalls === false && { lateToolCalls: false }),
      ...(options.dutyRunsOn === false && { dutyRunsOn: false }),
      ...(options.clock && { clock: options.clock }),
    },
  });
  try {
    const admin = await enrol(relay, "admin", "founder");
    await admin.call("PUT", "roles/persona_operator", OPERATOR);
    const role = options.viewOnly ? "staff" : "persona_operator";
    const ada = await enrol(relay, "ada", role, options);
    const kim = await enrol(relay, "kim", "persona_operator");
    const ria = await enrol(relay, "ria", "staff");
    const command = (who, body) => who.call("POST", "personas/" + PERSONA_ID, body);
    const approve = async (instructions, settings) => {
      const { bundleHash } = await command(kim, {
        op: "put_bundle",
        bundle: bundle(instructions, settings),
      });
      await command(kim, { op: "approve_bundle", bundleHash });
    };
    if (!options.empty) {
      await command(kim, { op: "configure", config });
      await approve("Review release notes.");
      await kim.call("POST", "personas/knowledge-steward", {
        op: "configure",
        config: { ...config, name: "Knowledge steward" },
      });
    }
    const people = { ada, kim, ria };
    return {
      relay,
      people,
      config,
      approve,
      /** A request from ria that waits for a human approval. */
      request: async (text) =>
        (
          await command(ria, {
            op: "request",
            request: { kind: "request", requestType: "release-review", text },
          })
        ).request,
      close: () => relay.close(),
    };
  } catch (error) {
    await relay.close();
    throw error;
  }
}

let company;
/** The browser command: `start`, `stop`, `<person>` (a Hub action), `request`, `approve`. */
export async function command(operation, arg) {
  if (operation === "start") {
    await company?.close();
    company = await startPersonaCompany(arg ?? {});
    return company.people.ada.me;
  }
  if (operation === "stop") {
    await company?.close();
    company = undefined;
    return null;
  }
  if (!company) throw new Error("Start the persona company first.");
  if (operation === "request") return company.request(arg);
  if (operation === "approve") return company.approve(arg);
  const person = company.people[operation];
  if (!person) throw new Error("Unknown persona browser command: " + operation);
  return person.run(arg);
}
