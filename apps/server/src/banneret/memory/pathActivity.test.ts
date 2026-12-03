import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { touchedPaths } from "./pathActivity.ts";

const command = (input: string) =>
  ({
    type: "turn-item.updated",
    payload: { type: "command_execution", status: "completed", input },
  }) as OrchestrationV2DomainEvent;

it("keeps basename and literal file arguments, excluding patterns and option values", () => {
  expect(
    touchedPaths(
      command('cat README.md; rg -g "apps/private/**" "a|b" apps/web/index.ts'),
      "/project",
    ),
  ).toEqual(["README.md", "apps/web/index.ts"]);
  expect(
    touchedPaths(
      command('Get-Content -LiteralPath "apps\\web\\my rule.md" -Tail 10'),
      "D:\\project",
    ),
  ).toEqual(["apps/web/my rule.md"]);
  expect(touchedPaths(command("echo apps/web/index.ts"), "/project")).toEqual([]);
});
