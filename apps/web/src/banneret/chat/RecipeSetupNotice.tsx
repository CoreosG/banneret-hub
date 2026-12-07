import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { LockIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { recipeSetupHref } from "./chatLinks";
import { useChatRead } from "./client";
import { readRecipeSetup } from "./recipes";

export function RecipeSetupNotice({ thread }: { thread: ScopedThreadRef }) {
  const navigate = useNavigate();
  const setup = useChatRead(
    () => readRecipeSetup(thread.environmentId, thread.threadId),
    thread.threadId,
  );
  if (setup.error || !setup.value) return null;
  const href = recipeSetupHref(setup.value.conversationId, thread.threadId);
  return (
    <div className="flex flex-wrap items-center justify-between shrink-0 gap-2 rounded-lg border p-3 text-sm">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <LockIcon aria-hidden className="size-4" />
        Only you see this setup chat
      </span>
      <Button size="sm" variant="outline" onClick={() => void navigate({ href })}>
        Back to recipe form
      </Button>
    </div>
  );
}
