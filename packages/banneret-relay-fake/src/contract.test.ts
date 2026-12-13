// oxlint-disable effecttsgo/node-builtin-import -- reads the canonical README and signs with node:crypto.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { offeredReleaseReasons, type PoolConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { keyFromSeed, signingInput, verify } from "./signing.ts";
import { checkStagePlan } from "./stage-plan.ts";
import {
  exampleSchemas,
  invalidExampleSchema,
  listExamples,
  loadSpec,
  readExample,
  readOpenApi,
  specDirectory,
} from "./spec.ts";

// The canonical contract itself: schemas, examples and signing vectors. No relay needed.
const spec = loadSpec();

const vectorSeed = Uint8Array.from({ length: 32 }, (_, index) => index);

// The README's test vector table: | `"<signing input as a JSON string>"` | `<signature>` |
const readmeVectors = NodeFS.readFileSync(`${specDirectory}README.md`, "utf8")
  .split("\n")
  .flatMap((line) => {
    const match = /^\| `("relay\/v1.*")` \| `([A-Za-z0-9+/]{86}==)` \|$/.exec(line);
    return match?.[1] && match[2]
      ? [{ input: JSON.parse(match[1]) as string, signature: match[2] }]
      : [];
  });

it("accepts named pool sizes and requires both host switches", () => {
  const size = { cpu: 4, memory: "8G", disk: "20G" };
  expect(spec.check("PoolSizes", { gpu: size })).toBeNull();
  expect(spec.check("PoolSlots", { gpu: 2 })).toBeNull();
  expect(spec.check("PoolSlots", { gpu: -1 })).not.toBeNull();
  expect(spec.check("PoolNextRequest", { size: "gpu" })).toBeNull();

  const { limits } = readExample("pool-facts.json") as { limits: Record<string, unknown> };
  expect(spec.check("PoolHostLimits", { ...limits, level: "staff" })).not.toBeNull();
  expect(spec.check("PoolHostLimits", { ...limits, showNames: true })).not.toBeNull();
  const { workspaces: _workspaces, ...withoutSwitch } = limits;
  expect(spec.check("PoolHostLimits", withoutSwitch)).not.toBeNull();
});

it("rejects zero CPU from effective sandbox sizes", () => {
  const size = { cpu: 0, memory: "8G", disk: "20G" };
  const facts = readExample("pool-facts.json") as { limits: object; sizes: object };
  const { warnings } = readExample("pool-config.json") as { warnings: object };
  expect(spec.check("PoolHostFacts", { ...facts, sizes: { gpu: size } })).toBeNull();
  expect(
    spec.check("PoolLimitsPolicy", { limits: facts.limits, warnings, sizes: { gpu: size } }),
  ).not.toBeNull();
  expect(
    spec.check("PoolLimitsPolicy", {
      limits: facts.limits,
      warnings,
      sizes: { gpu: { ...size, cpu: 1 } },
    }),
  ).toBeNull();
});

it("rejects owner booking data in host acknowledgement responses", () => {
  const api = readOpenApi() as {
    paths: Record<
      string,
      {
        post: {
          responses: Record<
            string,
            {
              content: { "application/json": { schema: { $ref: string } } };
            }
          >;
        };
      }
    >;
  };
  const schema =
    api.paths["/pool/sandboxes/{id}/state"]!.post.responses["200"]!.content[
      "application/json"
    ].schema.$ref.split("/").at(-1)!;
  const receipt = {
    id: "booking",
    state: "running",
    machineId: "machine",
    endsAt: null,
    reason: null,
  };
  expect(spec.check(schema, receipt)).toBeNull();
  for (const [field, value] of Object.entries({
    taskId: "task",
    place: 1,
    waitSeconds: 30,
    missingSignIns: ["codex"],
    proposedEndsAt: "2030-01-01T02:00:00Z",
  })) {
    expect(spec.check(schema, { ...receipt, [field]: value }), field).not.toBeNull();
  }
});

