// oxlint-disable effecttsgo/node-builtin-import -- hashes note content for the per-note baseline.
import * as NodeCrypto from "node:crypto";
import * as Schema from "effect/Schema";
import type { MemoryCopyCall, MemoryCopyEnvelope } from "@t3tools/contracts";
import { CopyUnreadable, newCopyNoteId, openCopyNote, sealCopyNote } from "./copyCrypto.ts";
import { formatNote, isMemoryFileError, parseNote, type MemoryScan } from "./files.ts";
import { withNotes, type NoteStore } from "./store.ts";

/** A signed relay call. Rejects with `CopyCallError` for a relay refusal or a lost answer. */
export type RelayCopyCall = (call: MemoryCopyCall) => Promise<{ status: number; body: unknown }>;
export class CopyCallError extends Schema.TaggedError<CopyCallError>()("CopyCallError", {
  status: Schema.Number,
  code: Schema.String,
}) {}
export const isCopyCallError = Schema.is(CopyCallError);
const isCopyUnreadable = Schema.is(CopyUnreadable);
export interface CopyKey {
  readonly salt: string;
  readonly key: Uint8Array;
}
export interface RelayCopyContext {
  readonly file: string;
  readonly project: string;
  readonly now: () => number;
  readonly scan: MemoryScan;
  readonly call: RelayCopyCall;
}
export interface CopyPreview {
  /** Notes only the relay has; a restore adds them. */
  restore: number;
  /** Notes already identical here. */
  same: number;
  /** Notes that differ on both sides; they go to memory review. */
  review: number;
  /** Notes only this machine has; the next sync uploads them. */
  upload: number;
  /** Notes this key cannot open. */
  unreadable: number;
}

/** What the person reads when the relay refuses a note because their copy is full (409 `capacity`). */
export const COPY_FULL =
  "Your private memory copy is full. Remove notes or ask an admin, then sync again.";

const FILE = "note.md";
const UNRESOLVED = "unresolved";

/** Content that matters for a copy; use counts and timestamps change without an edit. */
function readCopy(plaintext: string, scan: MemoryScan) {
  const { note, meta } = parseNote(FILE, plaintext, scan);
  const digest = NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        note.key,
        note.kind,
        note.scope,
        note.source,
        note.text,
        note.pathGlobs ?? null,
        note.providers ?? null,
        note.file ?? null,
        meta.pinned === 1,
      ]),
    )
    .digest("hex");
  return { note, meta, digest, plaintext };
}
type Copy = ReturnType<typeof readCopy>;

export async function listRelayCopy(call: RelayCopyCall) {
  const remote = new Map<string, { revision: string; salt?: string }>();
  let cursor: string | undefined;
  for (let page = 0; page < 10_000; page++) {
    const { body } = await call(cursor ? { method: "GET", cursor } : { method: "GET" });
    const { items, nextCursor } = body as {
      items: readonly { id: string; revision: string }[];
      nextCursor: string | null;
    };
    for (const item of items) remote.set(item.id, { revision: item.revision });
    if (!nextCursor) return remote;
    cursor = nextCursor;
  }
  throw new Error("The relay copy listing did not end.");
}

async function readRelayNote(call: RelayCopyCall, id: string) {
  try {
    const { body } = await call({ method: "GET", id });
    return body as { id: string; revision: string; envelope: MemoryCopyEnvelope };
  } catch (error) {
    if (isCopyCallError(error) && error.status === 404) return undefined;
    throw error;
  }
}

/** The salt the relay copy was sealed with, read from its first note; undefined when empty. */
export async function relayCopySalt(call: RelayCopyCall) {
  for (const id of (await listRelayCopy(call)).keys()) {
    const note = await readRelayNote(call, id);
    if (note) return note.envelope.salt;
  }
  return undefined;
}

type Upload =
  | { kind: "put"; key: string; id: string; revision: string | null; copy: Copy }
  | { kind: "delete"; key: string; id: string; revision: string };

/**
 * One pass over the relay copy: a three-way compare of this machine, the relay and the last
 * agreed baseline. Remote changes to an unchanged local note apply here; edits on both sides and
 * edit-versus-delete become memory review proposals. With `dryRun`, nothing is written anywhere.
 */
