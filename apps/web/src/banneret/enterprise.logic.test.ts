import type { BanneretEnrolmentView, BanneretWorkspace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canForget,
  cleanLogin,
  connectedLine,
  loginOrUnknown,
  loginSuffix,
  canJoinAgain,
  countdown,
  differingRelayLabel,
  enrolmentLine,
  forgetNotice,
  healthLine,
  isKnownSectionKind,
  isValidMachineLabel,
  joinAgainNotice,
  joinDetails,
  lastResultMessage,
  letterAvatar,
  machineListBlock,
  machineStatus,
  machineLabelFrom,
  needsItemLabel,
  pendingJoins,
  peerUpdateMessage,
  remoteUrlsOf,
  revokedMessage,
  wizardStep,
} from "./enterprise.logic";

it("distinguishes older and missing status RPCs from unavailable peers", () => {
  expect(peerUpdateMessage("0.1.1218", false)).toBe("Update needed to read its status (v0.1.1218)");
  expect(peerUpdateMessage("0.1.1224", false)).toBeNull();
  expect(peerUpdateMessage("0.1.1300", true)).toBe("Update needed to read its status (v0.1.1300)");
  expect(peerUpdateMessage(undefined, false)).toBeNull();
});

const workspace: BanneretWorkspace = {
  id: "ent-0123456789abcdef",
  name: "Example Company",
  kind: "enterprise",
  projectKeys: [],
  relay: { origin: "https://relay.example.com", displayName: "Example Company" },
  updatedAt: "2026-11-26T10:00:00.000Z",
};

const joined = (overrides: Partial<BanneretEnrolmentView> = {}): BanneretEnrolmentView => ({
  state: "configured",
  workspaceId: workspace.id,
  relayOrigin: "https://relay.example.com",
  displayName: "Example Company",
  machineId: "m_1",
  label: "Ada laptop",
  me: {
    login: "ada-example",
    id: "p_me",
    permissions: ["relay.admin"],
    role: { id: "founder", name: "Founder" },
    admission: "member" as const,
  },
  ...overrides,
});

/** A view of the test relay with only the given fields besides its identity. */
const at = (fields: Pick<BanneretEnrolmentView, "state"> & Partial<BanneretEnrolmentView>) => ({
  workspaceId: workspace.id,
  relayOrigin: "https://relay.example.com",
  ...fields,
});

describe("wizardStep", () => {
  it.each([
    [null, "address"],
    [{ state: "none" }, "address"],
    [{ state: "none", reason: "code_expired" }, "address"],
    [{ state: "none", reason: "code_expired", label: "Laptop", kind: "laptop" }, "expired"],
    [{ state: "none", reason: "too_many_attempts", label: "Laptop", kind: "laptop" }, "address"],
    [{ state: "requested" }, "code"],
    [{ state: "awaiting_approval" }, "awaiting"],
    [{ state: "approved" }, "finishing"],
    [{ state: "configured", health: "healthy" }, "connected"],
    [{ state: "configured", health: "unreachable" }, "connected"],
    [{ state: "configured", health: "refused" }, "address"],
    [{ state: "configured", health: "unknown_machine" }, "address"],
    [{ state: "configured", health: "invalid_capabilities" }, "address"],
    [{ state: "approved", health: "invalid_capabilities" }, "address"],
    [{ state: "revoked" }, "revoked"],
  ] as const)("maps %j to %s", (view, step) => {
    expect(wizardStep(view === null ? null : at(view))).toBe(step);
  });
});

