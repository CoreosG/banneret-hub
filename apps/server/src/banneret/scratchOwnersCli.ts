// Banneret Hub: `thread scratch-owners repair`. A person runs it on this machine when the No project
// ownership file cannot be read. No MCP tool repairs it, so an agent never decides where threads go.
import { describeScratchOwnersRepair } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { Command, Flag, GlobalFlag, Prompt } from "effect/cli";

import { projectLocationFlags, resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { repairScratchOwners } from "./ScratchOwnership.ts";

const repairCommand = Command.make("repair", {
  ...projectLocationFlags,
  yes: Flag.Boolean("yes").pipe(
    Flag.withDescription("Repair without asking."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Rewrite an unreadable scratch-owners.json from what it still holds, after a backup.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
      });
      yield* Effect.gen(function* () {
        const preview = yield* repairScratchOwners();
        yield* Console.log(describeScratchOwnersRepair(preview));
        if (preview.state !== "preview") return;
        const confirmed =
          flags.yes ||
          (yield* Prompt.run(Prompt.Confirm({ message: "Repair it?", initial: false })));
        if (!confirmed) return yield* Console.log("Nothing changed.");
        yield* Console.log(
          describeScratchOwnersRepair(yield* repairScratchOwners(preview.fingerprint)),
        );
      }).pipe(Effect.provide(ServerConfig.layer(config)));
    }),
  ),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const scratchOwnersCommand = Command.make("scratch-owners").pipe(
  Command.unlisted,
  Command.withDescription("Repair this machine's No project ownership file."),
  Command.withSubcommands([repairCommand]),
);
