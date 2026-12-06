// Banneret Hub: `thread scratch-owners repair`. Ownership of No project threads is repaired by a person, in
// the app, which shows what is wrong and which threads wait for an owner. A shell cannot be told from a
// person, so this command shows and changes nothing, and asks the server nothing: what it would show names
// workspaces and thread titles. It only says where to repair.
import * as Console from "effect/Console";
import { Command } from "effect/cli";

import { projectLocationFlags } from "../cli/config.ts";

export const SCRATCH_OWNERS_REPAIR_HINT =
  "Repairing No project ownership is a person's job, made in the app: open the Hub and use Repair in the switcher's warning. This command changes nothing and shows nothing.";

const repairCommand = Command.make("repair", { ...projectLocationFlags }).pipe(
  Command.withDescription("Say where No project ownership is repaired: in the app, by a person."),
  Command.withHandler(() => Console.log(SCRATCH_OWNERS_REPAIR_HINT)),
);

// Unlisted: listed commands must each be named in upstream's feedback subjects (FeedbackReport.ts).
export const scratchOwnersCommand = Command.make("scratch-owners").pipe(
  Command.unlisted,
  Command.withDescription("Where this machine's No project ownership is repaired."),
  Command.withSubcommands([repairCommand]),
);
