import * as Schema from "effect/Schema";

export const MEMORY_COPY_PATH = "/relay/v1/memory/notes";
export const MEMORY_COPY_VERSION = 1;

export const MemoryCopyToken = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{21}[AQgw]$/));

export const MemoryCopyCapability = Schema.Struct({
  personalRepo: Schema.optional(Schema.Boolean),
  relayCopy: Schema.optional(Schema.Boolean),
  envelopeVersions: Schema.optional(Schema.Array(Schema.Int.check(Schema.isGreaterThan(0)))),
});
export type MemoryCopyCapability = typeof MemoryCopyCapability.Type;

export const MemoryCopyEnvelope = Schema.Struct({
  version: Schema.Literal(MEMORY_COPY_VERSION),
  salt: MemoryCopyToken,
  nonce: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{16}$/)),
  ciphertext: Schema.String.check(
    Schema.isMinLength(22),
    Schema.isMaxLength(349_547),
    Schema.isPattern(
      /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-][AQgw]|[A-Za-z0-9_-]{2}[AEIMQUYcgkosw048])?$/,
    ),
  ),
});
export type MemoryCopyEnvelope = typeof MemoryCopyEnvelope.Type;

const MemoryCopyRef = Schema.Struct({ id: MemoryCopyToken, revision: MemoryCopyToken });

export const MemoryCopyNote = Schema.Struct({
  ...MemoryCopyRef.fields,
  envelope: MemoryCopyEnvelope,
});
export type MemoryCopyNote = typeof MemoryCopyNote.Type;

export const MemoryCopyPage = Schema.Struct({
  items: Schema.Array(MemoryCopyRef).check(Schema.isMaxLength(100)),
  nextCursor: Schema.NullOr(MemoryCopyToken),
});

export type MemoryCopyCall =
  | { method: "GET"; id: string }
  | { method: "GET"; cursor?: string }
  | { method: "PUT"; id: string; revision: string; envelope: MemoryCopyEnvelope }
  | { method: "DELETE"; id: string; revision: string };
