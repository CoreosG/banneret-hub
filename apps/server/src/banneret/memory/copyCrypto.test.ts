import example from "../../../../../docs/banneret/relay-v1/examples/memory-copy-note.json" with { type: "json" };
import { expect, it } from "vite-plus/test";
import {
  deriveCopyKey,
  generateRecoveryPhrase,
  newCopyNoteId,
  newCopySalt,
  openCopyNote,
  sealCopyNote,
} from "./copyCrypto.ts";

const envelope = { ...example.envelope, version: 1 as const };
const plaintext = "Private note for the contract test";

it("opens and reproduces the contract's interoperability example", async () => {
  const key = await deriveCopyKey("example recovery phrase", envelope.salt);
  expect(openCopyNote(key, envelope.salt, example.id, envelope)).toBe(plaintext);
  expect(
    sealCopyNote(
      key,
      envelope.salt,
      example.id,
      plaintext,
      Buffer.from(envelope.nonce, "base64url"),
    ),
  ).toEqual(envelope);
});

it("refuses an envelope moved to another note, sealed under another salt or tampered with", async () => {
  const key = await deriveCopyKey("example recovery phrase", envelope.salt);
  const otherId = "BAAAAAAAAAAAAAAAAAAAAA";
  expect(() => openCopyNote(key, envelope.salt, otherId, envelope)).toThrow(/decrypted/);
  expect(() => openCopyNote(key, newCopySalt(), example.id, envelope)).toThrow(/decrypted/);
  const flipped = Buffer.from(envelope.ciphertext, "base64url");
  flipped[0] = flipped[0]! ^ 1;
  expect(() =>
    openCopyNote(key, envelope.salt, example.id, {
      ...envelope,
      ciphertext: flipped.toString("base64url"),
    }),
  ).toThrow(/decrypted/);
  const wrong = await deriveCopyKey("example recovery phrase ", envelope.salt);
  expect(() => openCopyNote(wrong, envelope.salt, example.id, envelope)).toThrow(/decrypted/);
});

it("seals each note with a fresh nonce", () => {
  const key = new Uint8Array(32).fill(7);
  const salt = newCopySalt();
  const id = newCopyNoteId();
  const a = sealCopyNote(key, salt, id, plaintext);
  const b = sealCopyNote(key, salt, id, plaintext);
  expect(a.nonce).not.toBe(b.nonce);
  expect(openCopyNote(key, salt, id, a)).toBe(plaintext);
  expect(id).toMatch(/^[A-Za-z0-9_-]{21}[AQgw]$/);
});

it("generates recovery phrases with 150 bits from an unambiguous alphabet", () => {
  const phrases = new Set(Array.from({ length: 50 }, generateRecoveryPhrase));
  expect(phrases.size).toBe(50);
  for (const phrase of phrases)
    expect(phrase).toMatch(/^[a-km-np-z2-9]{5}(?:-[a-km-np-z2-9]{5}){5}$/);
});