describe("lastResultMessage", () => {
  it("names the login returned with a staff refusal", () => {
    expect(
      lastResultMessage(at({ state: "none", reason: "not_staff", refusedLogin: "other" })),
    ).toBe("That account is not on the company's staff list. Relay sign-in: other.");
  });
  it.each([
    ["cancelled", "Joining was cancelled."],
    ["declined", "An approver declined this machine. Relay sign-in: Not available."],
    ["not_staff", "That account is not on the company's staff list. Relay sign-in: Not available."],
    [
      "network_identity_mismatch",
      "The sign-in did not come from your registered network. Relay sign-in: Not available.",
    ],
    [
      "environment_enrolled",
      "Another person has already joined this machine. They must remove it first. Relay sign-in: Not available.",
    ],
    ["code_expired", "The code expired before it was confirmed. Join again."],
    ["too_many_attempts", "Too many wrong codes were typed. Join again."],
    ["approval_expired", "No approver approved this machine in time. Join again."],
    ["not_found", "The relay no longer knows this request. Join again."],
    ["token_lost", "Approved, but this Hub lost the token. Join again."],
    ["key_lost", "This Hub lost its machine key. Join again."],
    ["left", "You left the company. This machine is no longer joined."],
    [
      "forgotten",
      "This machine was forgotten here. A company admin must still remove it on the relay.",
    ],
  ])("says why for %s", (reason, message) => {
    expect(lastResultMessage(at({ state: "none", reason }))).toBe(message);
  });

  it.each([
    [
      "outside_grant_lost",
      "GitHub no longer lists you as a collaborator on an approved repository.",
    ],
    ["outside_entry_removed", "Your account was removed from the outside collaborator list."],
    ["outside_2fa_off", "The organization no longer requires two-factor authentication."],
    ["outside_identity_mismatch", "Your network account does not match the registered account."],
  ])("names the refused account and says why for %s", (reason, why) => {
    expect(lastResultMessage(at({ state: "none", reason, refusedLogin: "rosa-dev" }))).toBe(
      `Signed in as rosa-dev. Access refused. ${why} Ask a company admin.`,
    );
  });

  it("says the company no longer knows the machine after a relay reset, not that you left", () => {
    const message =
      "Example Company no longer knows this machine (the relay may have been reset). Join again.";
    expect(lastResultMessage(at({ state: "none", reason: "unknown_machine", message }))).toBe(
      message,
    );
    expect(lastResultMessage(at({ state: "none", reason: "unknown_machine" }))).toBe(
      "The company no longer knows this machine (the relay may have been reset). Join again.",
    );
  });

  it("falls back to the relay's words, then a generic line, for an unknown reason", () => {
    expect(lastResultMessage(at({ state: "none", reason: "refused", message: "Nope." }))).toBe(
      "Nope.",
    );
    expect(lastResultMessage(at({ state: "none", reason: "something_new" }))).toBe(
      "Joining did not finish. Try again.",
    );
  });

  it("says nothing without a last result or outside none", () => {
    expect(lastResultMessage(null)).toBeNull();
    expect(lastResultMessage(at({ state: "none" }))).toBeNull();
    expect(lastResultMessage(at({ state: "requested", reason: "declined" }))).toBeNull();
  });
});

describe("revokedMessage", () => {
  it("names the company, or says the machine was replaced", () => {
    expect(
      revokedMessage(at({ state: "revoked", displayName: "Example Company", reason: "removed" })),
    ).toBe("This machine was removed from Example Company");
    expect(
      revokedMessage(at({ state: "revoked", displayName: "Example Company", reason: "replaced" })),
    ).toBe("This machine was replaced by a newer enrolment");
  });
});

describe("pendingJoins", () => {
  it("keeps every join in progress that has no live workspace yet", () => {
    const other = (state: BanneretEnrolmentView["state"]) =>
      at({ state, workspaceId: "ent-ffffffffffffffff", relayOrigin: "https://other.example" });
    expect(pendingJoins([at({ state: "requested" }), other("awaiting_approval")], [])).toEqual([
      at({ state: "requested" }),
      other("awaiting_approval"),
    ]);
    // A rejoin whose workspace exists shows on that workspace's own row instead.
    expect(pendingJoins([at({ state: "requested" })], [workspace])).toEqual([]);
    expect(
      pendingJoins([at({ state: "requested" })], [{ ...workspace, deleted: true }]),
    ).toHaveLength(1);
    expect(pendingJoins([joined(), other("none"), other("revoked")], [])).toEqual([]);
  });
});

describe("joinDetails", () => {
  it("lists what support matches to pairings list, leaving out what is not known", () => {
    const view = at({ state: "requested", pairingId: "pr_1" });
    expect(
      joinDetails(view, { environmentId: "env-1", hostname: "ada-laptop", hubVersion: "0.1.1" }),
    ).toBe(
      "Relay: https://relay.example.com\nPairing: pr_1\nEnvironment: env-1\nHostname: ada-laptop\nHub version: 0.1.1",
    );
    expect(joinDetails(at({ state: "requested" }), null)).toBe("Relay: https://relay.example.com");
  });
});

