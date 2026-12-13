// oxlint-disable effecttsgo/node-builtin-import -- isolated SQLite fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { scanMemory } from "./files.ts";
import { moveBack, moveToPersonal } from "./promote.ts";
import { recoverMoves } from "./retarget.ts";
import { withNotes, type NoteStore, type Proposal } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

/** A company workspace's store, seen from the project "app", and the one Personal store. */
function world() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "promote-"));
  dirs.push(dir);
  const company = <T>(f: (s: NoteStore) => T, project = "app") =>
    withNotes(NodePath.join(dir, "company.sqlite"), project, 1000, f);
  const own = <T>(f: (s: NoteStore) => T) =>
    withNotes(
      NodePath.join(dir, "personal.sqlite"),
      "",
      1000,
      f,
      undefined,
      true,
      scanMemory,
      undefined,
      true,
    );
  const raw = {
    open: (f: (s: NoteStore) => unknown) => Effect.sync(() => company(f)),
    openPersonal: (f: (s: NoteStore) => unknown) => Effect.sync(() => own(f)),
    storeId: "company",
  } as never;
  const add = (
    key: string,
    kind: Proposal["kind"],
    extra: { scope?: "project" | "workspace"; pathGlobs?: string[]; project?: string } = {},
  ) =>
    company(
      (s) =>
        s.addNote({
          key,
          kind,
          scope: extra.scope ?? "workspace",
          text: `Note ${key} stands alone.`,
          ...(extra.pathGlobs ? { pathGlobs: extra.pathGlobs } : {}),
        }),
      extra.project,
    );
  const candidates = () => company((s) => s.promote.candidates());
  const pick = (...keys: string[]) => candidates().filter((note) => keys.includes(note.key));
  const where = (key: string) => ({
    company: company((s) => s.hasAny(key)),
    personal: own((s) => s.hasAny(key)),
  });
  return { company, own, raw, add, candidates, pick, where };
}

it("offers only confirmed notes about the person that name no project file", () => {
  const w = world();
  w.add("short-answers", "feedback");
  w.add("mornings", "user", { scope: "project", project: "other" });
  w.add("deploys", "project");
  w.add("migrations", "feedback", { pathGlobs: ["migrations/**"] });
  w.company((s) =>
    s.propose({
      key: "waiting",
      kind: "feedback",
      scope: "workspace",
      text: "Not confirmed yet.",
      source: "chat",
    }),
  );
  expect(w.candidates().map((note) => [note.key, note.about])).toEqual([
    ["mornings", "user"],
    ["short-answers", "feedback"],
  ]);
});

it.effect("moves only what was picked, answers the card, and Undo puts it all back", () =>
  Effect.gen(function* () {
    const w = world();
    w.add("short-answers", "feedback");
    w.add("mornings", "user", { scope: "project" });
    w.add("approvals", "feedback");
    expect(yield* moveToPersonal(w.raw, w.pick("short-answers", "mornings"))).toEqual([]);
    expect(w.where("short-answers")).toEqual({ company: false, personal: true });
    expect(w.where("mornings")).toEqual({ company: false, personal: true });
    expect(w.where("approvals")).toEqual({ company: true, personal: false });
    expect(w.company((s) => s.promote.answered())).toBe(true);

    expect(yield* moveBack(w.raw, ["short-answers", "mornings"])).toEqual([]);
    expect(w.where("short-answers")).toEqual({ company: true, personal: false });
    // A project note goes back to its project, still confirmed.
    expect(w.company((s) => s.list(false).find((n) => n.key === "mornings"))).toMatchObject({
      scope: "project",
      trust: "confirmed",
    });
    expect(w.company((s) => s.promote.answered())).toBe(false);
  }),
);

it.effect("leaves a note that changed or whose key is taken, and says which", () =>
  Effect.gen(function* () {
    const w = world();
    w.add("changed", "feedback");
    w.add("taken", "feedback");
    w.add("fine", "feedback");
    w.own((s) =>
      s.addNote({ key: "taken", kind: "feedback", scope: "personal", text: "Another note." }),
    );
    const picked = w.pick("changed", "taken", "fine");
    const stale = picked.map((n) => (n.key === "changed" ? { ...n, version: "older" } : n));
    expect(yield* moveToPersonal(w.raw, stale)).toEqual(["changed", "taken"]);
    expect(w.where("changed")).toEqual({ company: true, personal: false });
    expect(w.where("fine")).toEqual({ company: false, personal: true });
    expect(w.own((s) => s.list(false).find((n) => n.key === "taken")?.text)).toBe("Another note.");
  }),
);

it.effect("does not answer the card when nothing moved", () =>
  Effect.gen(function* () {
    const w = world();
    w.add("one", "feedback");
    expect(yield* moveToPersonal(w.raw, [{ key: "one", version: "older" }])).toEqual(["one"]);
    expect(w.company((s) => s.promote.answered())).toBe(false);
  }),
);

it.effect("never takes to the company a note it did not give, or words written since", () =>
  Effect.gen(function* () {
    const w = world();
    w.own((s) =>
      s.addNote({ key: "private", kind: "user", scope: "personal", text: "Only for me." }),
    );
    w.add("moved", "feedback");
    yield* moveToPersonal(w.raw, w.pick("moved"));
    const note = w.own((s) => s.list(false).find((n) => n.key === "moved"))!;
    w.own((s) => s.review("moved", note.version, { kind: "edit", text: "Edited in Personal." }));
    expect(yield* moveBack(w.raw, ["private", "moved"])).toEqual(["private", "moved"]);
    expect(w.where("private")).toEqual({ company: false, personal: true });
    expect(w.where("moved")).toEqual({ company: false, personal: true });
  }),
);

it.effect("reads the card right after a restart finishes a move or an Undo", () =>
  Effect.gen(function* () {
    const w = world();
    w.add("one", "feedback");
    const [note] = w.pick("one");
    // The move stopped after the source was marked, before Personal was written.
    w.company((s) => s.promote.leave("one", note!.version, "personal"));
    yield* recoverMoves(w.raw);
    expect(w.where("one")).toEqual({ company: false, personal: true });
    expect(w.company((s) => s.promote.answered())).toBe(true);

    // The Undo stopped at the same point on the way back.
    const left = w.company((s) => s.promote.left("one"))!;
    w.own((s) => s.promote.giveBack("one", left, "company"));
    yield* recoverMoves(w.raw);
    expect(w.where("one")).toEqual({ company: true, personal: false });
    expect(w.company((s) => s.promote.answered())).toBe(false);
  }),
);

it.effect("keeps 'Keep them here' when a later move is undone", () =>
  Effect.gen(function* () {
    const w = world();
    w.add("later", "feedback");
    w.company((s) => s.promote.keep());
    yield* moveToPersonal(w.raw, w.pick("later"));
    yield* moveBack(w.raw, ["later"]);
    expect(w.company((s) => s.promote.answered())).toBe(true);
  }),
);
