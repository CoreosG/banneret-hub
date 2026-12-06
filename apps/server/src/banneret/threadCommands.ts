// Banneret Hub: the Banneret subcommands of `t3 thread`, gathered so upstream's thread.ts names one.
import { crossWorkspaceCommand } from "./crossWorkspaceCli.ts";
import { scratchOwnersCommand } from "./scratchOwnersCli.ts";

export { keepLocalCliSessionAlive } from "./crossWorkspaceCli.ts";
export const banneretThreadCommands = [crossWorkspaceCommand, scratchOwnersCommand] as const;
