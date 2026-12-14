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

export function versionFailure(hint) {
  return { passed: false, checks: [{ name: "contractVersion", status: "fail", hint }] };
}

export async function check(
  manifest,
  client,
  { peer, taskId, personId, workflow, today, versions } = {},
) {
  const { refused, warning } = checkContractVersion(manifest.contractVersion, today, versions);
  if (refused) return versionFailure(refused);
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
  if (manifest.tools?.length) {
    await run("declared company tools (discovery only)", async () => {
      for (const name of manifest.tools) {
        requireResult(names.has(name), "Advertise " + name + " in tools/list.");
      }
    });
  }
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
  if (manifest.capabilities.includes("changes")) {
    await run("changes list, read, checks, approvals and review requests", async () => {
      requireResult(taskId, "Supply --task-id for a test task with an open change request.");
      const { changes } = await call("changes_list_for_task", { taskId });
      requireResult(changes.length, "Link at least one change request to the test task.");
      const [listed] = changes;
      const args = { changeId: listed.id };
      const read = await call("changes_read", args);
      requireResult(
        ["id", "url", "title", "state"].every((key) => read[key] === listed[key]),
        "Match the id, url, title and state of changes_read to changes_list_for_task.",
      );
      await expectError("changes_read", { changeId: NodeCrypto.randomUUID() });
      await call("changes_checks", args);
      await call("changes_approval", args);
      const { approvers } = await call("changes_approvers", args);
      requireResult(approvers.length, "Give the change request at least one eligible approver.");
      const request = {
        ...args,
        personId: approvers[0].id,
        idempotencyKey: NodeCrypto.randomUUID(),
      };
      for (const time of ["first", "repeated"]) {
        requireResult(
          (await call("changes_request_review", request)).status === "requested",
          "Answer the " + time + " changes_request_review for an eligible approver with requested.",
        );
      }
      const stranger = await invoke(client, "changes_request_review", {
        ...args,
        personId: NodeCrypto.randomUUID(),
      });
      requireResult(
        stranger.isError === true || stranger.structuredContent?.status === "not_eligible",
        "Answer not_eligible or a tool error for a reviewer who may not approve.",
      );
    });
  }
  if (manifest.capabilities.includes("identity")) {
    await run("identity members, membership and second factor", async () => {
      const members = await discover((p) => call("identity_list_members", p), "members");
      requireResult(members.length, "Seed at least one member.");
      requireResult(
        new Set(members.map((m) => m.id)).size === members.length,
        "List each member once across all pages.",
      );
      const isMember = async (id) => (await call("identity_is_member", { personId: id })).member;
      requireResult(await isMember(members[0].id), "Answer member: true for a listed person.");
      requireResult(
        !(await isMember(NodeCrypto.randomUUID())),
        "Answer member: false for an unknown person id.",
      );
      await call("identity_second_factor", { personId: members[0].id });
    });
  }
  if (manifest.capabilities.includes("repoAccess")) {
    await run("repository list and access", async () => {
      requireResult(
        personId,
        "Supply --person-id for a test person who cannot read the first listed repository.",
      );
      const repositories = await discover((p) => call("repoaccess_list", p), "repositories");
      requireResult(repositories.length, "Seed at least one repository.");
      if (names.has(prefix + "repoaccess_is_private")) {
        const isPrivate = async (url) => (await call("repoaccess_is_private", { url })).private;
        await isPrivate(repositories[0].url);
        // The Hub copies a person's memory without asking them when the answer is true.
        requireResult(
          (await isPrivate("https://host.invalid/" + NodeCrypto.randomUUID() + ".git")) === null,
          "Answer private: null from repoaccess_is_private for a repository that is not on your host.",
        );
      }
      const access = { personId, repository: repositories[0].path };
      const canRead = async () => (await call("repoaccess_can_read", access)).canRead;
      requireResult(
        !(await canRead()),
        "Answer canRead: false. The --person-id person must not be able to read " +
          access.repository +
          ".",
      );
      if (!["repoaccess_grant", "repoaccess_revoke"].every((tool) => names.has(prefix + tool)))
        return;
      const grant = { ...access, idempotencyKey: NodeCrypto.randomUUID() };
      try {
        await call("repoaccess_grant", grant);
        requireResult(await canRead(), "Answer canRead: true after repoaccess_grant.");
        await call("repoaccess_revoke", { ...access, idempotencyKey: NodeCrypto.randomUUID() });
        requireResult(!(await canRead()), "Answer canRead: false after repoaccess_revoke.");
        await call("repoaccess_grant", grant);
        requireResult(
          !(await canRead()),
          "Grant nothing for a repeated repoaccess_grant idempotencyKey.",
        );
      } catch (error) {
        await Promise.allSettled([call("repoaccess_revoke", access)]);
        throw error;
      }
    });
  }
  const exercised = ["tasks", "memory", "skills", "changes", "identity", "repoAccess"];
  for (const capability of new Set(manifest.capabilities.filter((c) => !exercised.includes(c)))) {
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
