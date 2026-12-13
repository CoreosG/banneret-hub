// oxlint-disable effecttsgo/node-builtin-import -- isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { defaultNoteFade, parseNoteFade } from "./noteFade.ts";
import { withNotes } from "./store.ts";

const day = 86_400_000;

it("keeps the shipped days for anything unset, unreadable or out of order", () => {
  expect(parseNoteFade("{}")).toEqual(defaultNoteFade);
  expect(parseNoteFade("not json")).toEqual(defaultNoteFade);
  expect(parseNoteFade('{"staleDays":0}')).toEqual(defaultNoteFade);
  expect(parseNoteFade('{"staleDays":10,"archiveDays":20}')).toEqual({
    ...defaultNoteFade,
    staleDays: 10,
    archiveDays: 20,
  });
  // Archive before stale makes no sense: that pair stays as shipped, the other is taken.
  expect(parseNoteFade('{"staleDays":120,"skillStaleDays":5}')).toEqual({
    ...defaultNoteFade,
    skillStaleDays: 5,
  });
});

it("flags an unused note stale and then archived, at the days the machine sets", () => {
  const state = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "note-fade-"));
  try {
    const folder = NodePath.join(state, "banneret", "memory");
    NodeFS.mkdirSync(folder, { recursive: true });
    const file = NodePath.join(folder, "notes.sqlite");
    const add = (key: string, kind: "feedback" | "skill") =>
      withNotes(file, "project", 0, (store) => {
        const text =
          kind === "skill"
            ? `---\nname: ${key}\ndescription: The ${key} steps.\n---\nDo it.`
            : `The ${key} rule.`;
        store.propose({ key, text, kind, scope: "workspace", source: "chat" });
        store.review(key, store.list(true).find((n) => n.key === key)!.version, {
          kind: "confirm",
        });
      });
    add("lint", "feedback");
    add("release", "skill");
    const trustAt = (days: number) =>
      withNotes(file, "project", days * day, (store) =>
        Object.fromEntries(store.list(false).map((note) => [note.key, note.trust])),
      );
    expect(trustAt(44)).toEqual({ lint: "confirmed", release: "confirmed" });
    expect(trustAt(45)).toEqual({ lint: "stale", release: "confirmed" });
    expect(trustAt(90)).toEqual({ lint: "archived", release: "stale" });
    NodeFS.writeFileSync(
      NodePath.join(state, "banneret", "memory-fade.json"),
      '{"staleDays":10,"archiveDays":20,"skillStaleDays":200,"skillArchiveDays":300}',
    );
    expect(trustAt(9)).toEqual({ lint: "confirmed", release: "confirmed" });
    expect(trustAt(10)).toEqual({ lint: "stale", release: "confirmed" });
    expect(trustAt(90)).toEqual({ lint: "archived", release: "confirmed" });
  } finally {
    NodeFS.rmSync(state, { recursive: true, force: true });
  }
});
