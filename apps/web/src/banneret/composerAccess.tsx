import { useAtomValue } from "@effect/atom-react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
  WorkspaceRelayAccess,
  WorkspaceRelayState,
} from "@t3tools/contracts";
import { CheckIcon, CircleCheckIcon, HandIcon } from "lucide-react";
import { memo, useId } from "react";
import { resolveComposerControlsOwnership as upstreamOwnership } from "../components/chat/composerControlsOwnership";
import { ComposerControl, ComposerControlIcon } from "../components/chat/ComposerControl";
import { useComposerMenuProps } from "../components/chat/composerEventScope";
import { useComposerMenuState } from "../components/chat/useComposerMenuState";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Menu, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

/**
 * The code Permissions block also holds the Workspace & relay chip, so the block always shows and
 * collapses as one: labels, then icons, then the ⋯ menu. The code chip still hides at its default.
 */
export function resolveComposerControlsOwnership(input: Parameters<typeof upstreamOwnership>[0]) {
  const base = upstreamOwnership(input);
  const blockHidden = input.measuredHiddenBlockCount > 0;
  const hiddenBlockIds = blockHidden ? (["mode"] as const) : ([] as const);
  return {
    ...base,
    showModeBlock: true,
    hiddenBlockCount: hiddenBlockIds.length,
    hiddenBlockIds,
    overflowShowsPermissions: blockHidden,
    pickerOwnsModeShortcut: !blockHidden && base.accessDisplay === "hidden",
  };
}

export const workspaceRelayFeed = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  { label: "Workspace & relay", tag: "server.banneretWorkspaceRelayWatch" },
);
const saveValue = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Save Workspace & relay",
  tag: "server.banneretWorkspaceRelaySet",
});

const workspaceRelayOptions = {
  ask: {
    label: "Ask first",
    icon: HandIcon,
    description: "Ask before moving threads between workspaces or writing to the relay.",
  },
  allow: {
    label: "Allow",
    icon: CircleCheckIcon,
    description: "Move threads and write to the relay without asking.",
  },
} as const;
const values = ["ask", "allow"] as const;

/** Saves a value for a thread, or the Settings default when `thread` is null. */
async function saveWorkspaceRelay(
  environmentId: ScopedThreadRef["environmentId"],
  target: { threadId: ThreadId; projectId?: ProjectId } | null,
  value: WorkspaceRelayAccess,
) {
  const reply = await runAtomCommand(appAtomRegistry, saveValue, {
    environmentId,
    input: { target, value },
  });
  if (reply._tag !== "Success")
    toastManager.add({ type: "error", title: "Could not save Workspace & relay." });
}

function useThreadState(thread: ScopedThreadRef) {
  const projectId = useComposerDraftStore((store) => store.getDraftSessionByRef(thread)?.projectId);
  const target = { threadId: thread.threadId, ...(projectId ? { projectId } : {}) };
  const result = useAtomValue(
    workspaceRelayFeed({ environmentId: thread.environmentId, input: { target } }),
  );
  return {
    target,
    state: result._tag === "Success" ? result.value : undefined,
  };
}

/** Two radio rows with their descriptions, then the note. Lives inside a Menu. */
function WorkspaceRelayRows(props: {
  state: WorkspaceRelayState;
  environmentId: EnvironmentId;
  onChange: (value: WorkspaceRelayAccess) => void;
}) {
  const descriptionId = useId();
  const writable = useAtomValue(saveValue.permissionAtom(props.environmentId));
  const locked =
    props.state.lockedReason ??
    (writable ? undefined : "This client cannot change Workspace & relay.");
  return (
    <div data-workspace-relay className="grid w-72 gap-1.5 px-2 py-1.5">
      <div className="font-medium text-muted-foreground text-xs">Workspace & relay</div>
      <MenuPrimitive.RadioGroup
        aria-label="Workspace & relay"
        value={props.state.value}
        onValueChange={(value: WorkspaceRelayAccess) => {
          if (value !== props.state.value) props.onChange(value);
        }}
        className="grid"
      >
        {values.map((value) => {
          const option = workspaceRelayOptions[value];
          const Icon = option.icon;
          return (
            <MenuPrimitive.RadioItem
              key={value}
              value={value}
              label={option.label}
              aria-label={option.label}
              disabled={!writable || (value === "allow" && locked !== undefined)}
              aria-describedby={`${descriptionId}-${value}`}
              closeOnClick
              className="-mx-2 grid cursor-pointer grid-cols-[1rem_1fr_1rem] items-start gap-x-2 rounded-sm px-2 py-1.5 outline-none data-disabled:cursor-not-allowed data-disabled:opacity-64 data-highlighted:bg-accent"
            >
              <Icon aria-hidden="true" className="mt-0.5 size-4 text-muted-foreground" />
              <span className="text-sm">{option.label}</span>
              <MenuPrimitive.RadioItemIndicator className="col-start-3 row-start-1 mt-0.5 flex">
                <CheckIcon aria-hidden="true" className="size-4" />
              </MenuPrimitive.RadioItemIndicator>
              <span
                id={`${descriptionId}-${value}`}
                className="col-start-2 text-muted-foreground text-xs leading-4"
              >
                {option.description}
              </span>
            </MenuPrimitive.RadioItem>
          );
        })}
      </MenuPrimitive.RadioGroup>
      <p className="text-muted-foreground text-xs leading-4">
        {locked ?? "Reads and move checks never ask. Code access is set under Permissions."}
      </p>
    </div>
  );
}