it("requires enabled Pool with images for mandatory sandboxes", () => {
  const config = readExample("pool-config.json") as PoolConfig;
  const sandboxes = { ...config.sandboxes, required: "on" };
  expect(spec.check("PoolConfig", { ...config, sandboxes })).not.toBeNull();
  const report = readExample("pool-state.json") as object;
  expect(spec.check("PoolStateUpdate", { ...report, missingSignIns: [] })).toBeNull();
  expect(
    spec.check("PoolStateUpdate", { ...report, missingSignIns: ["/home/account"] }),
  ).not.toBeNull();
  expect(spec.check("PoolConfig", { ...config, enabled: true, sandboxes })).toBeNull();
  expect(
    spec.check("PoolConfig", {
      ...config,
      enabled: true,
      sandboxes: { ...sandboxes, images: [] },
    }),
  ).not.toBeNull();
  expect(
    spec.check("PoolConfig", {
      ...config,
      sandboxes: { ...config.sandboxes, extension: "always" },
    }),
  ).not.toBeNull();
});

it("keeps seat-request Needs items anonymous", () => {
  const item = {
    id: "request",
    kind: "workspace_request",
    title: "Workspace requested on dev",
    createdAt: "2026-11-27T12:00:00Z",
  };
  expect(spec.check("NeedsItem", item)).toBeNull();
  expect(
    spec.check("NeedsItem", { ...item, title: "Workspace on dev requested by p_alice" }),
  ).not.toBeNull();
  expect(
    spec.check("NeedsItem", { ...item, from: { id: "p_alice", login: "alice" } }),
  ).not.toBeNull();
});

it("documents the pool refusal code and the seat capacity key", () => {
  const contract = readOpenApi() as {
    components: {
      responses: { Error: { description: string } };
      schemas: {
        Error: { properties: { error: { properties: { code: { description: string } } } } };
      };
    };
  };
  expect(contract.components.responses.Error.description).toMatch(/403.*not_offered/);
  expect(contract.components.schemas.Error.properties.error.properties.code.description).toContain(
    "`not_offered`",
  );
  const readme = NodeFS.readFileSync(`${specDirectory}README.md`, "utf8");
  expect(readme.match(/The codes are fixed:[\s\S]*?\(403\)/)?.[0]).toContain("`not_offered`");
  const seatRemoval = NodeFS.readFileSync(
    new URL("../../../docs/hub/prd/PRD-POOL-seat-removal.md", import.meta.url),
    "utf8",
  );
  expect(seatRemoval).toContain("`workspaceLimits.max`");
});

describe("default company template pack", () => {
  const readTemplate = (name: string) =>
    JSON.parse(
      NodeFS.readFileSync(
        new URL(`../../../docs/banneret/template-pack/${name}`, import.meta.url),
        "utf8",
      ),
    );

  it("ships a sandbox-only host template with both switches off", () => {
    const host = readTemplate("pool-host-sandboxes-only.json");
    expect(spec.check("PoolHostLimits", host)).toBeNull();
    expect(host).toMatchObject({ workspaces: "off", showNames: "off" });
  });

  it("uses the relay workflow shape and the shipped workflow defaults", () => {
    const workflow = readTemplate("workflow.json");
    expect(spec.check("Workflow", workflow)).toBeNull();
    expect(workflow.board.columnOrder).toEqual(["free", "taken", "validating", "stuck", "shipped"]);
    expect(workflow.board.columns).toEqual([
      {
        column: "stuck",
        title: "Stuck",
        anyOf: [
          {
            fact: "lease_state",
            in: ["stale", "expired", "conflict", "incomplete", "not_measured"],
          },
          { fact: "task_or_change_is_stuck" },
          { fact: "work_facts_unreadable" },
          {
            fact: "live_session_with_stale_handoff",
            activityWithinSeconds: 1800,
            noteMaxAgeSeconds: 2700,
          },
        ],
      },
      {
        column: "shipped",
        title: "Shipped",
        anyOf: [{ fact: "linked_live_merge", withinSeconds: 604800 }],
      },
      {
        column: "validating",
        title: "Validating",
        anyOf: [{ fact: "open_change", draft: false, paused: false }],
      },
      { column: "taken", title: "Taken", anyOf: [{ fact: "claim" }, { fact: "assignee" }] },
      { column: "free", title: "Free", anyOf: [{ fact: "otherwise" }] },
    ]);
    expect(workflow.needs).toEqual({
      classes: {
        chat_ask: 1,
        thread_question: 1,
        thread_approval: 1,
        agent_ask: 2,
        review_request: 2,
        handoff_offer: 2,
        handoff_stalled: 2,
        chat_join_requests: 2,
        pull_request: 2,
        pr_approval: 2,
        waiting_for_approver: 2,
        promotion: 2,
        review_question: 2,
        health: 2,
        agent_inbox: 3,
        mention: 3,
        agent_message: 3,
        agent_question: 3,
        recommendation: 4,
      },
      defaultClass: 5,
    });
    expect(workflow.pool.sandboxes).toEqual({
      wait_limit: "2h",
      time_limit: "2h",
      idle_limit: "20m",
      extension: "when_line_empty",
      extend: "1h",
      per_person: { running: 1, waiting: 1 },
    });
    expect(workflow.release.reasons).toEqual(offeredReleaseReasons(null));
    expect(workflow.chat.reviews.sameOwner).toBe("refuse");
    expect(workflow.chat.agents ?? {}).not.toHaveProperty("wakeDefault");
    expect(workflow.admission).toEqual({
      approval: "required",
      approver: "enrolment.approve",
      approvalWait: "7d",
    });
  });

  it("ships with chat, office features, health, outside access and pool off", () => {
    const defaults = readTemplate("relay-defaults.json");
    expect(defaults).toMatchObject({
      chat: { enabled: false },
      teamFeatures: [],
      healthSources: [],
      access: { outsideCollaborators: [] },
      pool: null,
    });
    expect(defaults.owners ?? {}).not.toHaveProperty("chat");
    expect(defaults.owners ?? {}).not.toHaveProperty("health");
  });
});

