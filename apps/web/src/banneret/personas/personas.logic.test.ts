import type { PersonaHubGrant, PersonaHubItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  bundleTools,
  delegationDraft,
  delegationsFrom,
  delegationText,
  isBundleSettings,
  toolText,
  dutyLine,
  dutySummary,
  watchMinutesTyped,
  expiryText,
  grantConditions,
  grantScope,
  leadAction,
  permissionLabel,
  personaAbilities,
  refusalMessage,
  activityLabel,
  bundleStatus,
  modelLines,
  modelText,
  repositoryLines,
  requestTypeId,
  tierChoices,
} from "./personas.logic";

const ada = { id: "p_ada", login: "ada" };
const kim = { id: "p_kim", login: "kim" };
const base = { id: "release-guide", name: "Release guide", ready: true } as const;
const unheld: PersonaHubItem = { ...base, duty: { kind: "unheld" } };
const held = (
  kind: "you" | "elsewhere" | "other",
  stale = false,
  usagePercent?: number,
): PersonaHubItem => ({
  ...base,
  duty: {
    kind,
    holder: kind === "other" ? kim : ada,
    expiresAt: "2026-12-04T10:00:00Z",
    stale,
    ...(usagePercent !== undefined && { usagePercent }),
  },
});
const all = personaAbilities({ dutyTimeoutSeconds: 60, permissions: ["assume", "approve"] })!;

describe("personaAbilities", () => {
  it("is off without the capability and reads only the listed permissions", () => {
    expect(personaAbilities(undefined)).toBeNull();
    expect(personaAbilities({ dutyTimeoutSeconds: 60, permissions: [] })).toEqual({
      use: false,
      assume: false,
      approve: false,
      reports: false,
      manage: false,
    });
    expect(all).toEqual({
      use: false,
      assume: true,
      approve: true,
      reports: false,
      manage: false,
    });
  });
});

describe("duty", () => {
  it("names the holder, the stale bundle and a shared usage figure", () => {
    expect(dutyLine(unheld)).toEqual({ text: "No one on duty", tone: "muted" });
    expect(dutyLine({ ...unheld, releasedForUsage: true })).toEqual({
      text: "Usage exhausted · Duty released",
      tone: "warn",
    });
    expect(dutyLine(held("you"))).toEqual({ text: "On duty · You", tone: "good" });
    expect(dutyLine(held("other", false, 40))).toEqual({
      text: "On duty · kim · 40% used",
      tone: "good",
    });
    expect(dutyLine(held("you", true))).toEqual({ text: "Bundle out of date · You", tone: "warn" });
    expect(dutyLine(held("elsewhere")).text).toBe("On duty · You, on another machine");
  });

  it("offers one lead action: assume when free, load the approved version when stale", () => {
    expect(leadAction(unheld, all)).toBe("assume");
    expect(leadAction(held("you", true), all)).toBe("reload");
    expect(leadAction(held("you"), all)).toBeNull();
    expect(leadAction(held("other"), all)).toBeNull();
    expect(leadAction({ ...unheld, ready: false }, all)).toBeNull();
    expect(leadAction(unheld, { ...all, assume: false })).toBeNull();
  });

  it("leads with a personal chat once someone holds the duty", () => {
    const user = { ...all, use: true };
    expect(leadAction(unheld, user)).toBe("assume");
    expect(leadAction(held("you"), user)).toBe("chat");
    expect(leadAction(held("other"), user)).toBe("chat");
    expect(leadAction({ ...unheld, ready: false }, user)).toBeNull();
  });
});

describe("refusalMessage", () => {
  it("explains refusals and leaves answers alone", () => {
    expect(refusalMessage({ kind: "held" })).toBe(
      "Someone else assumed this persona's duty first.",
    );
    expect(refusalMessage({ kind: "closed" })).toBe("Someone else already decided this.");
    expect(refusalMessage({ kind: "decided" })).toBeNull();
    expect(refusalMessage({ kind: "catalog", items: [] })).toBeNull();
  });
});

describe("grants", () => {
  const grant: PersonaHubGrant = {
    id: "g1",
    permission: "board.signOff",
    requestId: "r1",
    operator: kim,
    requester: ada,
    expiresAt: "2026-12-04T10:30:00Z",
    scope: {
      kind: "pull_request",
      repository: "github.com/example-org/example-app",
      number: 48,
      head: "b57c3d2918a4c4ae80d3cb5e406c8af756d20275",
    },
    conditions: ["checks_passed", "review_clear", "requester_role:maintainer", "later_kind"],
  };

  it("shows the pull request, its head, the conditions and the expiry in words", () => {
    expect(grantScope(grant)).toBe("Pull request #48 in example-org/example-app at b57c3d2");
    expect(grantConditions(grant)).toBe(
      "Only while checks pass, the review is clear, the requester has the maintainer role and a company condition holds.",
    );
    expect(grantConditions({ ...grant, conditions: [] })).toBeNull();
    const now = Date.parse("2026-12-04T10:00:00Z");
    expect(expiryText(grant.expiresAt, now)).toBe("Expires in 30 minutes");
    expect(expiryText("2026-12-04T13:00:00Z", now)).toBe("Expires in 3 hours");
    expect(expiryText("2026-12-04T09:00:00Z", now)).toBe("Expired");
    expect(permissionLabel(grant.permission)).toBe("Sign off");
  });
});

