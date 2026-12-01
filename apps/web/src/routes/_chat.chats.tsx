import { createFileRoute } from "@tanstack/react-router";

import { ChatsPage } from "../banneret/chat/ChatsPage";

export const Route = createFileRoute("/_chat/chats")({
  component: ChatsPage,
});
