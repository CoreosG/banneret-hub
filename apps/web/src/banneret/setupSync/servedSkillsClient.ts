// Banneret Hub: this client's calls about the company skills a machine installs.
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  ServedSkillsError,
  type ServedSkillsInput,
  servedSkillsMethod,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";

export const servedSkillsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:served-skills",
  tag: servedSkillsMethod,
});

const isServedSkillsError = Schema.is(ServedSkillsError);

/** The machine's answer, or why there is none. */
export async function callServedSkills(environmentId: EnvironmentId, input: ServedSkillsInput) {
  const result = await runAtomCommand(
    appAtomRegistry,
    servedSkillsCommand,
    { environmentId, input },
    { reportFailure: false, reportDefect: false },
  );
  if (result._tag === "Success") return { ok: true as const, view: result.value };
  const error = Cause.squash(result.cause);
  return {
    ok: false as const,
    reason: isServedSkillsError(error) ? error.reason : ("failed" as const),
  };
}
