import { WorkspaceFeaturePage } from "../banneret/featuresStore";
import { createFileRoute } from "@tanstack/react-router";
import { ChannelPage } from "../banneret/chat/ChannelPage";
export const Route = createFileRoute("/_chat/channels/$channelId")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.recipeSetup === "string" && { recipeSetup: search.recipeSetup }),
    ...(typeof search.recipeDraft === "string" && { recipeDraft: search.recipeDraft }),
    message: typeof search.message === "string" ? search.message : undefined,
    thread: typeof search.thread === "string" ? search.thread : undefined,
  }),
  component: () => (
    <WorkspaceFeaturePage feature="teamChat">
      <ChannelRoute />
    </WorkspaceFeaturePage>
  ),
});
function ChannelRoute() {
  const { channelId } = Route.useParams();
  const { thread, message, recipeSetup, recipeDraft } = Route.useSearch();
  return (
    <ChannelPage
      id={channelId}
      root={thread}
      focus={message}
      recipeSetup={recipeSetup}
      recipeDraft={recipeDraft}
    />
  );
}
