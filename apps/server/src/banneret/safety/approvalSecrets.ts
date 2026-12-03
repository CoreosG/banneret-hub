import {
  CHAT_SECRET_NOTICE,
  CHAT_SECRET_PATTERNS_NOTICE,
  chatToolHistoryInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { LocalSecretPolicy, REDACTED_JSON, redactSecretJson } from "./localSecretPolicy.ts";
import { builtInSecrets } from "./secretScan.ts";

const refusingMemoryWrite = /(?:^|[.:_ -])banneret_(?:memory_(?:propose|flag)|skills_propose)$/;

export const approvalSecrets = Effect.fnUntraced(function* (
  name: string,
  origin: string | null,
  args: string,
  context: string,
) {
  // Agent answers have their own redaction policy and do not go through the approval machine.
  if (chatToolHistoryInput(name, null) !== null || refusingMemoryWrite.test(name)) {
    const scanner = origin
      ? yield* (yield* BanneretEnrolment).relay(origin).pipe(
          Effect.flatMap((relay) => relay?.secretScanner ?? Effect.undefined),
          Effect.orElseSucceed(() => undefined),
        )
      : builtInSecrets;
    if (!scanner) return { refusal: CHAT_SECRET_PATTERNS_NOTICE } as const;
    if (redactSecretJson(args, [scanner]) !== args) return { refusal: CHAT_SECRET_NOTICE } as const;
  }
  const scanners = (yield* LocalSecretPolicy).scanners();
  if (!scanners) return { refusal: CHAT_SECRET_PATTERNS_NOTICE } as const;
  const maskedArgs = redactSecretJson(args, scanners) ?? REDACTED_JSON;
  const masked = maskedArgs !== args || redactSecretJson(context, scanners) !== context;
  return { args: maskedArgs, context: masked ? "null" : context, masked } as const;
});
