// Banneret Hub: the Banneret subcommands of `t3 thread`, gathered so upstream's thread.ts names one.
import { linkedMoveCommand } from "./linkedOrganizationCli.ts";
import { crossWorkspaceCommand } from "./crossWorkspaceCli.ts";
import { scratchOwnersCommand } from "./scratchOwnersCli.ts";
import { Command } from "effect/cli";
import { threadListWithWorkspace, type ThreadListFlags } from "./threadListCli.ts";
import { threadWorkspaceFlag } from "./localThreadCli.ts";

export { keepCliSessionAlive } from "./cliSession.ts";
export const configureThreadCli =
  <C, E, R>(
    list: Command.Command<"list", ThreadListFlags, C, E, R>,
    ...dependencies: Parameters<typeof threadListWithWorkspace>
  ) =>
  <I, PC, PE, PR>(command: Command.Command<"thread", I, PC, PE, PR>) =>
    command.pipe(
      Command.withSubcommands([
        list.pipe(Command.withHandler(threadListWithWorkspace(...dependencies))),
        // The command already carries the services and errors of its existing children.
        ...(command.subcommands.flatMap(({ commands }) =>
          commands.filter((child) => child.name !== list.name),
        ) as ReadonlyArray<Command.Command<string, unknown, unknown, PE, PR>>),
        crossWorkspaceCommand,
        scratchOwnersCommand,
        linkedMoveCommand,
      ]),
      Command.withGlobalFlags([threadWorkspaceFlag]),
    );
