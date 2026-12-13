// oxlint-disable effecttsgo/node-builtin-import -- Argon2id and AES-256-GCM come from node:crypto.
import * as NodeCrypto from "node:crypto";
import * as Schema from "effect/Schema";
import { MEMORY_COPY_VERSION, type MemoryCopyEnvelope } from "@t3tools/contracts";

/** Envelope v1 in docs/banneret/relay-v1/memory-copies.md. */
const MAX_COPY_PLAINTEXT = 256 * 1024;
const PHRASE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const AAD_PREFIX = "banneret-memory-copy:v1:";

export class CopyUnreadable extends Schema.TaggedError<CopyUnreadable>()("CopyUnreadable", {}) {
  override get message() {
    return "A memory copy note could not be decrypted with this recovery phrase.";
  }
}

/** 30 symbols from a 32-symbol alphabet: 150 bits, shown as six lowercase groups. */
export function generateRecoveryPhrase() {
  const symbols = [...NodeCrypto.randomBytes(30)].map((byte) => PHRASE_ALPHABET[byte & 31]);
  return Array.from({ length: 6 }, (_, group) =>
    symbols.slice(group * 5, group * 5 + 5).join(""),
  ).join("-");
}

const token = () => NodeCrypto.randomBytes(16).toString("base64url");
export const newCopySalt = token;
export const newCopyNoteId = token;

/** Async so a 64 MiB derivation never blocks the server. The phrase is not kept or echoed. */
export function deriveCopyKey(phrase: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    NodeCrypto.argon2(
      "argon2id",
      {
        message: Buffer.from(phrase.normalize("NFKC"), "utf8"),
        nonce: Buffer.from(salt, "base64url"),
        memory: 65_536,
        passes: 3,
        parallelism: 4,
        tagLength: 32,
      },
      (error, key) => (error ? reject(new Error("Could not derive the copy key.")) : resolve(key)),
    ),
  );
}

const aad = (id: string) => Buffer.from(AAD_PREFIX + id, "utf8");

export function sealCopyNote(
  key: Uint8Array,
  salt: string,
  id: string,
  plaintext: string,
  nonce: Uint8Array = NodeCrypto.randomBytes(12),
): MemoryCopyEnvelope {
  const bytes = Buffer.from(plaintext, "utf8");
  if (bytes.length > MAX_COPY_PLAINTEXT) throw new Error("A memory note is too large to copy.");
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce).setAAD(aad(id));
  return {
    version: MEMORY_COPY_VERSION,
    salt,
    nonce: Buffer.from(nonce).toString("base64url"),
    ciphertext: Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]).toString(
      "base64url",
    ),
  };
}

/** Authenticates before returning anything; a wrong key, ID, salt or version reads as unreadable. */
export function openCopyNote(
  key: Uint8Array,
  salt: string,
  id: string,
  envelope: MemoryCopyEnvelope,
) {
  if (envelope.version !== MEMORY_COPY_VERSION || envelope.salt !== salt)
    throw new CopyUnreadable();
  const sealed = Buffer.from(envelope.ciphertext, "base64url");
  if (sealed.length < 16 || sealed.length - 16 > MAX_COPY_PLAINTEXT) throw new CopyUnreadable();
  try {
    const decipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.nonce, "base64url"),
    )
      .setAAD(aad(id))
      .setAuthTag(sealed.subarray(-16));
    return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new CopyUnreadable();
  }
}
