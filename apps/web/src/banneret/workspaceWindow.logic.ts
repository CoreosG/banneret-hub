// Banneret Hub: the rules of a workspace's own window.

/** Turns workspace windows on, in this device's browser storage. Off unless it reads "on". */
export const WORKSPACE_WINDOWS_FLAG_KEY = "banneret:workspace-windows";

export const workspaceWindowsOffered = (input: {
  readonly desktop: boolean;
  readonly flag: string | null;
  /** How many workspaces the person has besides Default. */
  readonly workspaces: number;
}) => input.desktop && input.flag === "on" && input.workspaces > 0;

// Everything else, such as Settings and Usage, assumes the main window and opens there.
const DRAWN_ROUTES: ReadonlySet<string> = new Set([
  "/_chat/",
  "/_chat/$environmentId/$threadId",
  "/_chat/draft/$draftId",
  "/_chat/today",
  "/_chat/needs",
  "/_chat/board",
  "/_chat/map",
  "/_chat/feed",
  "/_chat/team",
  "/_chat/personas",
  "/_chat/pool",
  "/_chat/chats",
  "/_chat/channels/$channelId",
]);

/** Whether a workspace window draws this route itself. */
export const workspaceWindowDraws = (routeId: string) => DRAWN_ROUTES.has(routeId);
