import { expect, it } from "vite-plus/test";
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
  });
  expect(outside).not.toHaveProperty("extraArgs");
});