describe("enrolmentLine", () => {
  it("says a workspace from another machine is not joined here", () => {
    expect(enrolmentLine(workspace, null)).toEqual({
      tone: "muted",
      text: "Not joined on this machine · Join",
    });
    expect(enrolmentLine(workspace, at({ state: "none" }))).toEqual({
      tone: "muted",
      text: "Not joined on this machine · Join",
    });
    expect(enrolmentLine(workspace, joined({ workspaceId: "ent-ffffffffffffffff" })).text).toBe(
      "Not joined on this machine · Join",
    );
  });

  it.each([
    [{ state: "requested" }, "warn", "Waiting for sign-in"],
    [
      { state: "requested", confirmCode: "ABCD2345" },
      "warn",
      "Waiting for sign-in · code ABCD2345",
    ],
    [{ state: "awaiting_approval" }, "warn", "Waiting for an approver"],
    [{ state: "approved" }, "muted", "Finishing setup…"],
    [{ health: "healthy" }, "ok", "Signed in as ada-example \u00b7 Founder"],
    [
      {
        health: "healthy",
        me: {
          login: " ",
          id: "p_me",
          permissions: ["relay.admin"],
          role: { id: "founder", name: "Founder" },
          admission: "member" as const,
        },
      },
      "ok",
      "Connected \u00b7 Founder",
    ],
    [
      {
        health: "healthy",
        me: {
          login: "ada-example",
          id: "p_me",
          permissions: [],
          role: { id: "", name: "" },
          admission: "member" as const,
        },
      },
      "ok",
      "Signed in as ada-example",
    ],
    [{ health: "healthy", me: undefined }, "ok", "Connected"],
    [{ health: "unreachable" }, "warn", "Cannot reach relay.example.com"],
    [{ health: "clock_wrong" }, "warn", "This machine's clock is wrong"],
    [{ health: "refused" }, "error", "The relay refused this machine. Relay account: ada-example."],
    [
      { health: "unknown_machine" },
      "error",
      "Example Company no longer knows this machine (the relay may have been reset). Join again.",
    ],
    [
      { health: "forbidden" },
      "error",
      "The relay does not allow this machine. Relay account: ada-example.",
    ],
    [
      { health: "invalid_capabilities" },
      "error",
      "Could not verify the relay’s settings. Join again to get a replacement approval",
    ],
    [{ health: "invalid_reply" }, "error", "The relay's answers do not match this version"],
    [{}, "muted", "Checking the connection…"],
    [{ state: "approved", health: "unreachable" }, "warn", "Cannot reach relay.example.com"],
    [
      { state: "approved", health: "invalid_reply" },
      "error",
      "The relay's answers do not match this version",
    ],
    [
      { state: "revoked", reason: "removed" },
      "error",
      "This machine was removed from Example Company",
    ],
    [
      { state: "revoked", reason: "replaced" },
      "error",
      "This machine was replaced by a newer enrolment",
    ],
  ] as const)("shows %j as %s: %s", (overrides, tone, text) => {
    expect(enrolmentLine(workspace, joined(overrides))).toEqual({ tone, text });
  });

  it("says since when the relay is unreachable", () => {
    const line = enrolmentLine(
      workspace,
      joined({ health: "unreachable", unreachableSince: "2026-11-26T10:00:00.000Z" }),
    );
    expect(line.text).toMatch(/^Cannot reach relay\.example\.com since /);
  });
});

