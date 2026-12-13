// oxlint-disable effecttsgo/node-builtin-import -- A fresh epoch invalidates cursors after a restart.
import * as NodeCrypto from "node:crypto";
import type { EnvironmentId, SignedOwnerConfirmation } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { ownerDecisionHash } from "./ownerConfirmationState.ts";

type Cursor = { readonly epoch: string; readonly offset: number };

export function makeOwnerGossip() {
  const epoch = NodeCrypto.randomUUID();
  const log = new Map<
    string,
    { offset: number; record: SignedOwnerConfirmation; relayed: boolean }
  >();
  const seen = new Set<string>();
  const peers = new Map<
    EnvironmentId,
    { key: string; epoch: string; received?: Cursor; sent?: Cursor }
  >();
  let offset = 0;
  const append = (hash: string, record: SignedOwnerConfirmation, relayed: boolean) => {
    const existing = log.get(hash);
    if (existing) {
      if (!relayed) existing.relayed = false;
      return;
    }
    if (relayed && seen.has(hash)) return;
    log.set(hash, { offset: ++offset, record, relayed });
    seen.add(hash);
    if (seen.size > 2048) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
  };
  return {
    epoch,
    peers,
    refresh(
      durable: ReadonlyArray<SignedOwnerConfirmation>,
      accepted: ReadonlyArray<SignedOwnerConfirmation>,
    ) {
      const retained = new Set(durable.map(ownerDecisionHash));
      const incoming = new Set(accepted.map(ownerDecisionHash));
      for (const record of durable) {
        const hash = ownerDecisionHash(record);
        if (!incoming.has(hash)) append(hash, record, false);
      }
      for (const record of accepted) {
        const hash = ownerDecisionHash(record);
        append(hash, record, !retained.has(hash));
      }
      const relayed = [...log].filter(([, entry]) => entry.relayed);
      for (const [hash] of relayed.slice(0, Math.max(0, relayed.length - 128))) log.delete(hash);
      for (const [hash, entry] of log) {
        if (!entry.relayed && !retained.has(hash)) log.delete(hash);
      }
    },
    page(after?: Cursor) {
      const start = after?.epoch === epoch ? after.offset : 0;
      const records: SignedOwnerConfirmation[] = [];
      let next = start;
      let bytes = 0;
      for (const entry of log.values()) {
        if (entry.offset <= start) continue;
        bytes += Buffer.byteLength(JSON.stringify(entry.record)) + 1;
        // The outer signed JSON envelope escapes the page a second time.
        if (records.length === 64 || bytes > 384 * 1024) break;
        records.push(entry.record);
        next = entry.offset;
      }
      return { decisions: records, cursor: { epoch, offset: records.length ? next : offset } };
    },
  };
}

export class OwnerGossip extends Context.Service<OwnerGossip, ReturnType<typeof makeOwnerGossip>>()(
  "t3/banneret/ownerDecisionGossip/OwnerGossip",
) {
  static readonly layer = Layer.sync(OwnerGossip, makeOwnerGossip);
}
