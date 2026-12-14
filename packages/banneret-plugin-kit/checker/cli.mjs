import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import {
  checkContractVersion,
  companyManifestSchema,
  manifestSchema,
  parseWorkflow,
} from "../src/index.ts";
import {
  checkProviderProfile,
  providerProfile,
  providerProfileSchema,
} from "../src/providerProfile/index.ts";
import { check, versionFailure } from "./checks.mjs";

const usage = `node banneret-plugin-check.mjs --manifest FILE [--company] [--json] [--task-id ID] [--person-id ID] [--workflow FILE]
  (--url URL | -- COMMAND [ARG ...])
For tasks, set BANNERET_CHECK_TOKEN and BANNERET_CHECK_PEER_TOKEN to distinct test credentials.
For changes, --task-id names a task with an open change request.
For repoAccess, --person-id names a person who cannot read the first listed repository.
--workflow takes the relay's workflow document, or a joined capabilities response that carries it
(JSON). The release check uses the first listed reason, or other with a note when the list is empty.
With no list, it uses handing_over.
HTTP sends a bearer token. Stdio supplies PLUGIN_TOKEN to each process.

Provider profiles (experimental):
node banneret-plugin-check.mjs --profile FILE [--json]
node banneret-plugin-check.mjs --print-profile claudeAgent|codex|DRIVER_ID|schema`;

let json = false;
let report;
const connections = [];
try {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      company: { type: "boolean" },
      manifest: { type: "string" },
      url: { type: "string" },
      "task-id": { type: "string" },
      "person-id": { type: "string" },
      workflow: { type: "string" },
      profile: { type: "string" },
      "print-profile": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  json = values.json;
  if (values.help) {
    console.log(usage);
    process.exit(0);
  }
  const wanted = values["print-profile"];
  if (wanted) {
    // A driver id without a built-in profile prints an empty one to start from.
    const document =
      wanted === "schema"
        ? z.toJSONSchema(providerProfileSchema, { io: "input", reused: "ref" })
        : providerProfile(wanted);
    // Exiting before the write drains would cut a piped document short.
    await new Promise((done) =>
      process.stdout.write(`${JSON.stringify(document, null, 2)}\n`, done),
    );
    process.exit(0);
  }
  if (values.profile) {
    report = checkProviderProfile(JSON.parse(await NodeFSP.readFile(values.profile, "utf8")));
  } else {
    if (!values.manifest || Boolean(values.url) === Boolean(positionals.length))
      throw new Error(usage);
    const manifest = (values.company ? companyManifestSchema : manifestSchema).parse(
      JSON.parse(await NodeFSP.readFile(values.manifest, "utf8")),
    );
    async function connect(token) {
      const transport = values.url
        ? new StreamableHTTPClientTransport(new URL(values.url), {
            requestInit: { headers: token ? { Authorization: "Bearer " + token } : {} },
          })
        : new StdioClientTransport({
            command: positionals[0],
            args: positionals.slice(1),
            env: token ? { PLUGIN_TOKEN: token } : {},
          });
      const client = new Client({ name: "banneret-plugin-check", version: "1" });
      connections.push({ client, transport });
      await client.connect(transport);
      return client;
    }
    const { refused } = checkContractVersion(manifest.contractVersion);
    if (refused) {
      report = versionFailure(refused);
    } else {
      const token = process.env.BANNERET_CHECK_TOKEN;
      const peerToken = process.env.BANNERET_CHECK_PEER_TOKEN;
      if (
        manifest.capabilities.includes("tasks") &&
        (!token || !peerToken || token === peerToken || !values["task-id"])
      )
        throw new Error(usage);
      const client = await connect(token);
      const peer = manifest.capabilities.includes("tasks") ? await connect(peerToken) : undefined;
      const workflow = values.workflow
        ? parseWorkflow(JSON.parse(await NodeFSP.readFile(values.workflow, "utf8")))
        : undefined;
      report = await check(manifest, client, {
        peer,
        taskId: values["task-id"],
        personId: values["person-id"],
        workflow,
      });
    }
  }
} catch (error) {
  report = { passed: false, checks: [{ name: "setup", status: "fail", hint: error.message }] };
} finally {
  await Promise.all(
    connections
      .map(async ({ client, transport }) => {
        try {
          if (transport.sessionId) await transport.terminateSession();
        } finally {
          await client.close();
        }
      })
      .map((p) =>
        p.catch((error) => {
          report.passed = false;
          report.checks.push({ name: "close session", status: "fail", hint: error.message });
        }),
      ),
  );
}
if (json) console.log(JSON.stringify(report));
else {
  for (const { name, status, hint } of report.checks)
    console.log(status.toUpperCase(), name, hint ?? "");
  for (const warning of report.warnings ?? []) console.log("WARN", warning);
  console.log(report.passed ? "PASS" : "FAIL");
}
process.exitCode = report.passed ? 0 : 1;
