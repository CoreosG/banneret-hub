// Banneret Hub: the one-step Move to… picker. One searchable list of every place on the thread's own
// machine; Enter moves (or copies, for a thread with a folder of its own) and the toast offers Undo.
import {
  DEFAULT_WORKSPACE_LABEL,
  type ScopedThreadRef,
  type ThreadMovePlan,
} from "@t3tools/contracts";
import {
  CheckIcon,
  FolderIcon,
  FolderInputIcon,
  InboxIcon,
  LockIcon,
  MonitorUpIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";

import { useEnvironmentQuery } from "../state/query";
import { wakeableAtom } from "./machineWake";
import {
  openThreadHandoffDialog,
  readCanMoveThreads,
  threadHandoffEnvironment,
} from "../state/threadHandoff";
import { resolveThreadRouteRef } from "../threadRoutes";

import { useParams } from "@tanstack/react-router";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { CommandPaletteContent } from "../components/CommandPaletteContent";
import {
  CommandDialog,
  CommandDialogPopup,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "../components/ui/command";
import {
  planNote,
  placeMatches,
  undoTarget,
  type MovePlace,
  type MoveWorkspace,
} from "./threadMove.logic";
import { RoleStaysNote } from "./MoveFollowUps";
import { useOrchestratorRole } from "./orchestratorSurface/role";
import {
  askMovePlan,
  closeMovePicker,
  moveSource,
  moveThread,
  openMovePicker,
  useMovePicker,
  type MoveSource,
} from "./threadMoveStore";

/** The palette's Move thread to… for the open thread; the thread menu's own item is skipped there. */
export function useMovePaletteItems(): CommandPaletteActionItem[] {
  const openThread = resolveThreadRouteRef(useParams({ strict: false }));
  if (!openThread || !moveSource(openThread)) return [];
  return [
    {
      kind: "action",
      value: "banneret-move-thread",
      title: "Move thread to…",
      searchTerms: ["move", "workspace", "project", "no project"],
      icon: <FolderInputIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "thread.move",
      run: () => openMovePicker(openThread),
    },
  ];
}

export function ThreadMovePicker() {
  const ref = useMovePicker((state) => state.ref);
  const source = useMovePicker((state) => state.source);
  return (
    <CommandDialog
      open={ref !== null}
      onOpenChange={(open) => {
        if (!open) closeMovePicker();
      }}
    >
      {ref && source ? (
        <MovePickerPopup
          key={`${ref.environmentId}:${ref.threadId}`}
          threadRef={ref}
          source={source}
        />
      ) : null}
    </CommandDialog>
  );
}

const CONTINUE_ELSEWHERE_KEY = "banneret-continue-elsewhere";
const CONTINUE_ELSEWHERE_LABEL = "Continue on another machine…";

function MovePickerPopup({
  threadRef,
  source,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly source: MoveSource;
}) {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const plans = useMovePicker((state) => state.plans);
  const role = useOrchestratorRole(threadRef);

  const known = (place: MovePlace): ThreadMovePlan | undefined => plans[place.key];
  // A refusal is the whole workspace's when its No project and its first project refuse alike.
  const groups = source.groups.map((workspace): MoveWorkspace => {
    const [first, second] = workspace.places.slice(0, 2).map(known);
    const whole =
      workspace.id !== source.sourceWorkspace &&
      first?.mode === "refused" &&
      second?.mode === "refused" &&
      first.reason === second.reason;
    return whole && !workspace.reason && first.reason
      ? { ...workspace, reason: first.reason }
      : workspace;
  });
  const needle = query.trim().toLowerCase();
  const visible = groups
    .map((workspace) => ({
      workspace,
      places: workspace.places.filter((place) => placeMatches(place, workspace, needle)),
    }))
    .filter(({ places }) => places.length > 0);
  const refusedRow = (place: MovePlace) => {
    const answer = known(place);
    return answer?.mode === "refused" ? (answer.reason ?? "This thread cannot move.") : undefined;
  };
  const selectable = (workspace: MoveWorkspace, place: MovePlace) =>
    !workspace.reason && !place.current && !refusedRow(place);
  // Upstream's move to a linked machine, under the thread menu's conditions and one more: a machine is
  // linked that can take this thread now. The question is asked only where the row could show.
  const mayContinue = source.canContinue && readCanMoveThreads(threadRef.environmentId);
  const targets = useEnvironmentQuery(
    mayContinue
      ? threadHandoffEnvironment.options({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  // A sleeping machine with a wake command counts too: the dialog the row opens offers Wake.
  const wakeable = useAtomValue(wakeableAtom(threadRef.environmentId));
  const asleep = new Set(
    AsyncResult.isSuccess(wakeable)
      ? wakeable.value.filter((machine) => !machine.answers).map((machine) => machine.environmentId)
      : [],
  );
  const showContinue =
    mayContinue &&
    (targets.data?.options ?? []).some(
      (option) =>
        option.reason === null ||
        option.projectSelectionRequired === true ||
        asleep.has(option.environmentId),
    ) &&
    (needle === "" ||
      ["continue", "another machine", "move", "link"].some((term) => term.includes(needle)) ||
      CONTINUE_ELSEWHERE_LABEL.toLowerCase().includes(needle));
  const items = [
    ...visible.flatMap(({ workspace, places }) =>
      places.filter((place) => selectable(workspace, place)).map((place) => place.key),
    ),
    ...(showContinue ? [CONTINUE_ELSEWHERE_KEY] : []),
  ];
  const highlightedPlace = groups
    .flatMap((workspace) => workspace.places)
    .find((place) => place.key === highlighted);
  const highlightedPlan = highlightedPlace ? known(highlightedPlace) : undefined;

  const choose = async (workspace: MoveWorkspace, place: MovePlace) => {
    const wasKnown = known(place) !== undefined;
    const answer = await askMovePlan(place);
    // The picker closed, or the answer refuses: a refused row now says why.
    if (useMovePicker.getState().ref !== threadRef || answer.mode === "refused") return;
    // A copy is never a surprise: it needs a second Enter, with the footer reading Copy here.
    if (answer.mode === "copy" && !wasKnown) return;
    closeMovePicker();
    const label = `${workspace.name} · ${place.label}`;
    const back = groups.flatMap((group) =>
      group.places.filter((row) => row.current).map((row) => ({ group, row })),
    )[0];
    void moveThread(
      threadRef,
      { ...place.target, label },
      {
        plan: answer,
        undo: {
          ...undoTarget({
            environmentId: threadRef.environmentId,
            project: source.project,
            sourceWorkspace: source.sourceWorkspace,
            destinationWorkspace: workspace.id,
          }),
          label: back
            ? `${back.group.name} · ${back.row.label}`
            : (groups.find((group) => group.id === source.sourceWorkspace)?.name ??
              DEFAULT_WORKSPACE_LABEL),
        },
      },
    );
  };

  return (
    <CommandDialogPopup
      aria-label="Move thread"
      className="max-h-[min(36rem,80vh)] overflow-hidden"
      onBackdropPointerDown={closeMovePicker}
    >
      <CommandPaletteContent
        aria-label="Move thread"
        autoHighlight="always"
        footerActionLabel={
          highlighted === CONTINUE_ELSEWHERE_KEY
            ? "Continue"
            : highlightedPlan?.mode === "copy"
              ? "Copy here"
              : "Move"
        }
        inputProps={{
          placeholder: `Move “${source.title}” to…`,
          onKeyDown: (event) => {
            if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
              // Confirming an IME candidate must not choose a row.
              (
                event as typeof event & { preventBaseUIHandler?: () => void }
              ).preventBaseUIHandler?.();
          },
        }}
        items={items}
        mode="none"
        footerTrailing={role?.role === "main" ? <RoleStaysNote /> : null}
        onItemHighlighted={(value) => {
          const key = typeof value === "string" ? value : null;
          setHighlighted(key);
          const place = groups.flatMap((workspace) => workspace.places).find((p) => p.key === key);
          if (place) void askMovePlan(place);
        }}
        onValueChange={setQuery}
        panelSize="fill"
        testId="thread-move-picker"
        value={query}
      >
        {visible.length === 0 && !showContinue ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            No matching destinations.
          </div>
        ) : (
          <CommandList>
            {visible.map(({ workspace, places }) => (
              <CommandGroup key={workspace.id ?? "personal"}>
                <CommandGroupLabel>
                  <span className="flex items-center justify-between gap-3">
                    <span className="truncate">{workspace.name}</span>
                    {workspace.reason ? <Refusal>{workspace.reason}</Refusal> : null}
                  </span>
                </CommandGroupLabel>
                {places.map((place) =>
                  selectable(workspace, place) ? (
                    <CommandItem
                      key={place.key}
                      value={place.key}
                      aria-label={place.label}
                      aria-description={place.path}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void choose(workspace, place)}
                    >
                      <PlaceRow
                        place={place}
                        query={needle}
                        note={place.key === highlighted ? planNote(highlightedPlan) : undefined}
                      />
                    </CommandItem>
                  ) : (
                    <div
                      key={place.key}
                      role="option"
                      aria-disabled="true"
                      aria-selected="false"
                      aria-current={place.current ? "location" : undefined}
                      aria-label={place.label}
                      className={`flex min-h-8 select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm sm:min-h-7 ${
                        place.current ? "" : "opacity-50"
                      }`}
                    >
                      <PlaceRow place={place} query={needle} />
                      {place.current ? (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                          <CheckIcon className="size-3.5" />
                          Current
                        </span>
                      ) : !workspace.reason && refusedRow(place) ? (
                        <Refusal>{refusedRow(place)}</Refusal>
                      ) : null}
                    </div>
                  ),
                )}
              </CommandGroup>
            ))}
            {showContinue ? (
              <CommandGroup>
                <CommandGroupLabel>Another machine</CommandGroupLabel>
                <CommandItem
                  value={CONTINUE_ELSEWHERE_KEY}
                  aria-label={CONTINUE_ELSEWHERE_LABEL}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    closeMovePicker();
                    openThreadHandoffDialog(threadRef);
                  }}
                >
                  <MonitorUpIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm text-foreground">
                    {CONTINUE_ELSEWHERE_LABEL}
                  </span>
                </CommandItem>
              </CommandGroup>
            ) : null}
          </CommandList>
        )}
      </CommandPaletteContent>
    </CommandDialogPopup>
  );
}

function Refusal({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1 text-xs text-warning">
      <LockIcon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

function PlaceRow(props: {
  readonly place: MovePlace;
  readonly query: string;
  readonly note?: string | undefined;
}) {
  const Icon = props.place.kind === "none" ? InboxIcon : FolderIcon;
  return (
    <>
      <Icon className="size-4 shrink-0 self-start mt-0.5 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
          <span className="truncate">
            <Matched text={props.place.label} query={props.query} />
          </span>
          {props.place.folder ? (
            <span className="truncate text-xs text-muted-foreground">{props.place.folder}</span>
          ) : null}
        </span>
        {props.note ? <span className="text-xs text-muted-foreground">{props.note}</span> : null}
      </span>
    </>
  );
}

function Matched({ text, query }: { readonly text: string; readonly query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="font-semibold underline underline-offset-2">
        {text.slice(at, at + query.length)}
      </span>
      {text.slice(at + query.length)}
    </>
  );
}
