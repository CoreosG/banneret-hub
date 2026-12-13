// oxlint-disable effecttsgo/node-builtin-import -- The fake CLI and its provider home live inside the disposable scenario home.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { ProviderInstanceId } from "@t3tools/contracts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";

import { HUB_HOME } from "./hub.ts";
import { editSettings } from "./support.ts";

export const BUDGET_PROVIDER = ProviderInstanceId.make("regression-codex-usage");
export const BUDGET_MODEL = "fixture-model";

const peer = String.raw`
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.156.1");
  process.exit(0);
}
const model = {
  id: "fixture-model", model: "fixture-model", displayName: "Fixture model",
  description: "", hidden: false, isDefault: true, defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "" }],
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize" ? {
    userAgent: "codex/0.156.1", codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "linux",
  } : method === "account/read" ? {
    account: { type: "chatgpt", email: "fixture@example.invalid", planType: "pro" },
    requiresOpenaiAuth: true,
  } : method === "config/read" ? { config: {}, origins: {} }
    : method === "model/list" ? { data: [model], nextCursor: null }
    : method === "skills/list" ? { data: [] }
    : method === "account/rateLimits/read" ? {
      rateLimits: { planType: "pro", primary: { usedPercent: 10, windowDurationMins: 300 } },
    } : undefined;
  console.log(JSON.stringify(result === undefined
    ? { id, error: { code: -32601, message: "Method not found" } }
    : { id, result }));
}
`;

/** Publishes synthetic usage through Codex's normal probe. The CLI has no network client or agent runtime. */
export async function useBudgetProvider() {
  const homePath = NodePath.join(HUB_HOME, "budget-codex-home");
  await NodeFSP.mkdir(homePath, { recursive: true });
  const binaryPath = writeFakeCli({
    directory: NodePath.join(HUB_HOME, "bin"),
    name: BUDGET_PROVIDER,
    source: peer,
    env: { CODEX_HOME: homePath },
  });
  return editSettings((settings) => {
    settings.providerInstances = {
      ...(settings.providerInstances as Record<string, unknown>),
      [BUDGET_PROVIDER]: {
        driver: "codex",
        enabled: true,
        displayName: "Usage fixture",
        config: { setupMode: "existing", binaryPath, homePath },
      },
    };
  });
}
