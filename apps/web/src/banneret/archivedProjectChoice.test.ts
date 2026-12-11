import { describe, expect, it } from "vite-plus/test";

import {
  answerArchivedProject,
  askAboutArchivedProject,
  readArchivedProjectQuestion,
  resolveReAdd,
  type ArchivedProjectChoice,
} from "./archivedProjectChoice";

const open = { title: "App", archivedAt: null };
const archived = { title: "App", archivedAt: "2026-01-02T00:00:00.000Z" };
const answering = (choice: ArchivedProjectChoice | null) => async () => choice;
const unasked = async () => {
  throw new Error("asked");
};

describe("adding a folder", () => {
  it("creates or opens without asking when nothing is archived", async () => {
    expect(await resolveReAdd(undefined, unasked)).toEqual({ action: "create", startFresh: false });
    expect(await resolveReAdd(open, unasked)).toEqual({
      action: "open",
      project: open,
      restore: false,
    });
  });

  it("brings the archived project back when the person says so", async () => {
    expect(await resolveReAdd(archived, answering("restore"))).toEqual({
      action: "open",
      project: archived,
      restore: true,
    });
  });

  it("makes a new project on Start fresh", async () => {
    expect(await resolveReAdd(archived, answering("fresh"))).toEqual({
      action: "create",
      startFresh: true,
    });
  });

  it("does nothing when the question is dismissed", async () => {
    expect(await resolveReAdd(archived, answering(null))).toEqual({ action: "cancel" });
  });

  it("names the project asked about, and a newer question drops the older one", async () => {
    const first = askAboutArchivedProject("First");
    const second = askAboutArchivedProject("Second");
    expect(await first).toBeNull();
    expect(readArchivedProjectQuestion()?.title).toBe("Second");
    answerArchivedProject("fresh");
    expect(await second).toBe("fresh");
    expect(readArchivedProjectQuestion()).toBeNull();
  });
});
