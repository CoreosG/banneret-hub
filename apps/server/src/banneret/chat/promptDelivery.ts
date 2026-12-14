import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";

export interface PromptDelivery {
  readonly session: string;
  readonly onAccept: Array<() => void>;
}

/** One cache per attachment kind. Preparing a prompt does not mean the provider accepted it. */
export function makePromptDelivery() {
  const delivered = new Map<string, { session: string; signature: string; message: string }>();
  return (
    delivery: PromptDelivery,
    thread: ProviderAdapterV2TurnInput["providerThread"],
    message: ProviderAdapterV2TurnInput["message"],
    signature: string | null,
  ) => {
    const previous = delivered.get(thread.id);
    if (
      previous?.session === delivery.session &&
      previous.signature === signature &&
      previous.message !== message.messageId
    )
      return false;
    delivery.onAccept.push(() => {
      delivered.delete(thread.id);
      if (signature === null) return;
      delivered.set(thread.id, {
        session: delivery.session,
        signature,
        message: message.messageId,
      });
      if (delivered.size > 512) delivered.delete(delivered.keys().next().value!);
    });
    return signature !== null;
  };
}
