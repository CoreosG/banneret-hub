import type { BanneretBoardCard, BanneretBoardEntry } from "@t3tools/contracts";
import { ChevronDownIcon, SquareKanbanIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../components/ui/combobox";
import { boardSizeLabel } from "./boards.logic";
import type { BoardLeaseContext } from "./leaseStore";

export function ProjectBoardPicker(props: {
  readonly boards: ReadonlyArray<BanneretBoardEntry>;
  readonly active: BanneretBoardEntry;
  readonly onPick: (id: string) => void;
}) {
  return (
    <Combobox
      items={props.boards}
      itemToStringLabel={(board) => board.title}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoHighlight
      value={props.active}
      onValueChange={(board) => {
        if (board && board.id !== props.active.id) props.onPick(board.id);
      }}
    >
      <ComboboxTrigger
        aria-label={`Board: ${props.active.title}`}
        data-testid="board-switcher"
        render={<Button variant="outline" size="sm" />}
        className="min-w-24 max-w-56 shrink"
      >
        <SquareKanbanIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{props.active.title}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      </ComboboxTrigger>
      <ComboboxPopup>
        <ComboboxSearchInput aria-label="Search boards" placeholder="Search boards" />
        <ComboboxEmpty>No boards match.</ComboboxEmpty>
        <ComboboxList>
          {(entry: BanneretBoardEntry) => (
            <ComboboxItem key={entry.id} value={entry}>
              <span className="min-w-0 truncate">{entry.title}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {boardSizeLabel(entry)}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

export function projectLeaseContext(
  entry: BanneretBoardEntry | null,
  card: BanneretBoardCard,
  login: string,
): BoardLeaseContext | undefined {
  const project = entry?.board?.project;
  if (!entry || !project || !card.projectItem) return undefined;
  const target = card.kind === "draft" ? project.conversionTarget : undefined;
  const titleOf = (id: string | undefined) =>
    project.statusOptions.find((status) => status.id === id && status.optionId)?.title;
  return {
    selection: {
      boardId: entry.id,
      itemId: card.projectItem.id,
      ...(target && { draftRepository: target.repository }),
    },
    takeStatus: titleOf(project.takeStatus),
    releaseStatus: titleOf(project.releaseStatus),
    login,
  };
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

export function ProjectCardFields({
  entry,
  card,
}: {
  readonly entry: BanneretBoardEntry | null;
  readonly card: BanneretBoardCard;
}) {
  const item = card.projectItem;
  if (!item) return null;
  const status =
    entry?.mode === "dev"
      ? entry.board?.project?.statusOptions.find((status) => status.id === item.status)?.title
      : undefined;
  const date = item.dueDate ? Date.parse(item.dueDate) : NaN;
  if (!status && !item.assignee && !Number.isFinite(date)) return null;
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-1">
      {status && <span>{status}</span>}
      {item.assignee && <span className="wrap-anywhere">Assigned to {item.assignee.login}</span>}
      {Number.isFinite(date) && <time dateTime={item.dueDate}>Due {day.format(date)}</time>}
    </span>
  );
}
