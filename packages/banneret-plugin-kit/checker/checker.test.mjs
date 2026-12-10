import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";
import * as NodeAssert from "node:assert/strict";
import * as NodeOS from "node:os";
import * as NodeChildProcess from "node:child_process";
import * as NodeHttp from "node:http";
import { test } from "vite-plus/test";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { tools } from "../src/index.ts";
import { skillsServer } from "./skills-server.fixture.mjs";
import { check } from "./checks.mjs";

const manifest = {
  contractVersion: 1,
  source: "fixture",
  description: "Test fixture",
  auth: "service",
  toolPrefix: "fixture_",
  capabilities: ["skills"],
};
test("reference skills over stdio and HTTP, including broken resource hint", async (t) => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-check-"));
  t.onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  const file = NodePath.join(dir, "manifest.json");
  await NodeFSP.writeFile(file, JSON.stringify(manifest));
  const bundle = NodePath.join(dir, "checker.mjs");
  await NodeUtil.promisify(NodeChildProcess.execFile)(
    process.execPath,
    [NodePath.join(import.meta.dirname, "build.mjs"), bundle],
    { cwd: NodePath.dirname(import.meta.dirname) },
  );
  const args = [bundle, "--json", "--manifest", file];
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  const stdio = [
    ...args,
    "--",
    process.execPath,
    NodePath.join(import.meta.dirname, "skills-server.fixture.mjs"),
  ];
  NodeAssert.equal(JSON.parse((await run(process.execPath, stdio)).stdout).passed, true);
  const unversioned = NodePath.join(dir, "unversioned.json");
  await NodeFSP.writeFile(unversioned, JSON.stringify({ ...manifest, contractVersion: undefined }));
  await NodeAssert.rejects(
    run(process.execPath, [bundle, "--json", "--manifest", unversioned, "--", "unused"]),
    (error) => {
      NodeAssert.match(JSON.parse(error.stdout).checks[0].hint, /contractVersion/);
      return error.code === 1;
    },
  );
  await NodeAssert.rejects(run(process.execPath, [...stdio, "broken"]), (error) => {
    NodeAssert.match(JSON.parse(error.stdout).checks.at(-1).hint, /same text\/markdown/);
    return error.code === 1;
  });
  const http = NodeHttp.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const server = skillsServer(false);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.onTestFinished(() => http.close());
  NodeAssert.equal(
    JSON.parse(
      (
        await run(process.execPath, [
          ...args,
          "--url",
          `http://127.0.0.1:${http.address().port}/mcp`,
        ])
      ).stdout,
    ).passed,
    true,
  );
});

