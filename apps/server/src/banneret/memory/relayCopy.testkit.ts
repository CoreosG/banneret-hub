// oxlint-disable effecttsgo/node-builtin-import -- in-memory relay and temporary SQLite fixtures.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { MemoryCopyCall, MemoryCopyEnvelope } from "@t3tools/contracts";
import { CopyCallError, type RelayCopyCall } from "./relayCopy.ts";
import { scanMemory } from "./files.ts";
import { withNotes, type NoteStore } from "./store.ts";

/** The relay's memory note routes from docs/banneret/relay-v1/memory-copies.md, two items a page. */
export function memoryRelay() {
  const notes = new Map<string, { revision: string; envelope: MemoryCopyEnvelope }>();
  const requests: MemoryCopyCall[] = [];
  let loseAnswer = false;
  let mostNotes = Number.POSITIVE_INFINITY;
  const fail = (status: number, code: string) => new CopyCallError({ status, code });
  const call: RelayCopyCall = async (request) => {
    requests.push(structuredClone(request));
    if (request.method === "GET" && "id" in request) {
      const note = notes.get(request.id);
      if (!note) throw fail(404, "not_found");
      return { status: 200, body: { id: request.id, ...note } };
    }
    if (request.method === "GET") {
      const ids = [...notes.keys()].sort().filter((id) => !request.cursor || id > request.cursor);
      const items = ids.slice(0, 2).map((id) => ({ id, revision: notes.get(id)!.revision }));
      return {
        status: 200,
        body: { items, nextCursor: ids.length > 2 ? items.at(-1)!.id : null },
      };
    }
    const current = notes.get(request.id);
    if (request.method === "DELETE") {
      if (!current) throw fail(404, "not_found");
      if (current.revision !== request.revision) throw fail(412, "revision_mismatch");
      notes.delete(request.id);
      return { status: 204, body: undefined };
    }
    if (request.revision === "absent" ? current : current?.revision !== request.revision)
      throw fail(412, "revision_mismatch");
    if (!current && notes.size >= mostNotes) throw fail(409, "capacity");
    const record = {
      revision: NodeCrypto.randomBytes(16).toString("base64url"),
      envelope: request.envelope,
    };
    notes.set(request.id, record);
    if (loseAnswer) {
      loseAnswer = false;
      throw fail(0, "network");
    }
    return { status: current ? 200 : 201, body: { id: request.id, ...record } };
  };
  return {
    notes,
    requests,
    call,
    /** From now on a new note past this many is refused as over capacity. */
    holdAtMost: (count: number) => {
      mostNotes = count;
    },
    /** The next write is applied but its answer is lost. */
    loseNextAnswer: () => {
      loseAnswer = true;
    },
  };
}

export function tempDir(dirs: string[]) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "relay-copy-test-"));
  dirs.push(dir);
  return dir;
}

/** One machine's note store. */
export function machine(dir: string, name: string, call: RelayCopyCall) {
  const file = NodePath.join(dir, name + ".sqlite");
  const open = <T>(f: (s: NoteStore) => T) => withNotes(file, "project", 123, f);
  return {
    file,
    open,
    ctx: { file, project: "project", now: () => 123, scan: scanMemory, call },
    /** Add a confirmed personal note. */
    add: (key: string, text: string) =>
      open((s) => {
        s.propose({ scope: "workspace", key, text, kind: "user", source: "person" });
        const note = s.list(false).find((n) => n.key === key)!;
        s.review(key, note.version, { kind: "confirm" });
      }),
    edit: (key: string, text: string) =>
      open((s) => {
        const note = s.list(false).find((n) => n.key === key)!;
        s.review(key, note.version, {
          kind: note.trust === "proposed" ? "editConfirm" : "edit",
          text,
        });
      }),
    remove: (key: string) =>
      open((s) => {
        const note = s.list(false).find((n) => n.key === key)!;
        s.review(key, note.version, { kind: "remove" });
      }),
    notes: () =>
      open((s) =>
        s
          .list(false)
          .filter((n) => n.scope === "workspace")
          .map(({ key, text, trust, alternative, alternativeSource }) => ({
            key,
            text,
            trust,
            ...(alternative ? { alternative } : {}),
            ...(alternativeSource ? { alternativeSource } : {}),
          })),
      ),
  };
}