describe("relay v1 contract", () => {
  it("keeps snapshot person and working-row schemas free of activity timestamps", () => {
    const { schemas } = readOpenApi().components as {
      schemas: Record<string, { properties: Record<string, unknown> }>;
    };
    const items = schemas.WorkingBlock!.properties.items as {
      items: { properties: Record<string, unknown> };
    };
    expect(Object.keys(items.items.properties).toSorted()).toEqual([
      "branch",
      "deepLink",
      "person",
      "sessions",
      "since",
      "state",
      "task",
    ]);
    expect(Object.keys(schemas.PersonRef!.properties).toSorted()).toEqual(["id", "login"]);
    expect(Object.keys(schemas.TeamPerson!.properties).toSorted()).toEqual([
      "admission",
      "displayName",
      "id",
      "login",
      "presence",
      "role",
      "seatBoard",
      "status",
    ]);
  });

  it("keeps presence updates and live person events free of time fields", () => {
    const { schemas } = readOpenApi().components as {
      schemas: Record<string, { properties: object }>;
    };
    expect(Object.keys(schemas.TeamEdit!.properties).sort()).toEqual([
      "presence",
      "seatBoard",
      "status",
    ]);
    expect(Object.keys(schemas.TeamPresence!.properties).sort()).toEqual([
      "id",
      "presence",
      "seatBoard",
      "status",
    ]);
  });

  it("names every system event and shows an example of each", () => {
    const { items } = readExample("chat-system-lines.json") as {
      items: { systemEvent: string }[];
    };
    const { schemas } = readOpenApi().components as {
      schemas: { ChatMessage: { properties: { systemEvent: { description: string } } } };
    };
    const named =
      schemas.ChatMessage.properties.systemEvent.description.match(/\b[a-z]+(?:_[a-z]+)+\b/g);
    expect(items.map((m) => m.systemEvent).toSorted()).toEqual(named?.toSorted());
  });

  it("allows detail only on a system line that is not deleted", () => {
    const line = readExample("chat-lease-echo.json") as { detail: object };
    expect(spec.check("ChatMessage", line)).toBeNull();
    const { detail: _detail, ...bare } = line;
    expect(spec.check("ChatMessage", bare)).toBeNull();
    expect(spec.check("ChatMessage", { ...line, deleted: true, text: "" })).not.toBeNull();
    const { systemEvent: _event, ...message } = line as { systemEvent?: string; detail: object };
    expect(
      spec.check("ChatMessage", {
        ...message,
        kind: "text",
        author: { kind: "person", id: "p_ada", login: "ada-example" },
      }),
    ).not.toBeNull();
    for (const detail of [{}, { count: 0 }, { state: "paused" }, { actor: { id: "p_ada" } }])
      expect(spec.check("ChatMessage", { ...line, detail })).not.toBeNull();
  });

  it("takes a login with dots or underscores, and no separator a claim line uses", () => {
    for (const login of ["ada.example", "ada_example", "a".repeat(100)])
      expect(spec.check("Login", login), login).toBeNull();
    for (const login of [".ada", "_ada", "ada example", "ada/hub", "@ada", "a".repeat(101)])
      expect(spec.check("Login", login), login).not.toBeNull();
  });

  it("compiles every schema", () => {
    const components = readOpenApi().components as { schemas: Record<string, unknown> };
    expect(spec.schemaNames.toSorted()).toEqual(Object.keys(components.schemas).toSorted());
  });

  it("maps every valid example on disk to a schema", () => {
    expect(listExamples("")).toEqual(Object.keys(exampleSchemas).toSorted());
  });

  it.each(Object.entries(exampleSchemas))("validates example %s as %s", (file, schema) => {
    expect(spec.check(schema, readExample(file))).toBeNull();
  });

  it.each(listExamples("invalid/"))("refuses invalid example %s", (file) => {
    expect(spec.check(invalidExampleSchema(file), readExample(`invalid/${file}`))).not.toBeNull();
  });

  it("has a catalog entry in the roles example for every role permission", () => {
    const { schemas } = readOpenApi().components as {
      schemas: { RolePermissions: { properties: Record<string, unknown> } };
    };
    const { catalog } = readExample("roles.json") as { catalog: { id: string }[] };
    expect(catalog.map((key) => key.id).toSorted()).toEqual(
      Object.keys(schemas.RolePermissions.properties).toSorted(),
    );
  });

  it.each([
    "enrolment.approve",
    "leases.releaseOthers",
    "requests.approve",
    "pool.manage",
    "alarms.critical",
    "health.details",
    "usage.seeShared",
    "chat.deleteOthers",
    "board.signOff",
    "persona.use",
    "persona.assume",
    "persona.approve",
    "persona.reports",
    "persona.manage",
    "staff.tools",
  ])("accepts %s only as a true flag on a member role", (key) => {
    const check = (permissions: Record<string, unknown>, forOutside: boolean, valid: boolean) => {
      const write = { name: "Delegated", forOutside, permissions };
      const detail = { ...write, id: "delegated", memberCount: 0 };
      for (const [schema, payload] of [
        ["RoleWrite", write],
        ["RoleDetail", detail],
        ["Roles", { items: [detail] }],
      ] as const) {
        expect(spec.check(schema, payload) === null, schema).toBe(valid);
      }
    };
    check({}, true, true);
    check({ [key]: true }, false, true);
    check({ [key]: true }, true, false);
    for (const invalid of [false, "true", 1, null]) check({ [key]: invalid }, false, false);
  });

  it("orders every stuck item's rules by the relay priority, without repeats", () => {
    const priority = [
      "dev_red",
      "check_failed",
      "deploy_failed",
      "watched_job_down",
      "unreviewed",
      "claim_quiet",
      "checks_queued",
    ];
    const todayExample = readExample("today.json") as {
      stuck: { items: { rules: string[] }[] };
    };
    const workExample = readExample("snapshot-work.json") as typeof todayExample;
    const items = [...todayExample.stuck.items, ...workExample.stuck.items];
    expect(items.length).toBeGreaterThan(0);
    for (const { rules } of items) {
      expect(new Set(rules).size).toBe(rules.length);
      expect(rules.map((rule) => priority.indexOf(rule))).toEqual(
        rules.map((rule) => priority.indexOf(rule)).toSorted((a, b) => a - b),
      );
    }
  });

  it("takes the Today fields that name sources, fold Stuck and time an agent's state", () => {
    const today = readExample("today.json") as {
      working: { items: Record<string, unknown>[] };
      stuck: Record<string, unknown>;
      health?: unknown;
    };
    const item = today.working.items[0]!;
    const withWorking = (patch: Record<string, unknown>) => ({
      ...today,
      working: { ...today.working, items: [{ ...item, ...patch }] },
    });
    expect(spec.check("Today", withWorking({ state: "waiting" }))).toBeNull();
    expect(spec.check("Today", withWorking({ since: "yesterday" }))).not.toBeNull();
    expect(
      spec.check("Today", { ...today, stuck: { ...today.stuck, foldAfterSeconds: 0 } }),
    ).not.toBeNull();

    const health = (
      alarm: Record<string, unknown>,
      notMeasured: Record<string, unknown>[] = [],
    ) => ({
      ...today,
      health: {
        state: "ok",
        items: [],
        notMeasured,
        alarms: [
          {
            id: "queue",
            sourceId: "alerts",
            severity: "info",
            title: "Queue",
            firedAt: "2026-11-26T10:00:00Z",
            ...alarm,
          },
        ],
      },
    });
    expect(spec.check("Today", health({ sourceLabel: "Build alerts" }))).toBeNull();
    expect(spec.check("Today", health({ sourceLabel: "" }))).not.toBeNull();
    const line = {
      source: "uptime",
      kind: "http_check",
      reason: "unreachable",
      since: "2026-11-26T10:00:00Z",
    };
    expect(spec.check("Today", health({}, [{ ...line, label: "Uptime probe" }]))).toBeNull();
    expect(spec.check("Today", health({}, [{ ...line, label: "x".repeat(81) }]))).not.toBeNull();
    // The webhook body is the closed Alarm: a sender cannot set the label.
    const posted = {
      id: "queue",
      sourceId: "alerts",
      severity: "info",
      title: "Queue",
      firedAt: "2026-11-26T10:00:00Z",
    };
    expect(spec.check("Alarm", posted)).toBeNull();
    expect(spec.check("Alarm", { ...posted, sourceLabel: "Mine" })).not.toBeNull();
  });

  it("lets a stuck item carry exactly one of a task or a subject, and closes the subject", () => {
    const today = readExample("today.json") as {
      stuck: { items: Record<string, unknown>[] };
    };
    const withSubject = today.stuck.items.find((item) => item.subject !== undefined);
    expect(withSubject).toBeDefined();
    expect(withSubject?.task).toBeUndefined();
    const check = (item: Record<string, unknown>) =>
      spec.check("Today", { ...today, stuck: { ...today.stuck, items: [item] } });
    const subject = withSubject?.subject as { repo: string; run: unknown };
    expect(check({ ...withSubject, subject: { repo: subject.repo } })).toBeNull();
    expect(check({ ...withSubject, task: { id: "t_1", title: "Both" } })).not.toBeNull();
    const { subject: _dropped, ...neither } = withSubject ?? {};
    expect(check(neither)).not.toBeNull();
    expect(check({ ...withSubject, subject: { run: subject.run } })).not.toBeNull();
    expect(check({ ...withSubject, subject: {} })).not.toBeNull();
    expect(check({ ...withSubject, subject: { job: { name: "nightly" } } })).toBeNull();
    expect(
      check({ ...withSubject, subject: { job: { url: "https://x.example" } } }),
    ).not.toBeNull();
    expect(check({ ...withSubject, subject: { ...subject, id: "r_1" } })).not.toBeNull();
    expect(
      check({ ...withSubject, subject: { ...subject, run: { name: "ci", url: "x", id: 1 } } }),
    ).not.toBeNull();
  });

  it("accepts a field-level preferences patch and rejects empty or pause patches", () => {
    expect(spec.check("ChatSettingsPatch", { agentWakeDefault: "owner" })).toBeNull();
    expect(spec.check("ChatSettingsPatch", { agentsReadMyDms: false })).toBeNull();
    expect(spec.check("ChatSettingsPatch", {})).not.toBeNull();
    expect(
      spec.check("ChatSettingsPatch", { agentsReadMyDms: false, agentsPaused: false }),
    ).not.toBeNull();
    expect(spec.check("ChatSettingsPatch", { companyPaused: true })).not.toBeNull();
  });

  it("keeps the stage plan examples out of the openapi example list", () => {
    expect(listExamples("")).not.toContain("stage-plan.json");
  });

  it("validates the stage plan example against stage-plan.schema.json and its rules", () => {
    const checked = checkStagePlan(readExample("stage-plan.json"));
    expect(checked.ok).toBe(true);
  });

  it("accepts a qualified item reference in a stage plan", () => {
    const checked = checkStagePlan(readExample("stage-plan-reports.json"), true);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.plan.items[0]?.restsOn).toEqual(["accounts:sign-in"]);
  });

  it.each(NodeFS.readdirSync(`${specDirectory}examples/invalid-stage-plan/`).toSorted())(
    "refuses invalid stage plan %s",
    (file) => {
      const plan = JSON.parse(
        NodeFS.readFileSync(`${specDirectory}examples/invalid-stage-plan/${file}`, "utf8"),
      ) as unknown;
      const checked = checkStagePlan(plan);
      expect(checked.ok).toBe(false);
      if (!checked.ok) {
        expect(checked.detail.length).toBeGreaterThan(0);
        if (file === "cycle.json") expect(checked.detail).toMatch(/cycle/);
        if (file === "unknown-stage.json") expect(checked.detail).toMatch(/s9/);
        if (file === "missing-rests-on.json") expect(checked.detail).toMatch(/ghost/);
      }
    },
  );

  it("accepts unknown values in the open sets: needs-you kinds and roles", () => {
    const needs = readExample("needs.json") as { items: Array<{ kind: string }> };
    for (const item of needs.items) item.kind = "kind_added_in_v1_9";
    expect(spec.check("NeedsPage", needs)).toBeNull();
    const capabilities = readExample("capabilities.json") as {
      me: { role: { id: string; name: string } };
      mcpTools: Array<{ requires?: string }>;
    };
    capabilities.me.role = { id: "auditor", name: "Auditor" };
    for (const tool of capabilities.mcpTools) tool.requires = "audit.read";
    expect(spec.check("Capabilities", capabilities)).toBeNull();
    // Open, not free text: the value is still a lowercase token.
    for (const item of needs.items) item.kind = "Not a kind";
    expect(spec.check("NeedsPage", needs)).not.toBeNull();
  });

  it("accepts an error envelope with an unknown code, and refuses a malformed one", () => {
    const envelope = (code: unknown) => ({
      error: { code, message: "Plain words.", retryable: false },
    });
    expect(spec.check("Error", envelope("code_added_in_v1_9"))).toBeNull();
    expect(spec.check("Error", envelope("not_found"))).toBeNull();
    expect(spec.check("Error", envelope("Not A Code"))).not.toBeNull();
  });

  it("derives the README's public key from the vector seed", () => {
    expect(keyFromSeed(vectorSeed).publicKey).toBe("A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=");
  });

  it("finds the signing vectors in the README", () => {
    expect(readmeVectors.length).toBeGreaterThanOrEqual(2);
  });

  it.each(readmeVectors)("reproduces signing vector $signature", ({ input, signature }) => {
    const key = keyFromSeed(vectorSeed);
    // Ed25519 is deterministic: the exact bytes must match, not only verify.
    expect(
      NodeCrypto.sign(null, Buffer.from(input, "utf8"), key.privateKey).toString("base64"),
    ).toBe(signature);
    const [prefix, method, target, device, counter, sentAt, ...body] = input.split("\n");
    expect(prefix).toBe("relay/v1");
    const parts = {
      method: method ?? "",
      target: target ?? "",
      device: device ?? "",
      counter: counter ?? "",
      sentAt: sentAt ?? "",
      body: Buffer.from(body.join("\n"), "utf8"),
    };
    expect(signingInput(parts).toString("utf8")).toBe(input);
    const publicKey = NodeCrypto.createPublicKey(key.privateKey);
    expect(verify(publicKey, parts, signature)).toBe(true);
    expect(verify(publicKey, { ...parts, counter: `${parts.counter}1` }, signature)).toBe(false);
  });
});

