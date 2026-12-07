// Banneret Hub: the Banneret subcommands of `t3 thread`, gathered so upstream's thread.ts names one.
import { crossWorkspaceCommand } from "./crossWorkspaceCli.ts";
import { scratchOwnersCommand } from "./scratchOwnersCli.ts";
import { Command } from "effect/cli";
import { threadWorkspaceFlag } from "./localThreadCli.ts";

export { keepCliSessionAlive } from "./cliSession.ts";
export const configureThreadCli = <I, C, E, R>(command: Command.Command<"thread", I, C, E, R>) =>
  command.pipe(
    Command.withSubcommands([
      // The command already carries the services and errors of its existing children.
      ...(command.subcommands.flatMap(({ commands }) => commands) as ReadonlyArray<
        Command.Command<string, unknown, unknown, E, R>
      >),
      crossWorkspaceCommand,
      scratchOwnersCommand,
    ]),
    Command.withGlobalFlags([threadWorkspaceFlag]),
  );
