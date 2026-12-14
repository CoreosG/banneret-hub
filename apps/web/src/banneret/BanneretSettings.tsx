// Banneret Hub: the per-thread Banneret settings (docs/hub/map/safety.md#banneret-settings). The
// composer chip opens them like the model picker; Settings → Banneret holds the personal defaults.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  memoryChanged,
  threadChanges,
  type BanneretSettingsState,
  type EnvironmentId,
  type MemoryRole,
  type MemoryBox,
  type MemoryBoxes,
  memoryBoxes,
  normalizeBoxes,
  type MemorySetting,
  type ProjectId,
  type ScopedThreadRef,
  type SettingGroup,
  type SettingRow,
  type ThreadId,
  type ToolSettingValue,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  BrainIcon,
  CheckIcon,
  CircleCheckIcon,
  HandIcon,
  LockIcon,
  RadioTowerIcon,
  SearchIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, memo, useState, type ReactNode } from "react";
import { ComposerControl } from "../components/chat/ComposerControl";
import { useComposerMenuProps } from "../components/chat/composerEventScope";
import { SettingsSection } from "../components/settings/settingsLayout";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { MemoryChip } from "./memoryChip/MemoryChip";

export const banneretSettingsFeed = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  { label: "Banneret settings", tag: "server.banneretSettingsWatch" },
);
const saveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Save a Banneret setting",
  tag: "server.banneretSettingsSet",
});

type Target = { threadId: ThreadId; projectId?: ProjectId } | null;

async function save(
  environmentId: EnvironmentId,
  target: Target,
  id: string,
  value: ToolSettingValue | MemoryBoxes | null,
) {
  const reply = await runAtomCommand(appAtomRegistry, saveCommand, {
    environmentId,
    input: { target, id, value },
  });
  if (reply._tag !== "Success")
    toastManager.add({ type: "error", title: "Could not save this Banneret setting." });
}

/** The Banneret Hub mark: a swallow-tailed pennant on a lance. */
function BanneretMark(props: { className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" aria-hidden="true" className={props.className} fill="currentColor">
      <rect x="268" y="176" width="64" height="680" rx="32" />
      <circle cx="300" cy="168" r="52" />
      <path d="M332 236 H792 L660 400 L792 564 H332 Z" />
    </svg>
  );
}

const valueLabels: Record<ToolSettingValue, string> = { auto: "Auto", ask: "Ask", off: "Off" };
const relayOptions = {
  ask: {
    label: "Ask first",
    icon: HandIcon,
    description: "Ask before an agent writes to the company relay.",
  },
  auto: {
    label: "Allow",
    icon: CircleCheckIcon,
    description: "Agents write to the relay without asking.",
  },
} as const;
const relayLabel = (value: ToolSettingValue) => (value === "auto" ? "Allow" : "Ask first");
const lockTooltip = "Ask a workspace admin to change it.";

/** The chip's suffix: only what this thread changed. */
function chipSuffix(state: BanneretSettingsState) {
  const changes = threadChanges(state.rows);
  const count = changes.length + (memoryChanged(state) ? 1 : 0);
  if (count === 0) return undefined;
  if (count === 1 && changes[0]?.id === "relay" && changes[0].value === "auto") return "Allow";
  return `${count} ${count === 1 ? "change" : "changes"}`;
}

const memoryOptions: Record<MemoryBox, { label: string; short: string; description: string }> = {
  chat: {
    label: "This chat",
    short: "Chat",
    description: "A summary of this chat, kept on this machine.",
  },
  project: {
    label: "Project",
    short: "Project",
    description: "Notes for this project.",
  },
  workspace: {
    label: "Workspace",
    short: "Workspace",
    description: "Notes for everything in this workspace.",
  },
  personal: {
    label: "Personal",
    short: "Personal",
    description: "Your own notes, kept on your machines for all your workspaces.",
  },
};
const boxList = (boxes: ReadonlyArray<MemoryBox>) =>
  boxes.length ? boxes.map((box) => memoryOptions[box].label).join(" + ") : "Off";
