import type { RelayTarget } from "../enrolmentStore";
import { RecipeDraft } from "./RecipeDraft";
import { usePendingRecipes } from "./pendingRecipes";

export function RecipeDraftReview({
  target,
  conversationId,
  deliveryId,
  changed,
}: {
  target: RelayTarget;
  conversationId: string;
  deliveryId: string;
  changed?: (() => void) | undefined;
}) {
  const pending = usePendingRecipes(target);
  const run = pending.error
    ? undefined
    : pending.value?.find(
        (item) =>
          item.state === "kept" &&
          item.conversationId === conversationId &&
          item.deliveryId === deliveryId,
      );
  return (
    <section
      aria-label="Recipe draft review"
      className="m-2 grid max-h-[45%] shrink-0 gap-2 overflow-y-auto rounded-lg border border-primary p-3 text-sm ring-1 ring-primary/50"
    >
      {run ? (
        <>
          <h3 className="break-words font-semibold">{run.recipeName}</h3>
          {run.invocation?.text && (
            <blockquote className="line-clamp-3 break-words border-s-2 ps-2 text-xs text-muted-foreground">
              {run.invocation.text}
            </blockquote>
          )}
          <RecipeDraft
            target={target}
            run={run}
            refresh={() => {
              pending.refresh();
              changed?.();
            }}
          />
        </>
      ) : (
        <p role="status" className="text-muted-foreground">
          {pending.error
            ? "Could not load this draft."
            : pending.value
              ? "This draft is no longer waiting for review."
              : "Loading draft…"}
        </p>
      )}
    </section>
  );
}
