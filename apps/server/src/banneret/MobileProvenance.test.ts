import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MessageId, OrchestrationV2ConversationMessageJson, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

const encodeCurrentMessage = Schema.encodeSync(OrchestrationV2ConversationMessageJson);

it.effect("the stock mobile v0.1.13 codec decodes verified messages without the marker", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const fixture = new URL("./fixtures/stock-mobile-v0.1.13/codec.mjs.gz", import.meta.url);
    const compressed = yield* fs.readFile(NodeURL.fileURLToPath(fixture));
    const moduleUrl = `data:text/javascript;base64,${NodeZlib.gunzipSync(compressed).toString("base64")}`;
    const { decodeStockMessage } = (yield* Effect.promise(
      () => import(/* @vite-ignore */ moduleUrl),
    )) as {
      decodeStockMessage: (wire: unknown) => unknown;
    };
    const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const wire = encodeCurrentMessage({
      id: MessageId.make("message"),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      role: "user",
      createdBy: "user",
      creationSource: "mobile",
      personVerified: true,
      text: "Hello",
      attachments: [],
      streaming: false,
      createdAt: at,
      updatedAt: at,
    });
    expect(wire).toHaveProperty("personVerified", true);
    const decoded = decodeStockMessage(wire);
    expect(decoded).toMatchObject({ creationSource: "mobile" });
    expect(decoded).not.toHaveProperty("personVerified");
    expect(() => decodeStockMessage({ ...wire, creationSource: "verified-person" })).toThrow();
  }).pipe(Effect.provide(NodeServices.layer)),
);