/** The boxes after one is ticked or cleared. */
const toggled = (boxes: ReadonlyArray<MemoryBox>, box: MemoryBox) =>
  normalizeBoxes(boxes.includes(box) ? boxes.filter((b) => b !== box) : [...boxes, box]);
const memoryRoles: Record<MemoryRole, string> = {
  ordinary: "Ordinary chats",
  projectOrchestrator: "Project orchestrators",
  globalOrchestrator: "Main orchestrators",
};
const memoryRole: Record<MemoryRole, string> = {
  ordinary: "an ordinary chat",
  projectOrchestrator: "a project orchestrator",
  globalOrchestrator: "the main orchestrator",
};

/** Where the Memory value came from, with Reset when this level set it. */
function MemorySourceLine(props: PaneProps & { row: MemorySetting; id: string }) {
  const { row } = props;
  const reset = (label: string) => (
    <button
      type="button"
      disabled={!props.writable}
      className="cursor-pointer text-primary hover:underline disabled:cursor-default disabled:no-underline"
      onClick={() => void save(props.environmentId, props.target, props.id, null)}
    >
      {label}
    </button>
  );
  switch (row.source) {
    case "lock":
      return (
        <Tooltip>
          <TooltipTrigger
            render={<span className="inline-flex items-center gap-1 text-foreground" />}
          >
            <LockIcon aria-hidden="true" className="size-3" />
            {`Capped by ${props.state.company ?? "your company"}`}
          </TooltipTrigger>
          <TooltipPopup side="top">{lockTooltip}</TooltipPopup>
        </Tooltip>
      );
    case "unavailable":
      return props.state.warning ? (
        <span>Your settings could not be read · This chat only at most</span>
      ) : (
        <span>Company settings unavailable · This chat only at most</span>
      );
    case "thread":
      return (
        <span className="inline-flex items-center gap-1 text-foreground">
          This thread<span aria-hidden="true">·</span>
          {reset(row.resetTo ? `Reset to ${boxList(row.resetTo)}` : "Reset")}
        </span>
      );
    case "personal":
      return props.target === null ? (
        <span className="inline-flex items-center gap-1 text-foreground">
          Your default<span aria-hidden="true">·</span>
          {reset("Reset")}
        </span>
      ) : (
        <span>Your default</span>
      );
    case "company":
      return <span>Company default</span>;
    case "builtin":
      return (
        <span>
          {props.target === null ? "Built-in default" : `Built-in for ${memoryRole[row.role]}`}
        </span>
      );
  }
}

/** Why a Memory value cannot be picked here. */
function memoryBlocked(
  row: MemorySetting,
  box: MemoryBox,
  unreadable: boolean,
  company: string | undefined,
) {
  if (row.choices.includes(box)) return undefined;
  if (unreadable) return "Your settings could not be read.";
  if (box === "project" && (row.allowed ?? memoryBoxes).includes("project"))
    return "This chat has no project.";
  return row.source === "unavailable"
    ? "Company settings are unavailable."
    : `Not allowed by ${company ?? "your company"}`;
}

