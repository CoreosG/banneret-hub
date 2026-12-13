// oxlint-disable effecttsgo/node-builtin-import -- names sealed files with a key derived from the copy key.
import * as NodeCrypto from "node:crypto";
import { MemoryCopyEnvelope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { openCopyNote, sealCopyNote } from "./copyCrypto.ts";
import type { CopyKey } from "./relayCopy.ts";

/** Present only in an encrypted repository. Its envelope holds no note; it checks a recovery phrase. */
export const GIT_COPY_MARKER = "banneret-encryption.json";
/** Keeps the `note-` prefix: a Hub that cannot read these files stops instead of reading deletions. */
export const SEALED_NOTE_NAME = /^note-[a-f0-9]{32}\.sealed$/;
const MARKER_ID = "banneret-git-copy";

const decodeEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(MemoryCopyEnvelope));
const encodeEnvelope = Schema.encodeSync(Schema.fromJsonString(MemoryCopyEnvelope));

export const COPY_NEWER =
  "This repository uses an encryption format this Hub cannot read. Update Banneret Hub. Nothing was copied.";
export const COPY_ALTERED =
  "A file in the encrypted copy was changed or damaged. Nothing was copied.";

export function parseMarker(content: string) {
  try {
    return decodeEnvelope(content);
  } catch {
    throw new Error(COPY_NEWER);
  }
}

export const sealMarker = (copyKey: CopyKey) =>
  encodeEnvelope(sealCopyNote(copyKey.key, copyKey.salt, MARKER_ID, MARKER_ID)) + "\n";

export function opensMarker(copyKey: CopyKey, marker: MemoryCopyEnvelope) {
  try {
    return openCopyNote(copyKey.key, copyKey.salt, MARKER_ID, marker) === MARKER_ID;
  } catch {
    return false;
  }
}

/** Says nothing about the note, and is the same on every machine so one note has one file. */
function sealedId(copyKey: CopyKey, folder: string, noteKey: string) {
  const names = NodeCrypto.hkdfSync("sha256", copyKey.key, "", "banneret-git-copy-names:v1", 32);
  return NodeCrypto.createHmac("sha256", Buffer.from(names))
    .update(JSON.stringify([folder, noteKey]))
    .digest("hex")
    .slice(0, 32);
}

const filePath = (folder: string, id: string) => `${folder}/note-${id}.sealed`;
export const sealedNotePath = (copyKey: CopyKey, folder: string, noteKey: string) =>
  filePath(folder, sealedId(copyKey, folder, noteKey));

export function sealNoteFile(copyKey: CopyKey, folder: string, noteKey: string, plaintext: string) {
  const id = sealedId(copyKey, folder, noteKey);
  // The key travels inside the ciphertext, ahead of the note's own Markdown.
  const envelope = sealCopyNote(copyKey.key, copyKey.salt, id, noteKey + "\n" + plaintext);
  return { path: filePath(folder, id), content: encodeEnvelope(envelope) + "\n" };
}

/** Throws unless the file authenticates and sits where its note belongs. */
export function openNoteFile(copyKey: CopyKey, folder: string, name: string, content: string) {
  const id = name.slice("note-".length, -".sealed".length);
  try {
    const opened = openCopyNote(copyKey.key, copyKey.salt, id, decodeEnvelope(content));
    const split = opened.indexOf("\n");
    const key = opened.slice(0, split);
    if (split > 0 && sealedId(copyKey, folder, key) === id)
      return { key, plaintext: opened.slice(split + 1) };
  } catch {
    // Reported below without the file's content.
  }
  throw new Error(COPY_ALTERED);
}
