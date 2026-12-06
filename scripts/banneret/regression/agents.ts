// Stand-ins for paid agents. The tool agent is a local ACP agent that, asked to "List tools",
// writes the MCP tool listing its thread is offered to the file named by its first argument; asked to
// "CALL <tool> <json>", it calls that tool and appends what the Hub answered to `<that file>.calls`. The
// title writer is a fake `codex` whose generated titles are made of the folder names it ran in.

/** Saved as a `.mjs` file and registered as an ACP provider (see `useAgent`). */
export const TOOL_AGENT = String.raw`
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const out = process.argv[2];
const recipe = process.argv[3] === undefined ? undefined : JSON.parse(process.argv[3]);
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const say = (sessionId, text) => send({ method: "session/update", params: { sessionId,
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const mcpBySession = new Map();

async function connect(mcp) {
  const headers = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    authorization: mcp.T3_ACP_MCP_AUTHORIZATION,
  };
  async function post(message) {
    const response = await fetch(mcp.T3_ACP_MCP_ENDPOINT, {
      method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) headers["mcp-session-id"] = session;
    const body = await response.text();
    if (!response.ok) throw new Error(body);
    // Streamable HTTP answers with JSON or with SSE events; the reply is the one with our id.
    if (message.id === undefined) return undefined;
    const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
    const whole = parse(body);
    const replies = whole !== undefined ? [whole] : body.split("\n")
      .map((line) => parse(line.startsWith("data:") ? line.slice(5) : line)).filter(Boolean);
    const reply = replies.find((candidate) => candidate.id === message.id);
    if (!reply) throw new Error("No reply to " + message.method + " in: " + body.slice(0, 500));
    return reply;
  }
  await post({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26",
    capabilities: {}, clientInfo: { name: "regression-tool-agent", version: "1" } } });
  await post({ method: "notifications/initialized" });
  return post;
}

/** Calls one tool the way an agent does and returns what the Hub answered, whether it succeeded or not. */
async function callTool(mcp, name, args) {
  const post = await connect(mcp);
  const reply = await post({ id: 2, method: "tools/call", params: { name, arguments: args } });
  return reply.error ? { error: reply.error } : reply.result;
}

async function listTools(mcp) {
  const post = await connect(mcp);
  const tools = [];
  let cursor;
  for (let id = 2; ; id++) {
    const page = await post({ id, method: "tools/list", params: cursor ? { cursor } : {} });
    if (page.error) throw new Error(JSON.stringify(page.error));
    tools.push(...page.result.tools.map(({ name, annotations }) => ({ name, annotations })));
    cursor = page.result.nextCursor;
    if (!cursor) return tools;
  }
}

let sessions = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  try {
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentInfo: { name: "Tool Agent", version: "1" },
        agentCapabilities: {}, authMethods: [] } });
    } else if (method === "session/new") {
      const sessionId = "tool-agent-" + ++sessions;
      const server = params.mcpServers.find((server) => server.name === "t3-code");
      mcpBySession.set(sessionId,
        Object.fromEntries((server?.env ?? []).map(({ name, value }) => [name, value])));
      send({ id, result: { sessionId } });
    } else if (method === "session/prompt") {
      const text = params.prompt.map((part) => part.text ?? "").join("\n");
      const call = /CALL (\S+) (\{[^\n]*\})/.exec(text);
      if (recipe !== undefined) {
        const mcp = mcpBySession.get(params.sessionId);
        await callTool(mcp, "banneret_chat_post", {
          conversation: recipe.conversation, text: "Write held by the regression test", key: "held-write",
        });
        const submitted = await callTool(mcp, "t3_submit_output", {
          json: JSON.stringify({ result: recipe.result, keep: false }),
        });
        if (submitted.error || submitted.isError) throw new Error(JSON.stringify(submitted));
        say(params.sessionId, "Returned the recipe result.");
      } else if (call) {
        const result = await callTool(mcpBySession.get(params.sessionId), call[1], JSON.parse(call[2]));
        writeFileSync(out + ".calls", JSON.stringify(result) + "\n", { flag: "a" });
        say(params.sessionId, "Called " + call[1] + ".");
      } else if (text.includes("List tools")) {
        const tools = await listTools(mcpBySession.get(params.sessionId));
        writeFileSync(out, JSON.stringify(tools));
        say(params.sessionId, "Listed " + tools.length + " tools.");
      } else {
        say(params.sessionId, "OK");
      }
      send({ id, result: { stopReason: "end_turn" } });
    } else {
      send({ id, error: { code: -32601, message: "Method not found" } });
    }
  } catch (error) {
    send({ id, error: { code: -32603, message: String(error) } });
  }
}
`;

/**
 * The body of a fake `codex` CLI. `exec` answers a title made of the names of the folders it ran
 * in (its working folder and that folder's parent, a temp folder for a No project chat), then
 * "reply check". Every other command answers like a Codex that is installed but signed out.
 */
export const TITLE_WRITER = String.raw`
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("codex-cli 0.130.0\n");
  process.exit(0);
}
if (args.includes("mcp")) {
  process.stdout.write("[]\n");
  process.exit(0);
}
if (!args.includes("exec")) {
  process.stderr.write("not signed in\n");
  process.exit(1);
}
const out = args[args.indexOf("--output-last-message") + 1];
readFileSync(0, "utf8");
const cwd = process.cwd();
const words = [basename(cwd), basename(dirname(cwd))];
writeFileSync(out, JSON.stringify({ title: words.join(" ") + " reply check", needsRefinement: false }));
process.stdout.write(JSON.stringify({ calledIn: cwd, words }) + "\n");
`;
