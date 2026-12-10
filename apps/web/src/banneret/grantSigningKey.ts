import { type BanneretPersonRequest, crossWorkspaceApprovalMessage } from "@t3tools/contracts";

const id = "person-device";
const encode = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const readKey = (db: IDBDatabase): Promise<CryptoKeyPair | undefined> =>
  new Promise((resolve, reject) => {
    const read = db.transaction("keys").objectStore("keys").get(id);
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
  });

const keyPair = async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("banneret-person-device-approvals", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    const saved = await readKey(db);
    if (saved) return saved;
    const created = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ]);
    try {
      await new Promise<void>((resolve, reject) => {
        const write = db.transaction("keys", "readwrite");
        write.objectStore("keys").add(created, id);
        write.oncomplete = () => resolve();
        write.onabort = () => reject(write.error);
      });
      return created;
    } catch (error) {
      // If another tab enrolled at the same time, keep its key.
      const winner = await readKey(db);
      if (winner) return winner;
      throw error;
    }
  } finally {
    db.close();
  }
};

export const copyGrantDeviceKey = async () => {
  const { publicKey } = await keyPair();
  await navigator.clipboard.writeText(encode(await crypto.subtle.exportKey("spki", publicKey)));
};

export async function signWorkspaceApproval(
  request: BanneretPersonRequest,
  decision: "confirm" | "restore",
) {
  if (!request.approval) throw new Error("The grant authority is unavailable on this machine.");
  const key = await keyPair();
  const message = crossWorkspaceApprovalMessage({
    ...request.approval,
    id: request.id,
    action: decision === "restore" ? "restore" : request.action,
    threadId: request.threadId,
    linkId: request.linkId,
    expiresAt: Date.parse(request.expiresAt),
  });
  return {
    deviceKey: encode(await crypto.subtle.exportKey("spki", key.publicKey)),
    signature: encode(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        new TextEncoder().encode(message),
      ),
    ),
  };
}
