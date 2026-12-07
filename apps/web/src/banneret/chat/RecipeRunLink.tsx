import { Link } from "@tanstack/react-router";
import { ThreadId, type RecipeRunCard } from "@t3tools/contracts";
import type { RelayTarget } from "../enrolmentStore";
import { useCanChangeUsageGuard } from "../usageGuard/store";
import { useChatRead } from "./client";
import { recipeRunForCard } from "./recipes";

export function RecipeRunLink({
  target,
  card,
  revision,
}: {
  target: RelayTarget;
  card: RecipeRunCard;
  revision?: number | undefined;
}) {
  const person = useCanChangeUsageGuard(target.environmentId);
  const key = JSON.stringify([target, card]);
  const read = useChatRead(
    async () => ({ key, run: person ? await recipeRunForCard(target, card) : undefined }),
    JSON.stringify([key, person, revision]),
  );
  const threadId = person && read.value?.key === key ? read.value.run?.threadId : undefined;
  if (!threadId) return null;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: target.environmentId, threadId: ThreadId.make(threadId) }}
    >
      Open run chat
    </Link>
  );
}
