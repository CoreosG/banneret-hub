import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { createElement } from "react";
import { WorkspaceNotificationDescription } from "./workspaceNotifications";

export { inActiveWorkspace, notificationDescription } from "./workspaceNotifications";

export const toastDescription = (thread: EnvironmentThreadShell, completion: boolean) =>
  createElement(WorkspaceNotificationDescription, { thread, completion });
