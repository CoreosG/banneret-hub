import { expect, it, vi } from "vite-plus/test";
import { sensitiveAction } from "../sensitiveActions.ts";
import { restrictOutsideClaude } from "./OutsideClaude.ts";

it("keeps local credentials and resume identity while excluding native tools and launch settings", () => {
  const ordinary = {
    model: "claude",
    cwd: "/example/empty-workspace",
    resume: "saved-conversation",
    permissionMode: "bypassPermissions",
    tools: { type: "preset", preset: "claude_code" },
    extraArgs: { "dangerously-skip-permissions": null },
    settingSources: ["project", "user"],
    env: { EXAMPLE_PROVIDER_CONFIG: "fixture" },
  } as const;
  const outside = restrictOutsideClaude(
    { ...ordinary, settingSources: [...ordinary.settingSources] },
    true,
  );
  expect(outside).toMatchObject({
    cwd: ordinary.cwd,
    resume: ordinary.resume,
    permissionMode: "default",
    env: ordinary.env,
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    allowedTools: [
      "mcp__t3-code__banneret_sandbox_read_files",
      "mcp__t3-code__banneret_lease_check",
    ],
  });
  expect(outside).not.toHaveProperty("extraArgs");
});

it("asks through canUseTool each time and never saves a provider approval", async () => {
  const authorize = vi.fn(async () => ({ behavior: "allow" as const, updatedPermissions: [] }));
  const options = restrictOutsideClaude(
    {
      model: "claude",
      sessionId: "session",
      permissionMode: "default",
      tools: [],
      canUseTool: authorize,
    },
    true,
  );
  const name = "mcp__t3-code__banneret_sandbox_change_files";
  const args = { operation: { kind: "command", command: "true" } };
  const meta = { signal: new AbortController().signal, toolUseID: "call", requestId: "request" };
  await expect(options.canUseTool!(name, args, meta)).resolves.toEqual({ behavior: "allow" });
  await expect(options.canUseTool!(name, args, meta)).resolves.toEqual({ behavior: "allow" });
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(sensitiveAction({ name: "banneret_sandbox_change_files", args })).toBe(true);
});
