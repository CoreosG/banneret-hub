import { ThreadId } from "@t3tools/contracts";

import { Button } from "../../components/ui/button";
import type { RelayTarget } from "../enrolmentStore";
import { useChatRead } from "./client";
import { RecipeForm } from "./RecipeForm";
import { readRecipeSetup } from "./recipes";

export function RecipeSetupReview({
  threadId,
  target,
  workspaceId,
  conversationId,
  conversationName,
  close,
  saved,
}: {
  threadId: string;
  target: RelayTarget;
  workspaceId: string;
  conversationId: string;
  conversationName: string;
  close: () => void;
  saved: () => void;
}) {
  const setup = useChatRead(
    () => readRecipeSetup(target.environmentId, ThreadId.make(threadId)),
    threadId,
  );
  if (
    setup.error ||
    setup.value === null ||
    (setup.value &&
      (setup.value.relayOrigin !== target.relayOrigin ||
        setup.value.conversationId !== conversationId))
  ) {
    return (
      <div className="flex items-center gap-2 border-b p-2 text-sm">
        <p role="alert">This recipe setup is unavailable.</p>
        <Button size="sm" variant="outline" onClick={close}>
          Close
        </Button>
      </div>
    );
  }
  if (!setup.value)
    return (
      <p role="status" className="border-b p-2 text-sm">
        Loading recipe setup…
      </p>
    );
  return (
    <RecipeForm
      target={target}
      workspaceId={workspaceId}
      conversationId={conversationId}
      conversationName={conversationName}
      recipes={[]}
      setup={setup.value}
      close={close}
      saved={saved}
    />
  );
}