describe("helpers", () => {
  it("offers forget only while the relay cannot confirm", () => {
    expect(canForget(joined({ health: "healthy" }))).toBe(false);
    expect(canForget(joined())).toBe(false);
    expect(canForget(joined({ health: "unreachable" }))).toBe(true);
    expect(canForget(joined({ health: "refused" }))).toBe(true);
    expect(canForget(at({ state: "revoked" }))).toBe(false);
    expect(canForget(joined({ state: "approved" }))).toBe(false);
    expect(canForget(joined({ state: "approved", health: "forbidden" }))).toBe(true);
  });

  it("offers Join again only after a 401 refusal", () => {
    expect(canJoinAgain(joined({ health: "refused" }))).toBe(true);
    expect(canJoinAgain(joined({ health: "unknown_machine" }))).toBe(true);
    expect(canJoinAgain(joined({ health: "forbidden" }))).toBe(false);
    expect(canJoinAgain(joined({ health: "invalid_capabilities" }))).toBe(true);
    expect(canJoinAgain(joined({ state: "approved", health: "invalid_capabilities" }))).toBe(true);
    expect(canJoinAgain(joined({ state: "approved", health: "refused" }))).toBe(true);
    expect(canJoinAgain(null)).toBe(false);
  });

  it("says why the wizard offers Join again", () => {
    expect(joinAgainNotice(joined({ health: "unknown_machine" }))).toBe(
      "Example Company no longer knows this machine (the relay may have been reset). Join again.",
    );
    expect(joinAgainNotice(joined({ health: "refused" }))).toBe(
      "The relay refused this machine. Join again to replace it. Relay account: ada-example.",
    );
    // A relay that sent an empty login: never "Relay account: ." with nothing named.
    const refused = joined({ health: "refused" });
    const blank = { ...refused, me: { ...refused.me!, login: "" } };
    expect(joinAgainNotice(blank)).toContain("Relay account: Not available.");
    expect(healthLine(blank).text).toBe(
      "The relay refused this machine. Relay account: Not available.",
    );
    expect(forgetNotice(blank)).toContain("Relay account: Not available.");
    expect(joinAgainNotice(joined({ health: "invalid_capabilities" }))).toContain(
      "Join again to get a replacement approval",
    );
  });

  it.each([
    ["unreachable", "The relay cannot be reached."],
    [
      "unknown_machine",
      "Example Company no longer knows this machine (the relay may have been reset), so it cannot confirm that it left.",
    ],
    ["refused", "The relay refused this machine, so it cannot confirm that it left."],
    ["forbidden", "The relay does not allow this machine to remove itself."],
    ["clock_wrong", "This machine's clock is wrong, so the relay would reject its calls."],
    ["invalid_capabilities", "Could not verify the relay’s settings, so this machine keeps"],
    ["invalid_reply", "The relay's answers do not match this version of Banneret Hub."],
  ] as const)("explains forgetting while %s", (health, opening) => {
    const notice = forgetNotice(joined({ health }));
    expect(notice?.startsWith(opening)).toBe(true);
    expect(notice).toContain("a company admin must then remove it on the relay");
  });

  it("says nothing about forgetting while healthy", () => {
    expect(forgetNotice(joined({ health: "healthy" }))).toBeNull();
    expect(forgetNotice(joined())).toBeNull();
  });

  it("counts down minutes and seconds, stopping at zero", () => {
    const now = Date.parse("2026-11-26T10:00:00Z");
    expect(countdown("2026-11-26T10:09:41Z", now)).toBe("9:41");
    expect(countdown("2026-11-26T09:59:00Z", now)).toBe("0:00");
    expect(countdown(undefined, now)).toBe("");
  });

  it("shows unknown needs kinds as a generic row and skips unknown sections", () => {
    expect(needsItemLabel("mention")).toEqual({ label: "Mention", generic: false });
    expect(needsItemLabel("brand_new_kind")).toEqual({ label: "Item", generic: true });
    expect(isKnownSectionKind("today")).toBe(true);
    expect(isKnownSectionKind("brand_new_section")).toBe(false);
  });

  it("draws a letter avatar instead of fetching an icon", () => {
    expect(letterAvatar("example company")).toBe("E");
    expect(letterAvatar("  <img src=x>")).toBe("I");
    expect(letterAvatar("")).toBe("?");
  });

  it("makes machine labels the relay accepts", () => {
    expect(machineLabelFrom("Ada's MacBook Pro")).toBe("Ada s MacBook Pro");
    expect(machineLabelFrom("—")).toBe("My machine");
    expect(isValidMachineLabel("Ada laptop")).toBe(true);
    expect(isValidMachineLabel("<img src=x onerror=alert(1)>")).toBe(false);
  });

  it("collects git remotes, never folders", () => {
    expect(
      remoteUrlsOf([
        { repositoryIdentity: null },
        {
          repositoryIdentity: {
            canonicalKey: "github.com/example-org/app",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "git@github.com:example-org/app.git",
            },
          },
        },
        {
          repositoryIdentity: {
            canonicalKey: "github.com/example-org/app",
            locator: {
              source: "git-remote",
              remoteName: "origin",
              remoteUrl: "git@github.com:example-org/app.git",
            },
          },
        },
      ]),
    ).toEqual(["git@github.com:example-org/app.git"]);
  });
});

