import { describe, expect, it } from "vite-plus/test";

import { relayKey } from "../enrolmentStore";
import { parseRoleKey, roleKeyOf } from "./role";

const env = "desk" as never;
const byRelay = {
  [relayKey({ environmentId: env, relayOrigin: "" })]: { main: "personal-main", projects: {} },
  [relayKey({ environmentId: env, relayOrigin: "https://relay.test" })]: {
    main: "company-main",
    projects: { billing: "billing-orch" },
  },
} as never;
const at = (threadId: string) => ({ environmentId: env, threadId }) as never;

describe("the orchestrator role of a thread", () => {
  it("is main in Personal and in a company, and project with its project", () => {
    expect(parseRoleKey(env, roleKeyOf(byRelay, at("personal-main")))).toMatchObject({
      role: "main",
      relayOrigin: "",
      projectId: null,
    });
    expect(parseRoleKey(env, roleKeyOf(byRelay, at("company-main")))).toMatchObject({
      role: "main",
      relayOrigin: "https://relay.test",
    });
    expect(parseRoleKey(env, roleKeyOf(byRelay, at("billing-orch")))).toMatchObject({
      role: "project",
      relayOrigin: "https://relay.test",
      projectId: "billing",
    });
  });
  it("is none in an ordinary thread, and none on another machine", () => {
    expect(roleKeyOf(byRelay, at("ordinary"))).toBeNull();
    expect(
      roleKeyOf(byRelay, {
        environmentId: "elsewhere" as never,
        threadId: "company-main" as never,
      }),
    ).toBeNull();
    expect(parseRoleKey(env, null)).toBeNull();
  });
});