function MemorySection(props: PaneProps) {
  const row = props.state.memory?.[0];
  if (!row) return null;
  return (
    <div
      data-banneret-section="memory"
      data-memory-value={row.boxes.join(",")}
      data-source={row.source}
    >
      <div role="group" aria-label="Memory" className="grid">
        {memoryBoxes.map((box) => {
          const option = memoryOptions[box];
          const blocked = memoryBlocked(row, box, !!props.state.warning, props.state.company);
          const on = row.boxes.includes(box);
          return (
            <button
              key={box}
              type="button"
              role="checkbox"
              aria-checked={on}
              disabled={!props.writable || blocked !== undefined}
              className="grid cursor-pointer grid-cols-[1fr_1rem] items-start gap-x-2 rounded-sm p-1.5 text-start hover:bg-accent disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent"
              onClick={() =>
                void save(props.environmentId, props.target, "memory", toggled(row.boxes, box))
              }
            >
              <span className="inline-flex items-center gap-1.5 text-sm">
                {option.label}
                {blocked && <LockIcon aria-hidden="true" className="size-3" />}
              </span>
              {on ? <CheckIcon aria-hidden="true" className="mt-0.5 size-3.5" /> : <span />}
              <span className="text-muted-foreground text-xs leading-4">
                {blocked ?? option.description}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1 text-muted-foreground text-xs">
        <MemorySourceLine {...props} row={row} id="memory" />
      </div>
      <p className="px-1.5 text-muted-foreground text-xs leading-4">
        With no box ticked, memory is off. It never changes the provider's own memory.
      </p>
    </div>
  );
}

/** Settings → Banneret: the Memory value each kind of thread starts with. */
function MemoryDefaults(props: PaneProps) {
  return (
    <div data-banneret-section="memory" className="grid gap-1">
      {(props.state.memory ?? []).map((row) => (
        <div
          key={row.role}
          data-banneret-memory-role={row.role}
          className="grid grid-cols-[1fr_auto] items-center gap-x-2.5 gap-y-px rounded-sm p-1.5"
        >
          <span className="truncate text-sm">{memoryRoles[row.role]}</span>
          <span
            role="group"
            aria-label={`Memory for ${memoryRoles[row.role].toLowerCase()}`}
            className="inline-flex rounded-lg bg-input/40 p-0.5"
          >
            {memoryBoxes.map((box) => (
              <button
                key={box}
                type="button"
                role="checkbox"
                aria-checked={row.boxes.includes(box)}
                disabled={!props.writable}
                className={cn(
                  "inline-flex h-5.5 cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-1.5 font-medium text-muted-foreground text-xs disabled:cursor-default",
                  row.boxes.includes(box) &&
                    "bg-background text-foreground shadow-xs dark:bg-input/72 dark:shadow-none",
                )}
                onClick={() =>
                  void save(
                    props.environmentId,
                    null,
                    `memory:${row.role}`,
                    toggled(row.boxes, box),
                  )
                }
              >
                {memoryOptions[box].short}
              </button>
            ))}
          </span>
          <span className="col-span-2 text-muted-foreground text-xs">
            <MemorySourceLine {...props} row={row} id={`memory:${row.role}`} />
          </span>
        </div>
      ))}
    </div>
  );
}

interface PaneProps {
  state: BanneretSettingsState;
  environmentId: EnvironmentId;
  target: Target;
  writable: boolean;
}

function Highlight(props: { text: string; query: string }) {
  const { text, query } = props;
  if (!query) return text;
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const pieces: ReactNode[] = [];
  let at = 0;
  for (let hit = lower.indexOf(needle); hit !== -1; hit = lower.indexOf(needle, at)) {
    if (hit > at) pieces.push(<Fragment key={`t${at}`}>{text.slice(at, hit)}</Fragment>);
    pieces.push(
      <mark key={`m${hit}`} className="rounded-xs bg-warning/35 text-inherit">
        {text.slice(hit, hit + needle.length)}
      </mark>,
    );
    at = hit + needle.length;
  }
  if (at < text.length) pieces.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
  return pieces;
}

/** Where a row's value came from, with Reset when this level set it. */
function SourceLine(props: PaneProps & { row: SettingRow }) {
  const { row, state } = props;
  const reset = (label: string) => (
    <button
      type="button"
      disabled={!props.writable}
      className="cursor-pointer text-primary hover:underline disabled:cursor-default disabled:no-underline"
      onClick={() => void save(props.environmentId, props.target, row.id, null)}
    >
      {label}
    </button>
  );
  const resetTo =
    row.resetTo && (row.id === "relay" ? relayLabel(row.resetTo) : valueLabels[row.resetTo]);
  switch (row.source) {
    case "lock":
      return (
        <Tooltip>
          <TooltipTrigger
            render={<span className="inline-flex items-center gap-1 text-foreground" />}
          >
            <LockIcon aria-hidden="true" className="size-3" />
            {`Set by ${state.company ?? "your company"}`}
          </TooltipTrigger>
          <TooltipPopup side="top">{lockTooltip}</TooltipPopup>
        </Tooltip>
      );
    case "unavailable":
      return <span>Company settings unavailable</span>;
    case "thread":
      return (
        <span className="inline-flex items-center gap-1 text-foreground">
          This thread<span aria-hidden="true">·</span>
          {reset(resetTo ? `Reset to ${resetTo}` : "Reset")}
        </span>
      );
    case "personal":
      return props.target === null ? (
        <span className="inline-flex items-center gap-1 text-foreground">
          Your default<span aria-hidden="true">·</span>
          {reset("Reset")}
        </span>
      ) : (
        <span>Your default</span>
      );
    case "company":
      return <span>Company default</span>;
    case "relay":
      return <span>Follows Relay</span>;
    case "builtin":
      return <span>Built-in default</span>;
  }
}

function Segmented(props: PaneProps & { row: SettingRow; disabled: boolean }) {
  const { row } = props;
  const locked = row.source === "lock" || row.source === "unavailable";
  return (
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      {locked && <LockIcon aria-hidden="true" className="size-3" />}
      <span
        role="radiogroup"
        aria-label={row.name}
        aria-disabled={locked || props.disabled || undefined}
        className={cn(
          "inline-flex rounded-lg bg-input/40 p-0.5",
          (locked || props.disabled) && "opacity-64",
        )}
      >
        {(["auto", "ask", "off"] as const).map((value) => {
          if (!row.choices.includes(value)) return null;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={row.value === value}
              disabled={locked || props.disabled}
              className={cn(
                "inline-flex h-5.5 min-w-9.5 cursor-pointer items-center justify-center rounded-md px-1.5 font-medium text-muted-foreground text-xs disabled:cursor-default",
                row.value === value &&
                  "bg-background text-foreground shadow-xs dark:bg-input/72 dark:shadow-none",
              )}
              onClick={() => {
                if (row.value !== value)
                  void save(props.environmentId, props.target, row.id, value);
              }}
            >
              {valueLabels[value]}
            </button>
          );
        })}
      </span>
    </span>
  );
}

function ToolRow(props: PaneProps & { row: SettingRow; query: string; groupOff: boolean }) {
  const { row } = props;
  return (
    <div
      data-banneret-setting={row.id}
      data-source={row.source}
      className={cn(
        "grid grid-cols-[1fr_auto] items-center gap-x-2.5 gap-y-px rounded-sm p-1.5",
        row.source === "lock" && "bg-accent",
      )}
    >
      <span className="truncate text-sm">
        <Highlight text={row.name} query={props.query} />
      </span>
      <Segmented {...props} disabled={!props.writable || props.groupOff} />
      <span className="col-span-2 flex min-w-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground text-xs">
        <span className="truncate font-mono text-2xs">
          <Highlight text={row.id} query={props.query} />
        </span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0">
          {props.groupOff ? "Off for this thread" : <SourceLine {...props} />}
        </span>
      </span>
    </div>
  );
}

const sectionHeader = "px-1.5 pt-1 pb-0.5 font-medium text-muted-foreground text-xs";

function RelaySection(props: PaneProps) {
  const row = props.state.rows.find((candidate) => candidate.id === "relay");
  if (!row)
    return props.state.warning ? null : (
      <p className="px-1.5 py-1 text-muted-foreground text-xs leading-5">
        {props.target === null
          ? "Relay defaults appear when a workspace requires approval for tool calls."
          : "Relay settings appear when your workspace requires approval for tool calls."}
      </p>
    );
  const locked = row.source === "lock" || row.source === "unavailable";
  return (
    <div data-banneret-section="relay">
      <div role="radiogroup" aria-label="Relay" className="grid">
        {(["ask", "auto"] as const).map((value) => {
          const option = relayOptions[value];
          const Icon = option.icon;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={row.value === value}
              disabled={!props.writable || locked}
              className="grid cursor-pointer grid-cols-[1rem_1fr_1rem] items-start gap-x-2 rounded-sm p-1.5 text-start hover:bg-accent disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent"
              onClick={() => {
                if (row.value !== value)
                  void save(props.environmentId, props.target, "relay", value);
              }}
            >
              <Icon aria-hidden="true" className="mt-0.5 size-3.5 text-muted-foreground" />
              <span className="text-sm">{option.label}</span>
              {row.value === value ? (
                <CheckIcon aria-hidden="true" className="mt-0.5 size-3.5" />
              ) : (
                <span />
              )}
              <span className="col-start-2 text-muted-foreground text-xs leading-4">
                {option.description}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1 text-muted-foreground text-xs">
        <SourceLine {...props} row={row} />
      </div>
      <p className="p-1.5 text-muted-foreground text-xs leading-4">
        Tools not set one by one follow this: Ask first means Ask, Allow means Auto.
      </p>
    </div>
  );
}

function GroupHeader(props: PaneProps & { group: SettingGroup }) {
  return (
    <div className="flex items-center justify-between gap-2 px-1.5 pt-2 pb-0.5">
      <span className="truncate font-medium text-muted-foreground text-xs">{props.group.name}</span>
      <Switch
        size="sm"
        aria-label={`${props.group.name} in this thread`}
        checked={props.group.on}
        disabled={!props.writable}
        onCheckedChange={(on) =>
          void save(props.environmentId, props.target, `group:${props.group.id}`, on ? null : "off")
        }
      />
    </div>
  );
}

const toolsLegend = (state: BanneretSettingsState) =>
  state.rows.some((row) => row.id !== "relay")
    ? "Tools that write · Auto runs, Ask shows a card, Off blocks"
    : "Tools";

function ToolsSection(props: PaneProps & { query: string; header?: boolean }) {
  const tools = props.state.rows.filter((row) => row.id !== "relay");
  const matches = (row: SettingRow) =>
    !props.query || `${row.name} ${row.id}`.toLowerCase().includes(props.query.toLowerCase());
  const groupIds = [...new Set(tools.map((row) => row.group))];
  const groups: ReadonlyArray<SettingGroup> =
    props.state.groups.length > 0
      ? props.state.groups
      : groupIds.map((id) => ({
          id,
          name: id === "banneret" ? "Banneret tools" : id.replace(/^plugin:/, ""),
          on: true,
        }));
  const shown = tools.filter(matches);
  return (
    <div data-banneret-section="tools">
      {props.header !== false && (
        <div className={sectionHeader}>
          {props.query ? `Tools · ${shown.length} of ${tools.length}` : toolsLegend(props.state)}
        </div>
      )}
      {shown.length === 0 && !props.state.warning && (
        <p className="px-1.5 py-1 text-muted-foreground text-xs leading-5">
          {props.query
            ? "No tools match your search."
            : props.target === null
              ? "No tools have approval defaults you can change."
              : "No tools in this chat have individual approval settings."}
        </p>
      )}
      {groups.map((group) => {
        const rows = shown.filter((row) => row.group === group.id);
        if (props.query && rows.length === 0) return null;
        return (
          <div key={group.id} data-banneret-group={group.id}>
            {props.state.groups.length > 0 ? (
              <GroupHeader {...props} group={group} />
            ) : (
              groups.length > 1 && <div className={sectionHeader}>{group.name}</div>
            )}
            {rows.map((row) => (
              <ToolRow key={row.id} {...props} row={row} groupOff={!group.on} />
            ))}
            {!props.query &&
              props.state.rows.length > 0 &&
              rows.length === 0 &&
              group.id !== "banneret" && (
                <p className="px-1.5 pb-1 text-muted-foreground text-xs">
                  Its tools show here once an agent has used them.
                </p>
              )}
          </div>
        );
      })}
    </div>
  );
}

type SectionId = "relay" | "tools" | "memory";
const sections: ReadonlyArray<{ id: SectionId; label: string; icon: LucideIcon }> = [
  { id: "relay", label: "Relay", icon: RadioTowerIcon },
  { id: "tools", label: "Tools", icon: WrenchIcon },
  { id: "memory", label: "Memory", icon: BrainIcon },
];

/** Where the person last was in the popover, kept for this window so a reopen lands there. */
const lastView: { section: SectionId; scroll: number } = { section: "relay", scroll: 0 };
export const forgetPopoverViewForTests = () => {
  lastView.section = "relay";
  lastView.scroll = 0;
};
const restoreScroll = (element: HTMLDivElement | null) => {
  if (element) element.scrollTop = lastView.scroll;
};

function SettingsPopoverContent(props: PaneProps & { onClose: () => void }) {
  const [section, setSection] = useState<SectionId>(lastView.section);
  const [query, setQuery] = useState("");
  const changed = new Set<SectionId>(
    threadChanges(props.state.rows).map((row) => (row.id === "relay" ? "relay" : "tools")),
  );
  if (memoryChanged(props.state)) changed.add("memory");
  const searchable = props.state.rows.length > 8;
  const searching = searchable && query.trim() !== "";
  const index = sections.findIndex((candidate) => candidate.id === section);
  return (
    <div
      data-banneret-settings
      className="flex max-h-(--available-height) w-104 max-w-(--available-width) flex-col"
    >
      <div className="flex h-86.5 min-h-0">
        <div
          role="toolbar"
          aria-orientation="vertical"
          aria-label="Sections"
          className="relative flex w-11 shrink-0 flex-col gap-1 bg-muted/30 p-1"
        >
          {!searching && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out"
              style={{ top: 12 + index * 40 }}
            />
          )}
          {sections.map(({ id, label, icon: Icon }) => (
            <Tooltip key={id}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={!searching && section === id}
                    className={cn(
                      "relative flex aspect-square w-full cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10",
                      !searching && section === id && "text-foreground",
                    )}
                    onClick={() => {
                      setQuery("");
                      setSection(id);
                      lastView.section = id;
                      lastView.scroll = 0;
                    }}
                  />
                }
              >
                <Icon aria-hidden="true" className="size-5" />
                {changed.has(id) && (
                  <span
                    aria-hidden="true"
                    data-banneret-changed
                    className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary ring-2 ring-popover"
                  />
                )}
              </TooltipTrigger>
              <TooltipPopup side="left" sideOffset={8}>
                {label}
              </TooltipPopup>
            </Tooltip>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col border-border/70 border-l bg-muted/40">
          {searchable && (
            <label className="block min-w-0 shrink-0 cursor-text px-3 pt-2.5">
              <div className="relative -translate-y-px border-border/70 border-b pb-1.5 transition-colors focus-within:border-ring">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1.5 left-0 size-4 text-muted-foreground/55"
                />
                <input
                  type="search"
                  aria-label="Search Banneret settings"
                  placeholder="Search Banneret settings…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-6.5 w-full bg-transparent ps-5 text-sm leading-6.5 outline-none placeholder:text-muted-foreground"
                />
              </div>
            </label>
          )}
          <div
            ref={restoreScroll}
            onScroll={(event) => {
              if (!searching) lastView.scroll = event.currentTarget.scrollTop;
            }}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1.5 ps-2 pe-3"
          >
            <SettingsWarning state={props.state} />
            {searching ? (
              <ToolsSection {...props} query={query.trim()} />
            ) : (
              <>
                <div className={sectionHeader}>
                  {section === "tools" ? toolsLegend(props.state) : sections[index]!.label}
                </div>
                {section === "relay" ? (
                  <RelaySection {...props} />
                ) : section === "memory" ? (
                  <MemorySection {...props} />
                ) : (
                  <ToolsSection {...props} query="" header={false} />
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-border/70 border-t px-3 py-2 text-muted-foreground text-xs">
        <span>Read-only tools never ask.</span>
        <Link
          to="/settings/banneret"
          className="ms-auto whitespace-nowrap text-foreground hover:underline"
          onClick={props.onClose}
        >
          Defaults in Settings → Banneret
        </Link>
      </div>
    </div>
  );
}

export function useThreadSettings(thread: ScopedThreadRef) {
  const projectId = useComposerDraftStore((store) => store.getDraftSessionByRef(thread)?.projectId);
  const target = { threadId: thread.threadId, ...(projectId ? { projectId } : {}) };
  const result = useAtomValue(
    banneretSettingsFeed({ environmentId: thread.environmentId, input: { target } }),
  );
  const writable = useAtomValue(saveCommand.permissionAtom(thread.environmentId));
  const state = result._tag === "Success" ? result.value : undefined;
  return { target, writable: writable && !state?.warning, state };
}

/** The composer's Banneret chips: the settings chip, and what memory adds to each turn. */
export const BanneretChip = memo(function BanneretChip(props: {
  thread: ScopedThreadRef;
  size: "sm" | "xs";
}) {
  return (
    <>
      <SettingsChip {...props} />
      <MemoryChip {...props} />
    </>
  );
});

/** The composer chip: the Banneret mark, and what this thread changed. */
const SettingsChip = memo(function SettingsChip(props: {
  thread: ScopedThreadRef;
  size: "sm" | "xs";
}) {
  const { state, target, writable } = useThreadSettings(props.thread);
  const menuProps = useComposerMenuProps();
  const [open, setOpen] = useState(false);
  if (!state) return null;
  const suffix = chipSuffix(state);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size={props.size}
            className="ps-1.5"
            data-banneret-chip={suffix ?? ""}
            aria-label={suffix ? `Banneret settings, ${suffix}` : "Banneret settings"}
          />
        }
      >
        <BanneretMark className={cn("size-4", !suffix && "text-muted-foreground")} />
        <span data-composer-control-label>Banneret</span>
        {suffix && (
          <span data-composer-control-label className="font-normal text-muted-foreground">
            {`· ${suffix}`}
          </span>
        )}
      </PopoverTrigger>
      <PopoverPopup
        {...menuProps}
        side="top"
        align="end"
        collisionAvoidance={{ side: "shift", align: "shift" }}
        className="before:hidden"
        padding="none"
      >
        <SettingsPopoverContent
          state={state}
          environmentId={props.thread.environmentId}
          target={target}
          writable={writable}
          onClose={() => setOpen(false)}
        />
      </PopoverPopup>
    </Popover>
  );
});

/** Unreadable local settings: every row has failed closed and nothing can be changed. */
function SettingsWarning(props: { state: BanneretSettingsState }) {
  if (!props.state.warning) return null;
  return (
    <p
      role="alert"
      data-banneret-settings-warning
      className="mx-1.5 mb-1.5 rounded-sm bg-warning/15 p-1.5 text-warning-foreground text-xs leading-4"
    >
      {props.state.warning}
    </p>
  );
}

/** Settings → Banneret: the same sections, as the person's own defaults. */
export function BanneretSettingsDefaults(props: { environmentId: EnvironmentId }) {
  const result = useAtomValue(
    banneretSettingsFeed({ environmentId: props.environmentId, input: { target: null } }),
  );
  const writable = useAtomValue(saveCommand.permissionAtom(props.environmentId));
  if (result._tag !== "Success") return null;
  const pane: PaneProps = {
    state: result.value,
    environmentId: props.environmentId,
    target: null,
    writable: writable && !result.value.warning,
  };
  const wrap = (children: ReactNode) => (
    <div className="grid gap-1 px-2 py-2 sm:px-3">{children}</div>
  );
  return (
    <>
      <SettingsSection title="Relay">
        {wrap(
          <>
            <SettingsWarning state={result.value} />
            {result.value.rows.some((row) => row.id === "relay") && (
              <p className="px-1.5 text-muted-foreground text-xs">
                What your own threads start with.
              </p>
            )}
            <RelaySection {...pane} />
          </>,
        )}
      </SettingsSection>
      <SettingsSection title="Tools">
        {wrap(<ToolsSection {...pane} query="" header={result.value.rows.length > 0} />)}
      </SettingsSection>
      <SettingsSection title="Memory per thread">
        {wrap(
          <>
            <p className="px-1.5 text-muted-foreground text-xs">
              What each kind of thread remembers, unless a thread sets its own. A company may cap
              it.
            </p>
            <MemoryDefaults {...pane} />
          </>,
        )}
      </SettingsSection>
    </>
  );
}