const card = JSON.parse(
  await NodeFSP.readFile(
    new URL("../../../docs/banneret/relay-v1/examples/task.json", import.meta.url),
    "utf8",
  ),
);
function fake(actor, state, broken) {
  const delegate = actor === "one" || broken === "anyone-delegates";
  return {
    listTools: async () => ({
      tools: Object.keys(tools)
        .filter((name) => state.delegates || name !== "tasks_release_delegated")
        .map((name) => ({ name })),
    }),
    async callTool({ name, arguments: args }) {
      const ok = (structuredContent) => ({ structuredContent });
      const note = (value) => ok({ data: JSON.stringify(value) });
      const failed = { isError: true };
      if (name === "tasks_list_boards") return ok({ boards: [{ id: "board", title: "Board" }] });
      if (name === "tasks_list_tasks") return ok({ tasks: [card] });
      if (name.startsWith("tasks_") && args.taskId !== card.task.id) return failed;
      if (name === "tasks_read")
        return ok({
          ...card,
          ...(state.holder && {
            lease: {
              holder: { id: state.holder, login: state.holder },
              state: "active",
              since: card.task.openedAt,
              lastSignalAt: card.task.openedAt,
              staleAt: card.task.openedAt,
              expiresAt: card.task.openedAt,
              claim: state.claim,
              machineLabel: state.machineLabel,
              ...(state.delegates && { releaseAllowed: delegate && state.holder !== actor }),
            },
          }),
        });
      // One result for each caller, tool and key. Without a key, every call is a new one.
      const once = (run) => {
        const id =
          args.idempotencyKey &&
          [broken === "shared-key" ? "" : actor, name, args.idempotencyKey].join(" ");
        if (id && broken !== "ignores-key" && state.results?.has(id))
          return ok(state.results.get(id));
        const result = { status: run() };
        if (id) (state.results ??= new Map()).set(id, result);
        return ok(result);
      };
      if (name === "tasks_claim") {
        return once(() => {
          if (
            !state.holder ||
            broken === "race" ||
            (broken === "replaces-claim" && state.holder === actor)
          ) {
            state.holder = actor;
            state.claim = args.idempotencyKey;
            state.machineLabel = args.machineLabel;
          }
          return state.holder === actor ? "claimed" : "conflict";
        });
      }
      if (name === "tasks_release_delegated") {
        if (!tools.tasks_release_delegated.input.safeParse(args).success) return failed;
        return once(() => {
          if (!delegate) return "refused";
          const named = state.claim === args.claim && state.holder === args.holderId;
          if (broken !== "any-claim" && !named) return "claim_changed";
          delete state.holder;
          return "released";
        });
      }
      if (name === "tasks_release") {
        // As a plugin built on the kit does: its schema decides which reasons a release may carry.
        if (!tools.tasks_release.input.safeParse(args).success) return failed;
        (state.reasons ??= new Set()).add(args.reason);
        if (args.reason === "other" && !args.note?.trim()) return failed;
        return once(() => {
          if (state.holder !== actor) return "not_holder";
          delete state.holder;
          return "released";
        });
      }
      if (name.endsWith("_propose")) {
        state.note = {
          ...args,
          trust: broken === "confirm" ? "confirmed" : "proposed",
          useCount: 0,
        };
      }
      if (!state.note) return failed;
      if (name.endsWith("_search")) return note([state.note]);
      if (name.endsWith("_use")) state.note.useCount = 1;
      if (name.endsWith("_flag"))
        state.note.trust = broken === "resolve" && args.resolve ? "confirmed" : "disputed";
      return note(state.note);
    },
  };
}
test.each([
  ["tasks", undefined],
  ["tasks", "race", "Exactly one claim"],
  ["tasks", "ignores-key", "repeated tasks_release"],
  ["tasks", "shared-key", "to its caller"],
  ["tasks", "replaces-claim", "original claim"],
  ["memory", undefined],
  ["memory", "confirm", "banneret_memory_propose"],
  ["memory", "resolve", "banneret_memory_flag"],
])("%s provider with %s defect", async (capability, broken, hint) => {
  const state = {};
  const report = await check(
    { ...manifest, toolPrefix: "", capabilities: [capability], atomicClaim: true },
    fake("one", state, broken),
    { peer: fake("two", state, broken), taskId: card.task.id },
  );
  NodeAssert.equal(report.passed, !broken, JSON.stringify(report));
  if (broken) NodeAssert.ok(report.checks.at(-1).hint.includes(hint));
});

test.each([
  [undefined],
  ["any-claim", "claim and holderId"],
  ["ignores-key", "repeated delegated release"],
  ["anyone-delegates", undefined],
])("delegated release with %s defect", async (broken, hint) => {
  const state = { delegates: true };
  const report = await check(
    { ...manifest, toolPrefix: "", capabilities: ["tasks"], atomicClaim: true },
    fake("one", state, broken),
    { peer: fake("two", state, broken), taskId: card.task.id },
  );
  const delegated = report.checks.at(-1);
  NodeAssert.match(delegated.name, /^delegated release/);
  NodeAssert.equal(delegated.status, hint ? "fail" : "pass", delegated.hint);
  if (hint) NodeAssert.ok(delegated.hint.includes(hint), delegated.hint);
});

