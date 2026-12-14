import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { InlineButton } from "../components/ui/button";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { claudeAccountCommand } from "./WorkspaceAccount";
import { openWorkspaceDialog, useWorkspaces } from "./workspacesStore";

/** Holds that a choice in the workspace's Claude settings can clear. */
const FIXED_IN_SETTINGS: ReadonlySet<string> = new Set(["account_required", "account_changed"]);

/**
 * Why Claude work is held, with a way to the settings that clear it. It only opens them: it never
 * picks an account or sends, and it offers nothing when the workspace is not known here.
 */
export function ClaudeHoldNotice({
  environmentId,
  text,
  code,
  workspace,
}: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly code: string | undefined;
  readonly workspace: string | undefined;
}) {
  const allowed = useAtomValue(claudeAccountCommand.permissionAtom(environmentId));
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const machine =
    useEnvironmentIdentities().find((identity) => identity.environmentId === environmentId)
      ?.label ?? "the machine that runs this thread";
  const named = useWorkspaces().find((entry) => entry.id === workspace)?.name;
  const name = workspace === "personal" ? "Default workspace" : named;
  const fixable = code !== undefined && FIXED_IN_SETTINGS.has(code);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 px-2 text-xs text-muted-foreground wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]">
      <p role="status">{text}</p>
      {!fixable ? null : !allowed ? (
        <p>Choose the account from a device that can manage providers on {machine}.</p>
      ) : name === undefined || !connected ? (
        <p>
          Open Manage workspaces, choose this project’s workspace, then its account on {machine}.
        </p>
      ) : (
        <InlineButton
          onClick={() =>
            openWorkspaceDialog({
              kind: "manage",
              workspaceId: workspace === "personal" ? null : workspace!,
              claudeOn: environmentId,
            })
          }
        >
          Open Claude settings for {name} on {machine}
        </InlineButton>
      )}
    </div>
  );
}
