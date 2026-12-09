import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import type { HttpClientResponse } from "effect/http";
import { rpcMessageId } from "./upstreamMcpApproval.ts";

const decodeReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: rpcMessageId,
      error: Schema.optionalKey(Schema.Struct({ code: Schema.Number })),
      result: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);
export const upstreamReplyMissing = "The MCP server did not return a result for the approved call.";
const maxObservedReply = 256 * 1024;
/** Observe the handed-off stream without reading ahead or retaining arbitrary upstream content. */
export const reportUpstreamReply = (
  response: HttpClientResponse.HttpClientResponse,
  id: typeof rpcMessageId.Type | undefined,
  finish: (failure: string | null) => Effect.Effect<void>,
) => {
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  let reason: string | null | undefined;
  const read = (text: string) => {
    const reply = Option.getOrUndefined(decodeReply(text));
    if (!reply || reply.id !== id) return;
    if (reply.error) {
      reason = `The MCP server returned error ${reply.error.code}.`;
    } else if (reply.result !== undefined) {
      const { result } = reply;
      reason =
        typeof result === "object" &&
        result !== null &&
        "isError" in result &&
        result.isError === true
          ? "The MCP tool reported an error."
          : null;
    }
  };
  const parser = response.headers["content-type"]?.includes("text/event-stream")
    ? Sse.makeParser(
        (event) => {
          if (reason === undefined && event._tag === "Event") read(event.data);
        },
        { maxEventSize: maxObservedReply },
      )
    : undefined;
  const stream = response.stream.pipe(
    Stream.tap((chunk) =>
      Effect.suspend(() => {
        if (reason !== undefined) return Effect.void;
        if (parser) {
          if (parser.feed(decoder.decode(chunk, { stream: true })))
            reason = "The MCP server's reply was too large to confirm the result.";
        } else {
          bytes += chunk.byteLength;
          if (bytes > maxObservedReply) {
            json = "";
            reason = "The MCP server's reply was too large to confirm the result.";
          } else {
            json += decoder.decode(chunk, { stream: true });
          }
        }
        return reason === undefined ? Effect.void : finish(reason);
      }),
    ),
    Stream.onExit((exit) =>
      Effect.suspend(() => {
        if (!parser && reason === undefined && Exit.isSuccess(exit)) read(json + decoder.decode());
        return finish(reason === undefined ? upstreamReplyMissing : reason);
      }),
    ),
  );
  return Object.defineProperty(response, "stream", { value: stream });
};
