// oxlint-disable effecttsgo/node-builtin-import -- Resolve provider log paths on the host filesystem.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import {
  ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";

export function resolveThreadSegment(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "_global";
  const normalized = toSafeThreadAttachmentSegment(raw);
  const hash = NodeCrypto.createHash("sha256").update(raw, "utf16le").digest("hex").slice(0, 16);
  return `${normalized?.slice(0, ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS - 17) ?? "thread"}-${hash}`;
}

export function providerLogPath(directory: string, prefix: string, threadSegment: string): string {
  return NodePath.join(directory, `${prefix}${resolveThreadSegment(threadSegment || null)}.log`);
}