/** The composer chip, placed after the code Permissions chip in the same block. */
const WorkspaceRelayChip = memo(function WorkspaceRelayChip(props: {
  thread: ScopedThreadRef;
  size: "sm" | "xs";
  hidden: boolean;
}) {
  const { state, target } = useThreadState(props.thread);
  const menuProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  if (!state) return null;
  const option = workspaceRelayOptions[state.value];
  const allow = state.value === "allow";
  const description = state.lockedReason ?? option.description;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  size={props.size}
                  className="ps-1.5"
                  data-workspace-relay-chip={state.value}
                  aria-label={`Workspace & relay: ${option.label}`}
                />
              }
            />
          }
        >
          <ComposerControlIcon
            icon={option.icon}
            size={props.size}
            {...(allow ? { className: "text-current" } : {})}
          />
          <span data-composer-control-label className={props.size === "xs" ? "sr-only" : undefined}>
            {option.label}
          </span>
          {allow && (
            // Shows only while the chip has no label, so Allow stays visible as an icon.
            <span
              aria-hidden="true"
              data-workspace-relay-dot
              className={
                props.size === "xs"
                  ? "pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-background"
                  : "pointer-events-none invisible absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-background [[data-composer-block-icon-only=true]_&]:visible"
              }
            />
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{`Workspace & relay: ${option.label}. ${description}`}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" {...menuProps}>
        <WorkspaceRelayRows
          state={state}
          environmentId={props.thread.environmentId}
          onChange={(value) => void saveWorkspaceRelay(props.thread.environmentId, target, value)}
        />
      </MenuPopup>
    </Menu>
  );
});

/** The same rows inside the ⋯ menu once the block has moved there. */
function WorkspaceRelaySection(props: { thread: ScopedThreadRef }) {
  const { state, target } = useThreadState(props.thread);
  if (!state) return null;
  return (
    <>
      <div className="mx-2 my-1 h-px bg-border" />
      <WorkspaceRelayRows
        state={state}
        environmentId={props.thread.environmentId}
        onChange={(value) => void saveWorkspaceRelay(props.thread.environmentId, target, value)}
      />
    </>
  );
}

export const RelayAccess = { Chip: WorkspaceRelayChip, Section: WorkspaceRelaySection };

/** Settings → Banneret: the value new threads on this machine start with. */
export function WorkspaceRelayDefault(props: { environmentId: EnvironmentId }) {
  const result = useAtomValue(
    workspaceRelayFeed({ environmentId: props.environmentId, input: { target: null } }),
  );
  const writable = useAtomValue(saveValue.permissionAtom(props.environmentId));
  if (result._tag !== "Success") return null;
  return (
    <SettingsSection title="New threads">
      <SettingsRow
        id="workspace-relay"
        title="Workspace & relay"
        description="What a new thread starts with. Delegated and linked threads always start on Ask first, and a company can keep Allow off in its workspace."
        control={
          <select
            aria-label="Workspace & relay for new threads"
            disabled={!writable}
            className="rounded-md border bg-background px-2 py-1 text-sm"
            value={result.value.defaultValue}
            onChange={(event) =>
              void saveWorkspaceRelay(
                props.environmentId,
                null,
                event.target.value === "allow" ? "allow" : "ask",
              )
            }
          >
            {values.map((value) => (
              <option key={value} value={value}>
                {workspaceRelayOptions[value].label}
              </option>
            ))}
          </select>
        }
      />
    </SettingsSection>
  );
}
