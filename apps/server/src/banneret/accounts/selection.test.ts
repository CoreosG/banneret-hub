import { describe, it, expect } from "vite-plus/test";
import {
  resolveWorkspaceProvider,
  chooseAccount,
  type ClaudeProfile,
  type AccountScope,
  type Binding,
} from "./selection.ts";

const a: AccountScope = {
  workspace: "a",
  enrolment: "a-machine",
  origin: "https://a.example.test",
  member: "ada",
};
const b = {
  workspace: "b",
  enrolment: "b-machine",
  origin: "https://b.example.test",
  member: "bob",
};
const personal = { workspace: null };
const studio: ClaudeProfile = {
  id: "studio",
  login: "ada@example.test",
  home: "claude:home:C:/fixture/studio",
  auth: "max",
  organization: "org-a",
};
const other = {
  ...studio,
  id: "other",
  home: "claude:home:C:/fixture/other",
  login: "bob@example.test",
};
const catalog = [studio, other];
const bindings: Binding[] = [
  { scope: a, profile: studio },
  { scope: b, profile: other },
];
describe("executing machine account policy", () => {
  it("routes implicit Claude to the recorded owner, holds transfers and refuses a direct override", () => {
    const decide = (scope: AccountScope | null, id: string, implicit = false) =>
      resolveWorkspaceProvider({ catalog, bindings, scope }, { id, implicit });
    expect(decide(a, "other", true)).toEqual({ id: "studio" });
    expect(decide(b, "other")).toEqual({ id: "other" });
    expect(decide(a, "other")).toEqual({ hold: "selection_conflict" });
    expect(decide(null, "studio")).toEqual({ hold: "workspace_unknown" });
    expect(decide({ ...a, enrolment: "linked-host" }, "studio")).toEqual({
      hold: "account_required",
    });
    expect(decide({ ...a, member: "new" }, "studio")).toEqual({ hold: "account_required" });
    expect(decide(personal, "studio")).toEqual({ hold: "account_required" });
  });
  it("refuses silent sharing by either login or real home, and keeps Clear sticky", () => {
    for (const alias of [
      { ...studio, id: "alias", home: "elsewhere" },
      { ...other, id: "alias", home: studio.home },
    ]) {
      expect(chooseAccount(bindings, personal, alias, false)).toEqual({ hold: "account_required" });
      expect(chooseAccount(bindings, personal, alias, true)).toMatchObject({
        scope: personal,
        profile: alias,
      });
    }
    const request = { id: "studio" };
    expect(
      resolveWorkspaceProvider({ scope: personal, catalog: [studio], bindings: [] }, request),
    ).toEqual({ id: "studio" });
    expect(
      resolveWorkspaceProvider(
        { scope: personal, catalog: [studio], bindings: [{ scope: personal, profile: null }] },
        request,
      ),
    ).toEqual({ hold: "account_required" });
    expect(
      resolveWorkspaceProvider(
        { scope: personal, catalog: [studio], bindings: [] },
        { ...request, transferred: true },
      ),
    ).toEqual({ hold: "account_required" });
  });
  it("does not follow login, organization, home or mode changes and never tries B on loss of A", () => {
    for (const change of [
      { login: "new@example.test" },
      { organization: "new-org" },
      { home: "another" },
      { auth: "pro" },
    ]) {
      expect(
        resolveWorkspaceProvider(
          { scope: a, catalog: [{ ...studio, ...change }, other], bindings },
          { id: "studio" },
        ),
      ).toEqual({ hold: "account_changed" });
    }
    expect(
      resolveWorkspaceProvider({ scope: a, catalog: [other], bindings }, { id: "studio" }),
    ).toEqual({ hold: "account_unavailable" });
    expect(
      resolveWorkspaceProvider({ scope: a, catalog, bindings }, { id: "studio", stopped: true }),
    ).toEqual({ hold: "usage_held" });
    expect(
      resolveWorkspaceProvider({ scope: a, catalog, bindings }, { id: "studio", history: other }),
    ).toEqual({ hold: "selection_conflict" });
  });
});
