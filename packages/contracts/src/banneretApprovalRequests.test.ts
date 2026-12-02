import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { ApprovalRequestInput } from "./banneretApprovalRequests.ts";

it("caps compact approval requests at 20,000 UTF-8 bytes", () => {
  const decode = Schema.decodeUnknownSync(ApprovalRequestInput);
  const input = {
    type: "release",
    projectKey: "sha256:" + "d".repeat(64),
    taskId: "release-task",
    changeUrl: "https://forge.example.org/example/app/pull/42",
    head: "b".repeat(40),
    steps: ["Publish the release notes."],
    evidence: ["https://forge.example.org/example/app/pull/42/files"],
    risks: "",
  };
  const room = 20_000 - JSON.stringify(input).length;
  const risks = "é".repeat(Math.floor(room / 2)) + "a".repeat(room % 2);
  expect(decode({ ...input, risks })).toMatchObject({ risks });
  expect(() => decode({ ...input, risks: risks + "a" })).toThrow();
});
