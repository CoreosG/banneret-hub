// Runs as the owner of the protected grant state, separately from Hub and its agents.
// oxlint-disable effecttsgo/node-builtin-import -- standalone Node service with a local protected store.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeSqlite from "node:sqlite";
import {
  crossWorkspaceApprovalMessage,
  SignedCrossWorkspaceApproval,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const Target = Schema.Struct({
  threadId: ThreadId,
  linkId: Schema.NullOr(Schema.String),
});
// A Hub that holds no signed grant for the target revokes by the target alone: removing access needs no proof.
const decodeRevocation = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ id: Schema.String, grant: SignedCrossWorkspaceApproval }),
    Schema.Struct({ id: Schema.String, ...Target.fields }),
  ]),
);
const decodeDecision = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String, ...Target.fields }),
);
const decodeChallenge = Schema.decodeUnknownSync(
  Schema.Struct({ ...Target.fields, revocationId: Schema.optionalKey(Schema.String) }),
);
const decodeSigned = Schema.decodeUnknownSync(SignedCrossWorkspaceApproval);

const targetKey = (target: typeof Target.Type) => JSON.stringify([target.linkId, target.threadId]);
const receiptOf = ({ approval, proof }: SignedCrossWorkspaceApproval) =>
  JSON.stringify([crossWorkspaceApprovalMessage(approval), proof.deviceKey, proof.signature]);

