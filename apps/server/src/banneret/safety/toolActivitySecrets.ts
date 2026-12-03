import { chatToolHistoryInput, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { LocalSecretPolicy, REDACTED, redactSecretJson } from "./localSecretPolicy.ts";
import type { SecretScanner } from "./secretScan.ts";

function redactToolActivity(
  item: OrchestrationV2TurnItem,
  scanners: () => readonly SecretScanner[] | undefined,
): OrchestrationV2TurnItem {
  if (item.type !== "dynamic_tool") return item;
  const policy = scanners();
  const mask = (value: unknown) => {
    if (value === undefined) return value;
    const json = JSON.stringify(value);
    if (json === undefined) return REDACTED;
    const safe = redactSecretJson(json, policy);
    return safe === json ? value : safe === undefined ? REDACTED : JSON.parse(safe);
  };
  return {
    ...item,
    input: mask(chatToolHistoryInput(item.toolName, item.input)),
    ...(item.output === undefined ? {} : { output: mask(item.output) }),
  };
}

export const makeToolActivityRedactor = Effect.gen(function* () {
  const secrets = yield* LocalSecretPolicy;
  return (item: OrchestrationV2TurnItem) => redactToolActivity(item, secrets.scanners);
});
