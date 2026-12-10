import * as NodeCrypto from "node:crypto";
import { parse } from "yaml";
import { capabilityTools, checkContractVersion, skillUri, tools } from "../src/index.ts";

function requireResult(condition, hint) {
  if (!condition) throw new Error(hint);
}

async function discover(list, field) {
  const entries = [];
  const cursors = new Set();
  let cursor;
  do {
    const page = await list({ cursor });
    entries.push(...page[field]);
    cursor = page.nextCursor;
    if (cursors.has(cursor)) throw new Error("Return a fresh pagination cursor or end the list.");
    cursors.add(cursor);
  } while (cursor);
  return entries;
}

export async function check(manifest, client, { peer, taskId, workflow, today, versions } = {}) {
  const { refused, warning } = checkContractVersion(manifest.contractVersion, today, versions);
  if (refused)
    return { passed: false, checks: [{ name: "contractVersion", status: "fail", hint: refused }] };
  const checks = [];
  const prefix = manifest.toolPrefix ?? "";
  async function run(name, fn) {
    try {
      await fn();
      checks.push({ name, status: "pass" });
    } catch (error) {
      checks.push({ name, status: "fail", hint: error.message });
    }
  }
  async function invoke(actor, tool, args) {
    return actor.callTool({ name: prefix + tool, arguments: args });
  }
  async function call(tool, args, actor = client) {
    const response = await invoke(actor, tool, args);
    requireResult(
      !response.isError,
      tool + ": expected a successful call. Check fixture permissions and arguments.",
    );
    const parsed = tools[tool].output.safeParse(response.structuredContent);
    requireResult(
      parsed.success,
      tool + ": return structuredContent matching the kit schema. " + (parsed.error?.message ?? ""),
    );
    return parsed.data;
  }
  async function expectError(tool, args) {
    requireResult(
      (await invoke(client, tool, args)).isError === true,
      tool + ": return an MCP tool error for this input.",
    );
  }

  const reasons = workflow?.release?.reasons;
  const reason = reasons === undefined ? "handing_over" : (reasons[0]?.id ?? "other");
  const releaseArgs = {
    taskId,
    reason,
    freeToContinue: true,
    ...(reason === "other" && { note: "Releasing the test claim after the plugin check." }),
  };
  let names = new Set();
  await run("tools/list", async () => {
    names = new Set((await discover((p) => client.listTools(p), "tools")).map((t) => t.name));
    // Optional tools are offered only where the provider can do what they do.
    for (const [capability, { required }] of Object.entries(capabilityTools)) {
      if (!manifest.capabilities.includes(capability)) continue;
      for (const tool of required) {
        requireResult(names.has(prefix + tool), "Advertise " + prefix + tool + " in tools/list.");
      }
    }
  });
  if (manifest.capabilities.includes("skills")) {
    await run("skills discovery, resources and frontmatter", async () => {
      const { skills } = await call("skills_list", {});
      requireResult(skills.length, "Seed at least one skill to exercise skills_get.");
      const resources = await discover((p) => client.listResources(p), "resources");
      for (const { name, description } of skills) {
        const uri = skillUri(name);
        requireResult(
          resources.some((r) => r.uri === uri),
          "Advertise " + uri + " in resources/list.",
        );
        const skill = await call("skills_get", { name });
        requireResult(
          skill.name === name && skill.description === description,
          "Match skills_get metadata to skills_list for " + name,
        );
        const { contents } = await client.readResource({ uri });
        requireResult(
          contents.some(
            (r) => r.uri === uri && r.mimeType === "text/markdown" && r.text === skill.text,
          ),
          "Serve the same text/markdown at " + uri,
        );
        const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(skill.text);
        const meta = match && parse(match[1]);
        requireResult(
          meta?.name === name && meta?.description === description,
          "Set matching name and description in SKILL.md frontmatter for " + name,
        );
      }
      await expectError("skills_get", { name: NodeCrypto.randomUUID() });
    });
  }
  if (manifest.capabilities.includes("tasks")) {
    await run("tasks discovery, read and claims", async () => {
      requireResult(
        taskId && peer,
        "Supply --task-id and a second actor for the same unclaimed test task.",
      );
      const args = { taskId };
      const release = releaseArgs;
      const { boards } = await call("tasks_list_boards", {});
      let found = false;
      for (const { id } of boards) {
        const { tasks } = await call("tasks_list_tasks", { boardId: id });
        if (tasks.some((card) => card.task.id === taskId)) found = true;
      }
      requireResult(found, "List the specified test task on a visible board.");
      const read = await call("tasks_read", args);
      requireResult(
        read.task.id === taskId && !read.lease,
        "Supply a visible, unclaimed test task.",
      );
      const missing = { taskId: NodeCrypto.randomUUID() };
      await expectError("tasks_read", missing);
      await expectError("tasks_claim", missing);
      await expectError("tasks_release", { ...release, ...missing });
      await expectError("tasks_release", { ...release, reason: "Not a token" });
      const actors = [client, peer];
      try {
        const claim = (actor) => call("tasks_claim", args, actor);
        const results = manifest.atomicClaim
          ? await Promise.allSettled(actors.map(claim)).then((results) =>
              results.map((r) => {
                if (r.status === "rejected") throw r.reason;
                return r.value;
              }),
            )
          : [await claim(client), await claim(peer)];
        const winner = results.findIndex((r) => r.status === "claimed");
        requireResult(
          winner >= 0 && results[1 - winner].status === "conflict",
          "Use distinct actors sharing one store. Exactly one claim must win.",
        );
        requireResult(
          (await call("tasks_release", release, actors[1 - winner])).status === "not_holder",
          "Reject release by the competing actor.",
        );
        requireResult(
          (await claim(actors[1 - winner])).status === "conflict",
          "Keep the winner's claim after a non-holder release.",
        );
        requireResult(
          (await claim(actors[winner])).status === "claimed",
          "Make a repeated holder claim succeed.",
        );
        requireResult(
          (await call("tasks_release", release, actors[winner])).status === "released",
          "Allow the holder to release.",
        );
        requireResult(
          (await call("tasks_release", release, actors[winner])).status === "not_holder",
          "Clear the claim on release.",
        );
        // A repeated claim by the holder succeeds without a key, so these look at what only a key explains.
        const claimKey = {
          ...args,
          idempotencyKey: NodeCrypto.randomUUID(),
          machineLabel: "machine-a",
        };
        const releaseKey = { ...release, idempotencyKey: NodeCrypto.randomUUID() };
        const keyed = async (tool, input, actor = winner) =>
          (await call(tool, input, actors[actor])).status;
        requireResult(
          (await keyed("tasks_claim", claimKey)) === "claimed",
          "Accept a claim that carries an idempotencyKey.",
        );
        requireResult(
          (await keyed("tasks_claim", claimKey, 1 - winner)) === "conflict",
          "Keep each idempotencyKey to its caller. Another actor's same key is a different call.",
        );
        await keyed("tasks_claim", {
          ...args,
          idempotencyKey: NodeCrypto.randomUUID(),
          machineLabel: "machine-b",
        });
        const { lease } = await call("tasks_read", args, actors[winner]);
        requireResult(
          lease?.claim === claimKey.idempotencyKey && lease.machineLabel === claimKey.machineLabel,
          "Report the original claim idempotencyKey and machineLabel on tasks_read, including after a claim by the same actor from another machine.",
        );
        for (const time of ["first", "repeated"]) {
          requireResult(
            (await keyed("tasks_release", releaseKey)) === "released",
            "Answer the " + time + " tasks_release with one idempotencyKey with released.",
          );
        }
        requireResult(
          (await keyed("tasks_claim", claimKey)) === "claimed",
          "Answer a repeated claim idempotencyKey with its first result, even after a release.",
        );
        // The other actor must still be able to make a new claim.
        const other = 1 - winner;
        requireResult(
          (await keyed("tasks_claim", args, other)) === "claimed",
          "Make no second claim for a repeated claim idempotencyKey.",
        );
        requireResult(
          (await keyed("tasks_release", release, other)) === "released",
          "Allow the holder to release.",
        );
        requireResult(
          (await keyed("tasks_claim", args)) === "claimed",
          "Treat a claim without an idempotencyKey as a new call.",
        );
        requireResult(
          (await keyed("tasks_release", releaseKey)) === "released",
          "Answer a repeated release idempotencyKey with its first result.",
        );
        requireResult(
          (await keyed("tasks_claim", args, other)) === "conflict",
          "Release nothing for a repeated release idempotencyKey.",
        );
        requireResult(
          (await keyed("tasks_release", release)) === "released",
          "Allow the holder to release the new claim.",
        );
      } catch (error) {
        await Promise.allSettled(actors.map((actor) => call("tasks_release", release, actor)));
        throw error;
      }
    });
  }
  if (manifest.capabilities.includes("tasks") && names.has(prefix + "tasks_release_delegated")) {
    await run("delegated release: refusal, reassignment and retries", async () => {
      requireResult(
        taskId && peer,
        "Supply --task-id and a second actor for the same unclaimed test task.",
      );
      const claim = async (actor, reader) => {
        const idempotencyKey = NodeCrypto.randomUUID();
        requireResult(
          (await call("tasks_claim", { taskId, idempotencyKey }, actor)).status === "claimed",
          "Let an actor claim the unclaimed test task.",
        );
        const { lease } = await call("tasks_read", { taskId }, reader);
        requireResult(
          lease?.claim === idempotencyKey,
          "Report the claim's idempotencyKey as lease.claim on tasks_read.",
        );
        return lease;
      };
      const targetOf = (lease) => ({
        ...releaseArgs,
        claim: lease.claim,
        holderId: lease.holder.id,
      });
      const delegated = async (input, actor = client) =>
        (await call("tasks_release_delegated", input, actor)).status;
      const stands = async (lease, hint) =>
        requireResult((await call("tasks_read", { taskId })).lease?.claim === lease.claim, hint);
      const release = async (actor) =>
        requireResult(
          (await call("tasks_release", releaseArgs, actor)).status === "released",
          "Allow the holder to release.",
        );
      try {
        const first = await claim(peer, client);
        requireResult(
          first.releaseAllowed === true,
          "Return lease.releaseAllowed: true to the first actor (BANNERET_CHECK_TOKEN), who must be allowed to release another's claim.",
        );
        for (const wrong of [{ claim: NodeCrypto.randomUUID() }, { holderId: "nobody" }]) {
          requireResult(
            (await delegated({ ...targetOf(first), ...wrong })) === "claim_changed",
            "Answer claim_changed unless both claim and holderId match the current lease.",
          );
        }
        await stands(first, "Release nothing when claim or holderId does not match.");
        await release(peer);
        const second = await claim(peer, client);
        requireResult(
          (await delegated(targetOf(first))) === "claim_changed",
          "Answer claim_changed for an earlier claim, even from the same holder.",
        );
        await stands(second, "A delayed release must not end a newer claim.");
        const keyed = { ...targetOf(second), idempotencyKey: NodeCrypto.randomUUID() };
        requireResult(
          (await delegated(keyed)) === "released",
          "Release the named claim for an actor with releaseAllowed.",
        );
        requireResult(
          !(await call("tasks_read", { taskId })).lease,
          "Clear the claim on a delegated release.",
        );
        const third = await claim(peer, client);
        requireResult(
          (await delegated(keyed)) === "released",
          "Answer a repeated delegated release idempotencyKey with its first result.",
        );
        await stands(third, "A repeated delegated release must not end a newer claim.");
        await release(peer);
        const own = await claim(client, peer);
        // Where the second actor may release others too, there is nobody to refuse.
        if (own.releaseAllowed !== true) {
          const answer = await invoke(peer, "tasks_release_delegated", targetOf(own));
          requireResult(
            answer.isError === true || answer.structuredContent?.status === "refused",
            "Refuse a delegated release from an actor without releaseAllowed.",
          );
          await stands(own, "A refused delegated release must leave the claim.");
        }
        await release(client);
      } catch (error) {
        await Promise.allSettled(
          [client, peer].map((actor) => call("tasks_release", releaseArgs, actor)),
        );
        throw error;
      }
    });
  }
  if (manifest.capabilities.includes("memory")) {
    await run("memory proposal, search, use and dispute", async () => {
      const key = "checker-" + NodeCrypto.randomUUID();
      const proposal = {
        key,
        text: key,
        source: "checker",
        why: "Verify the memory provider",
        scope: "project",
        kind: "project",
      };
      const memory = async (op, args) =>
        JSON.parse((await call("banneret_memory_" + op, args)).data);
      const verify = (note, trust, count) =>
        requireResult(
          Object.entries(proposal).every(([k, v]) => note[k] === v) &&
            note.trust === trust &&
            note.useCount === count,
          "Preserve the proposal fields and return trust " + trust + " and useCount " + count + ".",
        );
      await expectError("banneret_memory_read", { key });
      verify(
        await memory("propose", { ...proposal, confirmed: true, trust: "confirmed" }),
        "proposed",
        0,
      );
      verify(await memory("read", { key }), "proposed", 0);
      const hits = await memory("search", { query: key });
      const hit = hits.find((n) => n.key === key);
      requireResult(hit, "Return the newly proposed note from search by its text.");
      verify(hit, "proposed", 0);
      verify(await memory("use", { key }), "proposed", 1);
      verify(await memory("use", { key }), "proposed", 1);
      verify(await memory("flag", { key, reason: "Conformance test" }), "disputed", 1);
      verify(
        await memory("flag", {
          key,
          reason: "Conformance test",
          resolve: true,
          trust: "confirmed",
        }),
        "disputed",
        1,
      );
      verify(await memory("read", { key }), "disputed", 1);
    });
  }
  for (const capability of new Set(
    manifest.capabilities.filter((c) => !["tasks", "memory", "skills"].includes(c)),
  )) {
    checks.push({
      name: capability,
      status: "skip",
      hint:
        capability in capabilityTools
          ? "Tool names checked in tools/list; no behaviour cases yet."
          : "No published conformance contract.",
    });
  }
  return {
    passed:
      checks.every((c) => c.status !== "fail") &&
      checks.some((c) => c.name !== "tools/list" && c.status === "pass"),
    checks,
    ...(warning && { warnings: [warning] }),
  };
}
