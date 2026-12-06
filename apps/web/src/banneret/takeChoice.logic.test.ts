import { describe, expect, it } from "vite-plus/test";

import {
  draftFrom,
  takeLine,
  toChoice,
  validFolderName,
  whatOpens,
  type TakeDraft,
} from "./takeChoice.logic";

const start = (place: TakeDraft["place"], model: TakeDraft["model"] = null): TakeDraft => ({
  kind: "start_here",
  place,
  model,
});

describe("the choice the dialog opens on", () => {
  it("is the last one used, today's send when nothing was used, and claim only without an orchestrator", () => {
    expect(draftFrom({ kind: "claim_only" }, true).kind).toBe("claim_only");
    expect(draftFrom(null, true).kind).toBe("send_to_orchestrator");
    expect(draftFrom(null, false).kind).toBe("claim_only");
    expect(draftFrom({ kind: "send_to_orchestrator" }, true).kind).toBe("send_to_orchestrator");
    // Sending needs an orchestrator the workspace offers.
    expect(draftFrom({ kind: "send_to_orchestrator" }, false).kind).toBe("claim_only");
  });
  it("brings back the project or the new folder name", () => {
    expect(
      draftFrom({ kind: "start_here", place: { kind: "project", projectId: "p1" as never } }, true),
    ).toMatchObject({
      kind: "start_here",
      place: { kind: "project", projectId: "p1" },
    });
    expect(
      draftFrom({ kind: "start_here", place: { kind: "new_folder", name: "scratch" } }, false)
        .place,
    ).toEqual({
      kind: "new_folder",
      name: "scratch",
    });
    // A folder path is not offered by the dialog, so it is not brought back.
    expect(
      draftFrom({ kind: "start_here", place: { kind: "folder", path: "/x" } }, true).place,
    ).toEqual({ kind: "project", projectId: "" });
  });
});

describe("the choice sent", () => {
  it("needs a place for Start working here, and a valid folder name", () => {
    expect(toChoice(start({ kind: "project", projectId: "" }))).toBeNull();
    expect(toChoice(start({ kind: "new_folder", name: "a/b" }))).toBeNull();
    expect(toChoice(start({ kind: "new_folder", name: "   " }))).toBeNull();
    expect(toChoice(start({ kind: "new_folder", name: " notes " }))).toEqual({
      kind: "start_here",
      place: { kind: "new_folder", name: "notes" },
    });
  });
  it("carries the model and the machine only when named", () => {
    const model = { instanceId: "claude", model: "sonnet" } as never;
    expect(toChoice(start({ kind: "project", projectId: "p1" }, model), "desk")).toEqual({
      kind: "start_here",
      place: { kind: "project", projectId: "p1" },
      model,
      machine: "desk",
    });
    expect(toChoice(start({ kind: "project", projectId: "p1" }))).toEqual({
      kind: "start_here",
      place: { kind: "project", projectId: "p1" },
    });
  });
  it("sends the other two as they are", () => {
    expect(
      toChoice({ kind: "claim_only", place: { kind: "project", projectId: "" }, model: null }),
    ).toEqual({ kind: "claim_only" });
    expect(
      toChoice({
        kind: "send_to_orchestrator",
        place: { kind: "project", projectId: "" },
        model: null,
      }),
    ).toEqual({ kind: "send_to_orchestrator" });
  });
  it("judges folder names like the server", () => {
    expect(validFolderName("web notes")).toBe(true);
    expect(validFolderName("x".repeat(101))).toBe(false);
    expect(validFolderName("a\\b")).toBe(false);
  });
});

describe("what opens and what is left behind", () => {
  it("lists the chat, the note and the first turn", () => {
    expect(
      whatOpens({ where: "api-service", machine: "Build machine", branch: "chore/rotate-keys" }),
    ).toEqual([
      "A new chat in api-service",
      "The hand-off note, branch chore/rotate-keys and context already loaded",
      "The first turn starts now",
      "On Build machine",
    ]);
    expect(whatOpens({ where: "a new folder", machine: null, branch: null })).toHaveLength(3);
  });
  it("names what happened to the task, or why nothing did", () => {
    expect(
      takeLine({ destination: { kind: "sent", threadId: "t" as never, title: "Orchestrator" } })
        ?.text,
    ).toMatch(/^Sent to your orchestrator/);
    expect(
      takeLine({
        destination: {
          kind: "started",
          threadId: "t" as never,
          title: "x",
          projectId: "p" as never,
          projectTitle: "api-service",
        },
      })?.text,
    ).toMatch(/^Started in api-service/);
    expect(takeLine({ destination: { kind: "claimed" } })?.text).toMatch(
      /^Claimed\. Nothing was started/,
    );
    expect(takeLine({ handoffFailure: "no_orchestrator" })).toMatchObject({ tone: "warn" });
    expect(takeLine({ handoffFailure: "no_orchestrator" })?.text).toContain(
      "start working here or just claim it",
    );
    expect(takeLine({ handoffFailure: "no_place" })?.text).toContain("Nothing was started");
    expect(takeLine({})).toBeNull();
  });
});