describe("login copy", () => {
  it("names the person and role", () => {
    expect(connectedLine({ login: "ada-example", role: { name: "Founder" } })).toBe(
      "Signed in as ada-example \u00b7 Founder",
    );
  });

  it("drops an empty or whitespace login but keeps the role", () => {
    expect(connectedLine({ login: "", role: { name: "Founder" } })).toBe(
      "Connected \u00b7 Founder",
    );
    expect(connectedLine({ login: "  \t", role: { name: "Staff" } })).toBe(
      "Connected \u00b7 Staff",
    );
  });

  it("drops a missing role", () => {
    expect(connectedLine({ login: "ada-example", role: { name: "" } })).toBe(
      "Signed in as ada-example",
    );
    expect(connectedLine({ login: "", role: { name: "" } })).toBe("Connected");
    expect(connectedLine(undefined)).toBe("Connected");
  });

  it("never leaves a dangling separator for other people", () => {
    expect(cleanLogin("  ada ")).toBe("ada");
    expect(cleanLogin("   ")).toBe("");
    expect(loginOrUnknown("")).toBe("Unknown");
    expect(loginOrUnknown("ada")).toBe("ada");
    expect(loginSuffix("from", "ada")).toBe(" \u00b7 from ada");
    expect(loginSuffix("from", " ")).toBe("");
    expect(loginSuffix("claimed by", undefined)).toBe("");
  });
});

describe("differingRelayLabel", () => {
  const joined = { state: "configured", label: "Ada s laptop" } as const;

  it("names the relay's label only when a joined machine is called something else here", () => {
    expect(differingRelayLabel("Travel laptop", joined)).toBe("Ada s laptop");
    expect(differingRelayLabel(" Ada s laptop ", joined)).toBeNull();
  });

  it("says nothing for a machine that has not joined", () => {
    expect(differingRelayLabel("Travel laptop", undefined)).toBeNull();
    expect(
      differingRelayLabel("Travel laptop", { state: "revoked", label: "Ada s laptop" }),
    ).toBeNull();
  });
});

describe("machineListBlock", () => {
  it.each([
    ["unreachable", "relay unreachable"],
    ["refused", "the relay refused this machine"],
    ["forbidden", "the relay does not allow this machine"],
    ["clock_wrong", "this machine's clock is off"],
    ["unknown_machine", "the relay no longer knows this machine"],
    ["invalid_reply", "the relay's answers don't match this version of Banneret Hub"],
    ["invalid_capabilities", "the relay's settings could not be verified"],
  ] as const)("says why no machines are listed while the relay is %s", (health, reason) => {
    expect(machineListBlock(health)?.reason).toBe(reason);
  });

  it.each([
    ["unreachable", false],
    ["refused", false],
    ["clock_wrong", false],
    ["unknown_machine", false],
    ["forbidden", true],
    ["invalid_reply", true],
    ["invalid_capabilities", true],
  ] as const)("knows whether a list can still come while the relay is %s", (health, may) => {
    expect(machineListBlock(health)?.mayStillList).toBe(may);
  });

  it("gives no reason while the relay lists them", () => {
    expect(machineListBlock("healthy")).toBeNull();
    expect(machineListBlock("outside_check_pending")).toBeNull();
    expect(machineListBlock(undefined)).toBeNull();
  });
});

describe("machineStatus", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const machine = { connected: true, lastHeardAt: "2026-12-11T11:55:00Z" };

  it("does not say Connected while the relay is unreachable, and says when it was last seen", () => {
    expect(machineStatus(machine, true, now)).toBe("Unknown: relay unreachable, last seen 5m ago");
    expect(machineStatus({ connected: false, lastHeardAt: null }, true, now)).toBe(
      "Unknown: relay unreachable",
    );
  });

  it("shows what the relay says once it is reachable again", () => {
    expect(machineStatus(machine, false, now)).toBe("Connected");
    expect(machineStatus({ ...machine, connected: false }, false, now)).toBe("Not heard from");
  });

  it("keeps a removed machine removed, reachable or not", () => {
    const removed = { ...machine, revokedAt: "2026-12-10T00:00:00Z" };
    expect(machineStatus(removed, true, now)).toBe("Removed");
    expect(machineStatus(removed, false, now)).toBe("Removed");
  });
});