test.each([
  ["absent", { release: {} }, "handing_over"],
  ["empty", { release: { reasons: [] } }, "other"],
  [
    "configured",
    {
      release: {
        reasons: [
          { id: "waiting_on_vendor", label: "Waiting on vendor", freeToContinueDefault: true },
        ],
      },
    },
    "waiting_on_vendor",
  ],
])(
  "tasks provider releases with the right reason when the list is %s",
  async (_, workflow, reason) => {
    const state = {};
    const report = await check(
      { ...manifest, toolPrefix: "", capabilities: ["tasks"], atomicClaim: true },
      fake("one", state),
      { peer: fake("two", state), taskId: card.task.id, workflow },
    );
    NodeAssert.equal(report.passed, true, JSON.stringify(report));
    NodeAssert.deepEqual([...state.reasons], [reason]);
  },
);

test("a deprecated contract version passes with a warning; one out of range fails", async () => {
  const memory = { ...manifest, toolPrefix: "", capabilities: ["memory"] };
  const versions = [{ version: 1, removalDate: "2027-06-30" }];
  const report = await check(memory, fake("one", {}), { versions, today: "2027-01-01" });
  NodeAssert.equal(report.passed, true, JSON.stringify(report));
  NodeAssert.match(report.warnings[0], /2027-06-30/);
  const newer = await check({ ...memory, contractVersion: 2 }, fake("one", {}));
  NodeAssert.equal(newer.passed, false);
  NodeAssert.match(newer.checks[0].hint, /version 2\..*1 to 1/);
});

test("company capabilities need their required tool names, not the optional ones", async () => {
  const listing = (names) => ({
    listTools: async () => ({ tools: names.map((name) => ({ name })) }),
  });
  const required = [
    "changes_list_for_task",
    "changes_read",
    "changes_checks",
    "changes_approval",
    "changes_approvers",
    "changes_request_review",
    "identity_list_members",
    "identity_is_member",
    "identity_second_factor",
    "repoaccess_list",
    "repoaccess_can_read",
  ].map((name) => "forge_" + name);
  const company = {
    ...manifest,
    toolPrefix: "forge_",
    capabilities: ["changes", "identity", "repoAccess"],
  };
  const report = await check(company, listing(required));
  NodeAssert.deepEqual(report.checks[0], { name: "tools/list", status: "pass" });
  NodeAssert.deepEqual(
    report.checks.slice(1).map((c) => [c.name, c.status]),
    [
      ["changes", "skip"],
      ["identity", "skip"],
      ["repoAccess", "skip"],
    ],
  );
  const short = await check(
    company,
    listing(required.filter((name) => name !== "forge_identity_second_factor")),
  );
  NodeAssert.equal(short.passed, false);
  NodeAssert.match(short.checks[0].hint, /forge_identity_second_factor/);
});

test("the bundled checker prints a profile and checks a draft", async (t) => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "banneret-profile-"));
  t.onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));
  const bundle = NodePath.join(dir, "checker.mjs");
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  await run(process.execPath, [NodePath.join(import.meta.dirname, "build.mjs"), bundle], {
    cwd: NodePath.dirname(import.meta.dirname),
  });
  const cli = async (...args) => (await run(process.execPath, [bundle, ...args])).stdout;
  const file = NodePath.join(dir, "profile.json");

  NodeAssert.ok(JSON.parse(await cli("--print-profile", "schema")).properties.instructions);
  for (const id of ["codex", "someAcpAgent"]) {
    await NodeFSP.writeFile(file, await cli("--print-profile", id));
    NodeAssert.equal(JSON.parse(await cli("--profile", file, "--json")).passed, true);
  }

  const broken = JSON.parse(await cli("--print-profile", "codex"));
  delete broken.memory.learns.from;
  await NodeFSP.writeFile(file, JSON.stringify(broken));
  await NodeAssert.rejects(cli("--profile", file), (error) => {
    NodeAssert.equal(error.code, 1);
    NodeAssert.match(error.stdout, /FAIL shape .*memory\.learns\.from: /s);
    return true;
  });
});