function verified(operation: SignedCrossWorkspaceApproval, pins: () => readonly string[]): boolean {
  const { approval, proof } = operation;
  try {
    if (!pins().includes(proof.deviceKey)) return false;
    const key = NodeCrypto.createPublicKey({
      key: Buffer.from(proof.deviceKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const signature = Buffer.from(proof.signature, "base64url");
    return (
      key.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
      signature.length === 64 &&
      NodeCrypto.verify(
        "sha256",
        Buffer.from(crossWorkspaceApprovalMessage(approval)),
        {
          key,
          dsaEncoding: "ieee-p1363",
        },
        signature,
      )
    );
  } catch {
    return false;
  }
}

function grantAuthorityCompanion(
  db: NodeSqlite.DatabaseSync,
  pins: () => readonly string[],
  now: () => number,
) {
  db.exec(`
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS authority (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS grant_revisions (
      target TEXT PRIMARY KEY, revision INTEGER NOT NULL, approval TEXT
    );
    CREATE TABLE IF NOT EXISTS grant_revocations (
      id TEXT PRIMARY KEY NOT NULL, target TEXT NOT NULL, revision INTEGER NOT NULL,
      removed INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS grant_revocations_target ON grant_revocations (target, revision);
    CREATE TABLE IF NOT EXISTS grant_decisions (
      id TEXT NOT NULL, target TEXT NOT NULL, restored_revision INTEGER,
      PRIMARY KEY (id, target)
    );
  `);
  db.prepare("INSERT INTO authority SELECT ? WHERE NOT EXISTS (SELECT 1 FROM authority)").run(
    NodeCrypto.randomUUID(),
  );
  const authority = db.prepare("SELECT id FROM authority").get()?.id;
  const read = db.prepare("SELECT revision, approval FROM grant_revisions WHERE target = ?");
  const write =
    db.prepare(`INSERT INTO grant_revisions (target, revision, approval) VALUES (?, ?, ?)
     ON CONFLICT(target) DO UPDATE SET revision = excluded.revision, approval = excluded.approval`);

  const revocation = db.prepare(
    "SELECT target, revision, removed FROM grant_revocations WHERE id = ?",
  );
  // The receipt of an answer a device signed, which the Hub asks for before it reports one it stored.
  const decision = db.prepare(
    "SELECT restored_revision FROM grant_decisions WHERE id = ? AND target = ?",
  );
  const recordDecision = db.prepare(
    `INSERT INTO grant_decisions (id, target, restored_revision) VALUES (?, ?, ?)
     ON CONFLICT(id, target) DO UPDATE
     SET restored_revision = coalesce(excluded.restored_revision, restored_revision)`,
  );
  // A revoke can be restored while nothing came after it, or after it only restores of that same revoke:
  // a Hub that lost the answer to one asks the person to sign it again.
  const canRestore = (id: string, key: string, revision: number) => {
    const row = revocation.get(id);
    return (
      row?.target === key &&
      row.removed === 1 &&
      (Number(row.revision) + 1 === revision ||
        decision.get(id, key)?.restored_revision === revision)
    );
  };
  const latestRevoke = db.prepare(
    "SELECT MAX(revision) AS revision FROM grant_revocations WHERE target = ?",
  );
  const recordRevoke = db.prepare(
    "INSERT INTO grant_revocations (id, target, revision, removed) VALUES (?, ?, ?, ?)",
  );
  const atomically = <A>(change: () => A): A => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  // Every revoke moves the revision on, so nothing signed before it applies after it, whether or not
  // it found a grant. Only one that removed the grant it names can be restored.
  const revoke = (request: ReturnType<typeof decodeRevocation>) => {
    const { id } = request;
    const grant = "grant" in request ? request.grant : undefined;
    if (grant && (grant.approval.authority !== authority || grant.approval.action === "revoke"))
      return false;
    const key = targetKey("grant" in request ? request.grant.approval : request);
    return atomically(() => {
      const handled = revocation.get(id);
      if (handled !== undefined)
        return handled.target === key && { authority, id, removed: handled.removed === 1 };
      const current = read.get(key);
      const revision = Number(current?.revision ?? 0);
      const removed =
        grant !== undefined &&
        current?.approval === receiptOf(grant) &&
        revision === grant.approval.revision + 1 &&
        verified(grant, pins);
      recordRevoke.run(id, key, revision, Number(removed));
      write.run(key, revision + 1, null);
      return { authority, id, removed };
    });
  };

  return (method: string, input: unknown): unknown => {
    if (method === "/revoke") return revoke(decodeRevocation(input));
    if (method === "/receipt") {
      const { id, ...target } = decodeDecision(input);
      return { authority, id, recorded: decision.get(id, targetKey(target)) !== undefined };
    }
    if (method === "/challenge") {
      const target = decodeChallenge(input);
      const key = targetKey(target);
      const revision = Number(read.get(key)?.revision ?? 0);
      return {
        authority,
        revision,
        canRestore:
          target.revocationId !== undefined && canRestore(target.revocationId, key, revision),
      };
    }
    if (method !== "/apply" && method !== "/verify") return false;
    const signed = decodeSigned(input);
    const { approval } = signed;
    if (approval.authority !== authority || !verified(signed, pins)) return false;
    const key = targetKey(approval);
    const current = read.get(key);
    const revision = Number(current?.revision ?? 0);
    const revokedThrough = Number(latestRevoke.get(key)?.revision ?? -1);
    if (approval.action !== "revoke" && approval.revision <= revokedThrough) return false;
    const receipt = receiptOf(signed);
    if (method === "/verify")
      return (
        approval.action !== "revoke" &&
        revision === approval.revision + 1 &&
        current?.approval === receipt
      );
    if (approval.revision !== revision || approval.expiresAt <= now()) return false;
    if (approval.action === "revoke") {
      if (revocation.get(approval.id)?.target !== key) return false;
      recordDecision.run(approval.id, key, null);
      return true;
    }
    if (approval.action === "restore" && !canRestore(approval.id, key, revision)) return false;
    return atomically(() => {
      write.run(key, revision + 1, receipt);
      recordDecision.run(approval.id, key, approval.action === "restore" ? revision + 1 : null);
      return true;
    });
  };
}

export function serveGrantAuthority(
  db: NodeSqlite.DatabaseSync,
  pins: () => readonly string[],
  now = Date.now,
) {
  const dispatch = grantAuthorityCompanion(db, pins, now);
  return NodeHttp.createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || !req.url) throw new Error("Expected an authority request");
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16_384) throw new Error("Authority request is too large");
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(dispatch(req.url, JSON.parse(body))));
    } catch {
      res.writeHead(400).end();
    }
  });
}

if (import.meta.main) {
  const [socket, database, pins] = process.argv.slice(2);
  if (!socket || !database || !pins)
    throw new Error(
      "Usage: node grantAuthorityCompanion.ts <socket> <protected-db> <device-pins-file>",
    );
  // The socket may be used by Hub. Its parent and the database must be controlled by the companion.
  const server = serveGrantAuthority(new NodeSqlite.DatabaseSync(database), () =>
    NodeFS.readFileSync(pins, "utf8").split(/\s+/).filter(Boolean),
  );
  server.listen(socket);
}