describe("chat privacy", () => {
  it("exposes only the agreed member, self-view and cursor fields", () => {
    const schemas = (
      readOpenApi().components as {
        schemas: Record<string, { properties: object; oneOf: Array<{ properties: object }> }>;
      }
    ).schemas;
    expect(Object.keys(schemas.ChatMe!.properties).sort()).toEqual([
      "can",
      "laneView",
      "member",
      "mentions",
      "muted",
      "notify",
      // A pin's place in the person's own order, never a time.
      "pin",
      "readSeq",
      "request",
      "unread",
    ]);
    expect(Object.keys(schemas.ChatRead!.properties).sort()).toEqual([
      "conversationId",
      "seq",
      "threadRootId",
    ]);
    expect(schemas.ChatMember!.oneOf.map((s) => Object.keys(s.properties).sort())).toEqual([
      ["admission", "id", "kind", "login", "role"],
      // The lane subscription and its public description. The private brief is in no schema.
      ["agentLane", "description", "handle", "id", "kind", "ownerLogin"],
    ]);
  });
});

it("keeps local resource samples out of relay payloads and quotas under me", () => {
  const { components, paths } = readOpenApi() as {
    components: Record<string, Record<string, unknown>>;
    paths: Record<string, unknown>;
  };
  function inspect(node: unknown, path: string[], seen: Set<string>): void {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key !== "$ref" || typeof value !== "string") {
        inspect(value, [...path, key], seen);
        continue;
      }
      const [, group, name] = value.replace("#/", "").split("/");
      if (!group || !name || seen.has(value)) continue;
      expect(name).not.toBe("Resources");
      if (name === "PoolQuota") {
        if (path.includes("requestBody")) expect(path[0]).toBe("/pool/hosts/facts");
        else {
          expect(path.slice(0, 2)).toEqual(["/pool", "get"]);
          expect(path).toContain("me");
        }
      }
      inspect(components[group]?.[name], path, new Set([...seen, value]));
    }
  }
  expect(paths["/pool"]).toBeDefined();
  inspect(paths, [], new Set());
});

