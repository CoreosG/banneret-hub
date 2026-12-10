// @effect-diagnostics nodeBuiltinImport:off -- Local provider adapters run in their own processes.
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";

import {
  setupAdapterContract,
  setupAdapterManifestSchema,
} from "../../../../../packages/banneret-plugin-kit/src/setupAdapter.ts";
import { safeText } from "./adapters.ts";
import { nativeFiles } from "./files.ts";
import type { Provider } from "./model.ts";

type Skip = SetupSyncView["skips"][number];

export type LocalTranslation = { proposal: string } | { refusal: string };

export function localAdapters(
  stateDir: string,
  platform: NodeJS.Platform,
  versionFor: (provider: Provider) => Promise<string | null>,
) {
  const root = NodePath.join(stateDir, "banneret", "setup-adapters");
  const files = nativeFiles(null, platform);
  return async (skip: Skip, project: boolean): Promise<LocalTranslation> => {
    if (!skip.source || !safeText(skip.source)) return { refusal: "The source cannot be shared." };
    const registration = await files
      .read(NodePath.join(root, skip.provider + ".json"))
      .catch(() => null);
    if (!registration) return { refusal: "No local adapter is registered for this provider." };
    let manifest: unknown;
    try {
      manifest = JSON.parse(registration.text);
    } catch {
      return { refusal: "The local adapter registration is invalid." };
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest))
      return { refusal: "The local adapter registration is invalid." };
    // The version comes first: a later contract may change every other field.
    const { contractVersion } = manifest as { contractVersion?: unknown };
    const { lowest, highest } = setupAdapterContract;
    const declared = Number.isSafeInteger(contractVersion) ? (contractVersion as number) : null;
    if (declared === null || declared < lowest || declared > highest)
      return {
        refusal: `The local adapter declares contract ${declared ?? "invalid"}. This machine accepts ${lowest}–${highest}.`,
      };
    const parsed = setupAdapterManifestSchema.safeParse(manifest);
    if (!parsed.success) return { refusal: "The local adapter registration is invalid." };
    const { provider, providerVersions, items, port } = parsed.data.setupTranslation;
    if (provider !== skip.provider)
      return {
        refusal: "The local adapter has no setup translation capability for this provider.",
      };
    const maps = (kind: unknown) => items.some((item) => item === kind);
    const unmapped = { refusal: "The local adapter declares no mapping for this item kind." };
    if (!maps(skip.id.split(":")[0])) return unmapped;
    const version = await versionFor(skip.provider);
    if (!version || !providerVersions.includes(version))
      return { refusal: "The local adapter does not support the installed provider version." };

    try {
      const reply = await translate(port, {
        contractVersion: declared,
        provider: skip.provider,
        providerVersion: version,
        scope: project ? "project" : "personal",
        item: skip.id,
        source: skip.source,
      });
      if (reply.proposal && typeof reply.proposal === "object") {
        const { kind } = reply.proposal as { kind?: unknown };
        if (kind !== undefined && !maps(kind)) return unmapped;
        return { proposal: JSON.stringify(reply.proposal) };
      }
      const reason =
        typeof reply.refusal === "string" ? reply.refusal.replace(/\s+/g, " ").trim() : "";
      return {
        refusal:
          reason && reason.length <= 200 && safeText(reason)
            ? `The local adapter declined this item: ${reason}`
            : "The local adapter declined this item.",
      };
    } catch {
      return { refusal: "The local adapter could not translate this item." };
    }
  };
}

type Reply = { proposal?: unknown; refusal?: unknown };

function translate(port: number, input: unknown): Promise<Reply> {
  const payload = JSON.stringify(input);
  return new Promise((resolve, reject) => {
    const request = NodeHttp.request(
      {
        host: "127.0.0.1",
        port,
        path: "/translate",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
        signal: AbortSignal.timeout(3000),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy();
          resolve({});
          return;
        }
        let length = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          length += chunk.length;
          if (length > 64 * 1024) response.destroy(new Error("Response too large"));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Reply | null;
            resolve(result ?? {});
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
    request.end(payload);
  });
}