export async function syncRelayCopy(
  ctx: RelayCopyContext,
  copyKey: CopyKey,
  options: { readonly dryRun?: boolean } = {},
) {
  const open = <T>(f: (s: NoteStore) => T) =>
    withNotes(ctx.file, ctx.project, ctx.now(), f, undefined, true, ctx.scan);
  const issues = new Set<string>();
  const preview: CopyPreview = { restore: 0, same: 0, review: 0, upload: 0, unreadable: 0 };
  const remote = await listRelayCopy(ctx.call);

  const byId = open((s) => new Map([...s.copy.rows().values()].map((row) => [row.id, row])));
  const fetched = new Map<string, Copy>();
  const unreadable = new Set<string>();
  // A listing is not a snapshot: a note known here but missing from it counts as gone only when
  // its own read answers 404.
  const known = new Map(remote);
  for (const [id, row] of byId) if (row.revision && !known.has(id)) known.set(id, { revision: "" });
  for (const [id, { revision }] of known) {
    if (byId.get(id)?.revision === revision) continue;
    const note = await readRelayNote(ctx.call, id);
    if (!note) {
      remote.delete(id);
      continue;
    }
    remote.set(id, { revision: note.revision });
    try {
      const copy = readCopy(openCopyNote(copyKey.key, copyKey.salt, id, note.envelope), ctx.scan);
      if (copy.note.scope !== "workspace") throw new CopyUnreadable();
      fetched.set(id, copy);
    } catch (error) {
      if (!isCopyUnreadable(error) && !isMemoryFileError(error)) throw error;
      unreadable.add(id);
    }
  }
  preview.unreadable = unreadable.size;
  if (unreadable.size)
    issues.add(`${unreadable.size} relay notes could not be read with this recovery phrase.`);

  const uploads = open((s) => {
    const rows = s.copy.rows();
    const local = new Map<string, { copy?: Copy; version: string; proposed: boolean }>();
    const skipped = new Set<string>();
    for (const row of s.list(false)) {
      if (row.scope !== "workspace") continue;
      const entry: { copy?: Copy; version: string; proposed: boolean } = {
        version: row.version,
        proposed: row.trust === "proposed",
      };
      if (!entry.proposed) {
        try {
          entry.copy = readCopy(
            formatNote({ ...s.read(row.key), ...s.scopeFor(row.key) }),
            ctx.scan,
          );
        } catch (error) {
          if (!isMemoryFileError(error)) throw error;
          issues.add(`${row.key} was not copied: ${error.message}`);
          skipped.add(row.key);
          continue;
        }
      }
      local.set(row.key, entry);
    }
    // Remote notes this machine has no baseline for: from another machine, or a restore.
    const incoming = new Map<string, { id: string; copy: Copy }>();
    for (const [id, copy] of fetched) {
      if (byId.has(id)) continue;
      const row = rows.get(copy.note.key);
      if (row && row.revision !== null && row.id !== id) {
        issues.add(`The relay holds two copies of ${copy.note.key}; this machine's is kept.`);
        continue;
      }
      incoming.set(copy.note.key, { id, copy });
    }
    const out: Upload[] = [];
    const keys = new Set([...local.keys(), ...rows.keys(), ...incoming.keys()]);
    for (const key of keys) {
      const here = local.get(key);
      const arriving = incoming.get(key);
      const base: { id: string; revision: string | null; digest: string } = arriving
        ? { id: arriving.id, revision: null, digest: "" }
        : (rows.get(key) ?? { id: newCopyNoteId(), revision: null, digest: "" });
      // The note ID is assigned once, before its first upload, so a lost answer cannot fork it.
      if (!arriving && !rows.has(key) && here?.copy && !options.dryRun)
        s.copy.remember(key, base.id, null, "");
      if (skipped.has(key)) continue;
      if (s.repo.pending(key) || here?.proposed) {
        preview.review++;
        continue;
      }
      if (unreadable.has(base.id)) continue;
      const remoteRevision = remote.get(base.id)?.revision ?? null;
      const there = arriving?.copy ?? fetched.get(base.id);
      const l = here?.copy?.digest ?? "";
      const remember = (revision: string | null, digest: string) =>
        options.dryRun ? undefined : s.copy.remember(key, base.id, revision, digest);
      if (remoteRevision === base.revision) {
        if (l === base.digest) {
          if (l) preview.same++;
          else if (!options.dryRun && rows.has(key)) s.copy.forget(key);
          continue;
        }
        preview.upload++;
        if (here?.copy) out.push({ kind: "put", key, ...base, copy: here.copy });
        else if (base.revision)
          out.push({ kind: "delete", key, id: base.id, revision: base.revision });
        else if (!options.dryRun) s.copy.forget(key);
        continue;
      }
      const r = there?.digest ?? "";
      if (l === r) {
        if (l) preview.same++;
        if (options.dryRun) continue;
        if (l) remember(remoteRevision, l);
        else s.copy.forget(key);
        continue;
      }
      if (l === base.digest && (there || !here)) {
        if (there) preview.restore++;
        if (options.dryRun) continue;
        if (here) s.review(key, here.version, { kind: "remove" });
        if (there) {
          s.propose({ ...there.note, why: "Copied from your relay copy." });
          s.repo.restore(key, there.meta);
          remember(remoteRevision, r);
        } else s.copy.forget(key);
        continue;
      }
      preview.review++;
      if (options.dryRun) continue;
      if (here) s.review(key, here.version, { kind: "remove" });
      const kept = here?.copy ?? there!;
      s.propose({
        ...kept.note,
        why:
          here && there
            ? "This note changed on two machines. Choose the text to keep."
            : here && l === base.digest
              ? "This note is gone from your relay copy. Confirm to keep it here or dismiss to delete it."
              : "One machine edited this note and another deleted it. Confirm to keep the edited text or dismiss to delete it.",
      });
      s.repo.conflict(key, here && there ? there.note.text : null);
      s.copy.conflict(key);
      remember(remoteRevision, UNRESOLVED);
      issues.add("Review the proposal for " + key + ".");
    }
    return out;
  });
  if (options.dryRun) return { preview, issues: [...issues], full: false };

  let full = false;
  // Deletes go first, so the room they free is there for the notes that follow.
  for (const upload of uploads.toSorted(
    (a, b) => Number(a.kind === "put") - Number(b.kind === "put"),
  )) {
    // A full copy takes no more notes; each further write would only be refused again.
    if (full && upload.kind === "put") break;
    try {
      if (upload.kind === "put") {
        const envelope = sealCopyNote(copyKey.key, copyKey.salt, upload.id, upload.copy.plaintext);
        const { body } = await ctx.call({
          method: "PUT",
          id: upload.id,
          revision: upload.revision ?? "absent",
          envelope,
        });
        const revision = (body as { revision: string }).revision;
        open((s) => s.copy.remember(upload.key, upload.id, revision, upload.copy.digest));
      } else {
        await ctx.call({ method: "DELETE", id: upload.id, revision: upload.revision });
        open((s) => s.copy.forget(upload.key));
      }
    } catch (error) {
      if (!isCopyCallError(error)) throw error;
      if (upload.kind === "delete" && error.status === 404) open((s) => s.copy.forget(upload.key));
      else if (error.status === 412)
        issues.add(upload.key + " changed on another machine. Sync again to review it.");
      else if (error.status === 409 && error.code === "capacity") full = true;
      else issues.add("Some notes were not copied. Sync again to retry.");
    }
  }
  return { preview, issues: [...issues], full };
}

/** Delete every note this person has on the relay. Each delete names the revision it removes. */
export async function removeRelayCopy(call: RelayCopyCall) {
  let changed = 0;
  for (const [id, { revision }] of await listRelayCopy(call)) {
    try {
      await call({ method: "DELETE", id, revision });
    } catch (error) {
      if (!isCopyCallError(error) || error.status !== 404) {
        if (isCopyCallError(error) && error.status === 412) changed++;
        else throw error;
      }
    }
  }
  return changed;
}
