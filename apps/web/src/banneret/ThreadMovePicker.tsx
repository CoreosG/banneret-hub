// Banneret Hub: the one-step Move to… picker. One searchable list of every place on the thread's own
// machine; Enter moves (or copies, for a thread with a folder of its own) and the toast offers Undo.
import type { ScopedThreadRef, ThreadMovePlan } from "@t3tools/contracts";
import { CheckIcon, FolderIcon, FolderInputIcon, InboxIcon, LockIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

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
  const plan = askMovePlan;

  const known = (place: MovePlace): ThreadMovePlan | undefined => plans[place.key];
  const groups = source.groups.map((workspace): MoveWorkspace => {
    const first = known(workspace.places[0]!);
    const refusal =
      workspace.id !== source.sourceWorkspace && first?.mode === "refused"
        ? first.reason
        : undefined;
    return refusal && !workspace.reason ? { ...workspace, reason: refusal } : workspace;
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
  const items = visible.flatMap(({ workspace, places }) =>
    places.filter((place) => selectable(workspace, place)).map((place) => place.key),
  );
  const highlightedPlace = groups
    .flatMap((workspace) => workspace.places)
    .find((place) => place.key === highlighted);
  const highlightedPlan = highlightedPlace ? known(highlightedPlace) : undefined;

  const choose = (workspace: MoveWorkspace, place: MovePlace) => {
    closeMovePicker();
    const answer = known(place);
    const label = `${workspace.name} · ${place.label}`;
    const back = groups.flatMap((group) =>
      group.places.filter((row) => row.current).map((row) => ({ group, row })),
    )[0];
    void moveThread(
      threadRef,
      { ...place.target, label },
      {
        ...(answer ? { plan: answer } : {}),
        undo: {
          ...undoTarget({
            environmentId: threadRef.environmentId,
            project: source.project,
            sourceWorkspace: source.sourceWorkspace,
            destinationWorkspace: workspace.id,
          }),
          label: back
            ? `${back.group.name} · ${back.row.label}`
            : (groups.find((group) => group.id === source.sourceWorkspace)?.name ?? "Personal"),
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
        footerActionLabel={highlightedPlan?.mode === "copy" ? "Copy here" : "Move"}
        inputProps={{ placeholder: `Move “${source.title}” to…` }}
        items={items}
        mode="none"
        onItemHighlighted={(value) => {
          const key = typeof value === "string" ? value : null;
          setHighlighted(key);
          const place = groups.flatMap((workspace) => workspace.places).find((p) => p.key === key);
          if (place) plan(place);
        }}
        onValueChange={setQuery}
        panelSize="fill"
        testId="thread-move-picker"
        value={query}
      >
        {visible.length === 0 ? (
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
                      onClick={() => choose(workspace, place)}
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
