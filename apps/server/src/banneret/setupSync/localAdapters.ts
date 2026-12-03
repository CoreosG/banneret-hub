// @effect-diagnostics nodeBuiltinImport:off -- Local provider adapters run in their own processes.
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";

import { safeText } from "./adapters.ts";
import { nativeFiles } from "./files.ts";
import type { Provider } from "./model.ts";

type Skip = SetupSyncView["skips"][number];
const contractVersion = 1;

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
    const fields = manifest as Record<string, unknown>;
    if (fields.capability !== "setup-translation" || fields.provider !== skip.provider)
      return {
        refusal: "The local adapter has no setup translation capability for this provider.",
      };
    if (fields.contractVersion !== contractVersion) {
      const declared = Number.isSafeInteger(fields.contractVersion)
        ? fields.contractVersion
        : "invalid";
      return {
        refusal: `The local adapter declares contract ${String(declared)}. This machine accepts 1–1.`,
      };
    }
    const version = await versionFor(skip.provider);
    if (
      !version ||
      !Array.isArray(fields.providerVersions) ||
      !fields.providerVersions.includes(version)
    )
      return { refusal: "The local adapter does not support the installed provider version." };
    if (
      typeof fields.port !== "number" ||
      !Number.isInteger(fields.port) ||
      fields.port < 1024 ||
      fields.port > 65535
    )
      return { refusal: "The local adapter needs a valid loopback port." };

    try {
      const proposal = await translate(fields.port, {
        contractVersion,
        provider: skip.provider,
        providerVersion: version,
        scope: project ? "project" : "personal",
        item: skip.id,
        source: skip.source,
      });
      return proposal ? { proposal } : { refusal: "The local adapter declined this item." };
    } catch {
      return { refusal: "The local adapter could not translate this item." };
    }
  };
}

function translate(port: number, input: unknown): Promise<string | null> {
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
          resolve(null);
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
            const result = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              proposal?: unknown;
            };
            resolve(
              result && result.proposal && typeof result.proposal === "object"
                ? JSON.stringify(result.proposal)
                : null,
            );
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