describe("settings", () => {
  const settings = {
    personaId: "release-guide",
    name: "Release guide",
    models: [
      { provider: "codex", id: "small" },
      { provider: "codex", id: "medium" },
      { provider: "codex", id: "large" },
    ],
    minimumTier: null,
    repositories: [],
    rules: [],
    delegations: [],
    bufferWhileHeld: false,
    showUsage: false,
    approvedVersion: 7,
    pending: { bundleHash: "b8", version: 8 },
    bundle: null,
    earlierVersions: [],
    proposals: [],
    activity: [],
  };

  it("says which version is approved and which waits for review", () => {
    expect(bundleStatus(settings)).toBe("Version 7 approved · Version 8 ready for review");
    expect(bundleStatus({ ...settings, pending: null })).toBe("Version 7 approved");
    expect(bundleStatus({ ...settings, approvedVersion: null, pending: null })).toBe(
      "No version yet",
    );
  });

  it("takes 15 minutes or more between checks, or none", () => {
    expect(watchMinutesTyped(" 60 ")).toBe(60);
    expect(watchMinutesTyped("")).toBeNull();
    for (const typed of ["14", "0", "-30", "15.5", "an hour"])
      expect(watchMinutesTyped(typed)).toBeUndefined();
  });

  it("says that the relay does not enforce where work runs", () => {
    expect(dutySummary({ watchMinutes: null, runsOn: "any" })).toBe(
      "No scheduled check. Work runs on whichever machine holds the duty.",
    );
    expect(dutySummary({ watchMinutes: 60, runsOn: "shared" })).toBe(
      "A scheduled check every 60 minutes. Work runs only while a shared machine holds the duty. The relay does not enforce this.",
    );
  });

  it("offers one tier for each listed model", () => {
    expect(tierChoices(settings)).toEqual([1, 2, 3]);
  });

  it("reads the typed models in tier order, and refuses a line that names no provider", () => {
    const typed = " codex/small \n\nclaudeAgent/vendor/large\ncodex/small";
    expect(modelLines(typed)).toEqual([
      { provider: "codex", id: "small" },
      { provider: "claudeAgent", id: "vendor/large" },
    ]);
    expect(modelLines(modelText(settings.models))).toEqual(settings.models);
    expect(modelLines("")).toEqual([]);
    for (const line of ["small", "/small", "codex/"]) expect(modelLines(line)).toBeNull();
  });

  it("reads typed repositories and request types as the relay's ids", () => {
    expect(
      repositoryLines(
        "https://github.com/Example-Org/app.git\n\n github.com/example-org/docs/ \ngithub.com/example-org/docs",
      ),
    ).toEqual(["github.com/example-org/app", "github.com/example-org/docs"]);
    expect(requestTypeId("Release review!")).toBe("release-review");
    expect(requestTypeId("  ")).toBe("");
  });

  it("names a recorded tool and an action it does not know", () => {
    const entry = { id: "a1", operator: ada, requester: kim, at: "2026-01-01T00:00:00Z" };
    expect(activityLabel({ ...entry, action: "tool_used", tool: "web_search" })).toBe(
      "Used the web search tool",
    );
    expect(activityLabel({ ...entry, action: "assume" })).toBe("Assumed duty");
    expect(activityLabel({ ...entry, action: "something_new" })).toBe("something new");
  });
});

describe("a persona's bundle as it is edited", () => {
  const row = { name: " release.merge ", repositoryAccess: true, permission: "  " };

  it("keeps a tool's permission only when one is typed", () => {
    expect(bundleTools([row])).toEqual([{ name: "release.merge", repositoryAccess: true }]);
    expect(bundleTools([{ ...row, permission: "merge.approve" }])).toEqual([
      { name: "release.merge", repositoryAccess: true, permission: "merge.approve" },
    ]);
  });

  it("saves no list with an unnamed or repeated tool", () => {
    expect(bundleTools([row, { ...row, name: "" }])).toBeNull();
    expect(bundleTools([row, { ...row, name: "release.merge" }])).toBeNull();
  });

  it("shows a reviewer what each tool needs", () => {
    expect(
      toolText({ name: "release.merge", repositoryAccess: true, permission: "merge.approve" }),
    ).toBe("release.merge · works on a repository · needs merge.approve");
    expect(toolText({ name: "banneret_needs_you", repositoryAccess: false })).toBe(
      "banneret_needs_you",
    );
  });

  it("takes settings only as one JSON object, or none", () => {
    expect(["", "  ", '{"maxReviewRounds": 2}'].map(isBundleSettings)).toEqual([true, true, true]);
    expect(["[2]", "2", "null", "{rounds: 2}"].map(isBundleSettings)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("what a persona may delegate", () => {
  const delegation = {
    permission: "merge.approve",
    conditions: [
      { kind: "checks_passed" as const },
      { kind: "requester_role" as const, role: "staff" },
    ],
  };

  it("keeps every condition through the editor", () => {
    expect(delegationsFrom([delegationDraft(delegation)])).toEqual([delegation]);
  });

  it("saves no list with an unnamed or repeated permission", () => {
    const draft = delegationDraft(delegation);
    expect(delegationsFrom([{ ...draft, permission: " " }])).toBeNull();
    expect(delegationsFrom([draft, { ...draft, permission: " merge.approve " }])).toBeNull();
  });

  it("reads as a sentence", () => {
    expect(delegationText(delegation, () => "Staff")).toBe(
      "merge.approve · only while checks pass and the requester has the Staff role",
    );
    expect(delegationText({ permission: "deploy.run", conditions: [] }, String)).toBe(
      "deploy.run · no conditions",
    );
  });
});
