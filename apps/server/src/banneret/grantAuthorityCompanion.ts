// Runs as the owner of the protected grant state, separately from Hub and its agents.
// @effect-diagnostics nodeBuiltinImport:off - standalone Node service with a local protected store.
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
const decodeTarget = Schema.decodeUnknownSync(Target);
const decodeSigned = Schema.decodeUnknownSync(SignedCrossWorkspaceApproval);

const targetKey = (target: typeof Target.Type) => JSON.stringify([target.linkId, target.threadId]);

function verified(operation: SignedCrossWorkspaceApproval, pins: readonly string[]): boolean {
  const { approval, proof } = operation;
  if (!pins.includes(proof.deviceKey)) return false;
  try {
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
    CREATE TABLE IF NOT EXISTS authority (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS grant_revisions (
      target TEXT PRIMARY KEY, revision INTEGER NOT NULL, approval TEXT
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

  return (method: string, input: unknown): unknown => {
    if (method === "/challenge" || method === "/revoke") {
      const key = targetKey(decodeTarget(input));
      const revision = Number(read.get(key)?.revision ?? 0);
      if (method === "/challenge") return { authority, revision };
      write.run(key, revision + 1, null);
      return true;
    }
    if (method !== "/apply" && method !== "/verify") return false;
    const signed = decodeSigned(input);
    const { approval, proof } = signed;
    if (approval.authority !== authority || !verified(signed, pins())) return false;
    const key = targetKey(approval);
    const current = read.get(key);
    const revision = Number(current?.revision ?? 0);
    // Compare the entire proof, including the nonce, so an old signed row cannot survive a revoke.
    const receipt = JSON.stringify([
      crossWorkspaceApprovalMessage(approval),
      proof.deviceKey,
      proof.signature,
    ]);
    if (method === "/verify")
      return (
        approval.action === "grant" &&
        revision === approval.revision + 1 &&
        current?.approval === receipt
      );
    if (approval.revision !== revision || approval.expiresAt <= now()) return false;
    if (approval.action === "grant") write.run(key, revision + 1, receipt);
    // Signing a revoke acknowledges it. The unsigned revoke already advanced the revision.
    return true;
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