describe("approval requests and chat secret discovery", () => {
  it("caps compact approval requests at 20,000 UTF-8 bytes", () => {
    const input = { ...(readExample("approval-request-input.json") as object), risks: "" };
    const room = 20_000 - Buffer.byteLength(JSON.stringify(input));
    const risks = "é".repeat(Math.floor(room / 2)) + "a".repeat(room % 2);
    expect(spec.check("ApprovalRequestInput", { ...input, risks })).toBeNull();
    expect(spec.check("ApprovalRequestInput", { ...input, risks: risks + "a" })).toContain(
      "x-maxJsonBytes",
    );
  });

  it("pairs secret discovery with the signed chat pattern version", () => {
    const capabilities = readExample("capabilities.json") as {
      chat: Record<string, unknown>;
      sections: { kind: string; flags: string[] }[];
    };
    const chat = capabilities.sections.find(({ kind }) => kind === "chat")!;
    const patterns = readExample("chat-secret-patterns.json") as { version: string };
    const secretPatternVersion = patterns.version;
    const secretPatternDigest =
      "sha256:" + NodeCrypto.createHash("sha256").update(JSON.stringify(patterns)).digest("hex");
    const withChat = (fields: Record<string, unknown>) =>
      spec.check("Capabilities", { ...capabilities, chat: { ...capabilities.chat, ...fields } });
    expect(withChat({ secretPatternVersion, secretPatternDigest })).not.toBeNull();
    chat.flags.push("secret_scan");
    expect(spec.check("Capabilities", capabilities)).not.toBeNull();
    expect(withChat({ secretPatternVersion })).not.toBeNull();
    expect(withChat({ secretPatternDigest })).not.toBeNull();
    expect(withChat({ secretPatternVersion, secretPatternDigest })).toBeNull();
  });

  it("rejects content details on a secret refusal and evidence links in approval Needs", () => {
    const secret = readExample("chat-secret-detected.json") as { error: Record<string, unknown> };
    expect(spec.check("Error", { error: { ...secret.error, details: {} } })).not.toBeNull();
    const needs = readExample("approval-request-needs.json") as { items: object[] };
    expect(
      spec.check("NeedsItem", { ...needs.items[0], url: "https://example.org/evidence" }),
    ).not.toBeNull();
  });
});
