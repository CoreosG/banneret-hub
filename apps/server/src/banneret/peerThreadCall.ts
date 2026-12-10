import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { McpSchema, type McpServer } from "effect/ai";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { localMachineLabel } from "./deviceConfirmationRefusal.ts";

const tools = new Set([
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
]);
const encodeRefusal = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ code: Schema.Literal("capability_denied"), message: Schema.String }),
  ),
);
type Registration = Parameters<McpServer.McpServer["Service"]["addTool"]>[0];
type PeerThreadRefusal = "unconfirmed" | "access" | "agent";

export const PeerThreadCall = Context.Reference<
  | {
      readonly sessionId: string;
      readonly target: string | undefined;
      readonly list: boolean;
      readonly refusal: Ref.Ref<PeerThreadRefusal | undefined>;
    }
  | undefined
>("banneret/PeerThreadCall", { defaultValue: () => undefined });

/** Preserve the typed thread service while returning the authorization failure at the tool boundary. */
export function withPeerThreadCall(registration: Registration): Registration {
  if (!tools.has(registration.tool.name)) return registration;
  return {
    ...registration,
    handle: Effect.fn("Banneret.peerThreadCall")(function* (args) {
      const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
      if (scope?.thread !== undefined || !scope?.client?.linked)
        return yield* registration.handle(args);
      const target =
        typeof args === "object" &&
        args !== null &&
        "threadId" in args &&
        typeof args.threadId === "string"
          ? args.threadId
          : undefined;
      const refusal = yield* Ref.make<PeerThreadRefusal | undefined>(undefined);
      const list = registration.tool.name === "t3_thread_list";
      const result = yield* registration.handle(args).pipe(
        Effect.provideService(PeerThreadCall, {
          sessionId: scope.client.sessionId,
          target,
          list,
          refusal,
        }),
        Effect.result,
      );
      const denied = yield* Ref.get(refusal);
      if (
        denied &&
        (list ||
          result._tag === "Failure" ||
          ("isError" in result.success && result.success.isError))
      ) {
        const machine = yield* localMachineLabel;
        const messages = {
          unconfirmed: `This device isn't confirmed on ${machine}.${list ? "" : " The calling thread has no verified cross-workspace grant."} Confirm the incoming link in Settings → Sharing & access → Paired devices to confirm.`,
          access: `This link on ${machine} needs Full access to reach threads it did not start. Link the environment again with Full access.`,
          agent: `Run this tool from an agent thread on the linked environment to reach threads across workspaces on ${machine}.`,
        };
        return new McpSchema.CallToolResult({
          isError: true,
          content: [
            {
              type: "text",
              text: encodeRefusal({ code: "capability_denied", message: messages[denied] }),
            },
          ],
        });
      }
      if (result._tag === "Failure") return yield* result.failure;
      return result.success;
    }),
  };
}
