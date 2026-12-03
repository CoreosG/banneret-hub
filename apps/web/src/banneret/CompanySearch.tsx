import { useActiveFeature } from "./featuresStore";
// Banneret Hub: the `/` search over the active workspace's company (board cards, map items, feed entries,
// people) and chat through the relay. Enter opens the result: a card in the Task
// dialog, a map item in its Map neighbourhood, a feed entry in its task or at its link, a person on Team.
import {
  CHAT_SEARCH_TOO_LONG,
  ChatSearch,
  chatSearchFits,
  type BanneretBoardTask,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { chatHref } from "./chat/ChannelRows";
import { chatRpc, useChatRead } from "./chat/client";
import { relayKey } from "./enrolmentStore";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { Kbd } from "../components/ui/kbd";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { cn } from "../lib/utils";
import { taskRef } from "./board.logic";
import { matchingMapItems, opensSearch, searchCompany } from "./boards.logic";
import { mergeFeedEntries } from "./feed.logic";
import { neighbourhoodSearch } from "./mapGraph.logic";
import { readableMaps } from "./mapChoice";
import { offersSection, safeLinkOut } from "./relayFeed.logic";
import { StatusMark } from "./StatusLegend";
import { nameRank, searchPeople } from "./team.logic";
import {
  closeCompanySearch,
  openCompanySearch,
  setCompanySearchAvailable,
  useCompanySearchStore,
} from "./companySearchStore";
import { type EnterpriseFeed, useEnterpriseFeed } from "./useEnterpriseFeed";
import { useOpenTask } from "./useOpenTask";

/** One result row. `open` runs after the dialog closes. */
export interface CompanySearchHit {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly detail: string;
  readonly status?: string | undefined;
  readonly open: () => void;
}

export interface CompanySearchContext {
  readonly query: string;
  readonly enterprise: EnterpriseFeed;
  readonly openTask: (task: BanneretBoardTask) => void;
  readonly navigate: ReturnType<typeof useNavigate>;
}

/** A kind of thing the search finds, as rows in its own groups. */
export type CompanySearchSource = (
  context: CompanySearchContext,
) => ReadonlyArray<CompanySearchHit>;

/** Every board's cards, the map's items and the feed's entries. */
const boardsMapFeed: CompanySearchSource = ({ query, enterprise, openTask, navigate }) => {
  const { feed } = enterprise;
  const hits = searchCompany(query, {
    boards: feed.board?.value ?? null,
    map: null,
    feed: mergeFeedEntries(feed.activity?.value?.entries ?? [], feed.activityOlder?.entries ?? []),
  });
  return [
    ...hits.cards.map(({ boardId, boardTitle, card }) => {
      const ref = taskRef(card.task);
      return {
        key: `card:${card.task.id}`,
        group: "Board cards",
        title: card.task.title,
        detail:
          card.kind === "draft"
            ? `${boardTitle} · Draft`
            : `${boardTitle} · ${ref.repo} ${ref.number}`,
        status: card.status,
        open: () => {
          if (card.kind === "draft")
            void navigate({
              to: "/board",
              search: { board: boardId, q: card.task.title },
            } as never);
          else openTask(card.task);
        },
      };
    }),
    ...(offersSection(feed, "map") ? readableMaps(feed.map) : [])
      .flatMap(({ id, title, map }) =>
        matchingMapItems(query, map).map((item) => {
          const stage = map.stages.find((candidate) => candidate.id === item.stageId);
          const plan = title ?? "Build map";
          return {
            key: `map:${id ?? ""}:${item.id}`,
            group: "Map items",
            title: item.title,
            detail: stage === undefined ? plan : `${plan} · ${stage.title}`,
            status: item.status,
            open: () => {
              const choice = id === undefined ? {} : { plan: id };
              if (feed.map?.restsOn === true)
                void navigate({
                  to: "/map",
                  search: { ...choice, ...neighbourhoodSearch(item.id) },
                } as never);
              else if (item.task !== undefined) openTask(item.task);
              else void navigate({ to: "/map", search: { ...choice, q: item.title } } as never);
            },
          };
        }),
      )
      .slice(0, 20),
    ...hits.feed.map((entry) => {
      const link = safeLinkOut(entry.link);
      return {
        key: `feed:${entry.id}`,
        group: "Feed",
        title: entry.summary,
        detail: entry.task === undefined ? "Feed" : `Feed · ${entry.task.title}`,
        status: entry.status,
        open: () => {
          if (entry.task !== undefined) openTask(entry.task);
          else if (link !== null) window.open(link, "_blank", "noopener,noreferrer");
          else void navigate({ to: "/feed", search: { q: entry.summary } } as never);
        },
      };
    }),
  ];
};

/** The team's people, by login, role or machine; a person opens expanded on Team. */
const people: CompanySearchSource = ({ query, enterprise, navigate }) =>
  (enterprise.feed.sections.includes("team")
    ? searchPeople(enterprise.feed.team?.value, query)
    : []
  ).map((person) => ({
    key: `person:${person.id}`,
    group: nameRank(person.login, query) < 2 ? "Matching people" : "People",
    title: person.login,
    detail: `Team · ${person.role.name}`,
    open: () => void navigate({ to: "/team", search: { person: person.login } } as never),
  }));

/** Every source, in result order. A page with its own kind of thing adds one here. */
const COMPANY_SEARCH_SOURCES: ReadonlyArray<CompanySearchSource> = [boardsMapFeed, people];

const decodeSearch = Schema.decodeUnknownSync(ChatSearch);
const filterChips = [
  "in:#",
  "from:@",
  "from:",
  "is:agent",
  "is:human",
  "kind:ask",
  "has:task",
  "task:#",
  "before:",
  "after:",
];
function highlightWords(snippet: string, query: string) {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !/^(in|from|is|kind|has|task|before|after):/.test(w));
  const pieces = [];
  const text = snippet.toLowerCase();
  let pos = 0;
  while (pos < snippet.length) {
    const hit = words
      .map((word) => ({ word, index: text.indexOf(word, pos) }))
      .filter((h) => h.index >= 0)
      .sort((a, b) => a.index - b.index)[0];
    if (!hit) break;
    pieces.push(
      snippet.slice(pos, hit.index),
      <mark key={hit.index}>{snippet.slice(hit.index, hit.index + hit.word.length)}</mark>,
    );
    pos = hit.index + hit.word.length;
  }
  return [...pieces, snippet.slice(pos)];
}

function SearchBody(props: { readonly enterprise: EnterpriseFeed }) {
  const { target, workspace } = props.enterprise;
  const openTask = useOpenTask(target);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [full, setFull] = useState(false);
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const enabled = props.enterprise.feed.chatFlags?.includes("search") === true;
  const searchKey = JSON.stringify([enabled, query, cursor, props.enterprise.feed.chatRevision]);
  const tooLong = enabled && !chatSearchFits(query);
  const result = useChatRead(async () => {
    if (!enabled || tooLong || !query.trim()) return { searchKey, page: null };
    const page = decodeSearch(
      await chatRpc.run(target, { kind: "search", query, ...(cursor ? { cursor } : {}) }),
    );
    return { searchKey, page };
  }, searchKey);
  const page = result.value?.searchKey === searchKey ? result.value.page : null;
  const messages: CompanySearchHit[] =
    (full ? page?.items : page?.items.slice(0, 5))?.map((m) => ({
      key: "message:" + m.messageId,
      group: "Messages",
      title: m.snippet,
      detail: [
        m.conversationName,
        m.author.kind === "person"
          ? m.author.login
          : m.author.kind === "agent"
            ? m.author.handle
            : "System",
        new Date(m.createdAt).toLocaleString(),
      ].join(" · "),
      open: () =>
        void navigate({
          href: chatHref(m.conversationId, m.threadRootId, m.messageId),
        }),
    })) ?? [];
  function changeQuery(value: string) {
    setQuery(value);
    setCursors([]);
    setHighlight(0);
  }
  const context = { query, enterprise: props.enterprise, openTask, navigate };
  const list: ReadonlyArray<CompanySearchHit> = [
    ...(full ? [] : COMPANY_SEARCH_SOURCES.flatMap((source) => source(context))),
    ...messages,
  ]
    .sort((a, b) => Number(b.group === "Matching people") - Number(a.group === "Matching people"))
    .map((hit) => ({
      ...hit,
      open: () => {
        closeCompanySearch();
        hit.open();
      },
    }));
  const active = list.length === 0 ? -1 : Math.min(highlight, list.length - 1);
  const groups = [...new Set(list.map((hit) => hit.group))];
  return (
    <>
      <DialogTitle className="sr-only">Search {workspace.name}</DialogTitle>
      <label className="flex items-center gap-2 border-b px-4 py-3">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          role="combobox"
          aria-expanded={list.length > 0}
          aria-controls="company-search-results"
          aria-activedescendant={active < 0 ? undefined : `company-search-${active}`}
          aria-label={`Search ${workspace.name}`}
          placeholder={
            full
              ? "Search messages"
              : enabled
                ? "Search the company and messages"
                : "Search tasks, the map, the feed and people"
          }
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
          value={query}
          onChange={(event) => {
            changeQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlight(Math.min(active + 1, list.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight(Math.max(active - 1, 0));
            } else if (event.key === "Enter" && active >= 0) {
              event.preventDefault();
              list[active]?.open();
            }
          }}
        />
        <Kbd>Esc</Kbd>
      </label>
      {enabled && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
          <button
            onClick={() => {
              setFull(!full);
              setCursors([]);
              setHighlight(0);
            }}
          >
            {full ? "All company results" : "Search all messages"}
          </button>
          {full &&
            filterChips.map((chip) => (
              <button
                key={chip}
                className="rounded-md border px-2 py-1"
                onClick={(e) => {
                  changeQuery((query.trim() + " " + chip).trim());
                  e.currentTarget.closest('[role="dialog"]')?.querySelector("input")?.focus();
                }}
              >
                {chip}
              </button>
            ))}
        </div>
      )}
      {enabled && result.error && <p role="alert">{result.error}</p>}
      {tooLong && (
        <p role="status" className="px-4 py-2 text-muted-foreground text-xs">
          {CHAT_SEARCH_TOO_LONG} Messages are not searched.
        </p>
      )}
      <div
        id="company-search-results"
        role="listbox"
        aria-label="Results"
        className="max-h-96 overflow-y-auto p-2"
      >
        {query.trim() === "" ? (
          <p className="px-2 py-3 text-muted-foreground text-sm">
            {full ? "Enter words or choose a filter." : "Type to search the company."}
          </p>
        ) : list.length === 0 ? (
          tooLong && full ? null : (
            <p className="px-2 py-3 text-muted-foreground text-sm">
              {enabled && !tooLong && !page && !result.error
                ? "Searching messages..."
                : "Nothing matches."}
            </p>
          )
        ) : (
          groups.map((group) => (
            <div key={group} role="group" aria-label={group} className="flex flex-col">
              <p className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">{group}</p>
              {list.map((hit, index) =>
                hit.group !== group ? null : (
                  <div
                    key={hit.key}
                    id={`company-search-${index}`}
                    role="option"
                    aria-selected={index === active}
                    tabIndex={-1}
                    data-hit={hit.key}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                      index === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                    )}
                    onMouseMove={() => setHighlight(index)}
                    onClick={hit.open}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") hit.open();
                    }}
                  >
                    {hit.status === undefined ? null : <StatusMark status={hit.status} />}
                    <span className="min-w-0 flex-1 truncate">
                      {hit.group === "Messages" ? highlightWords(hit.title, query) : hit.title}
                    </span>
                    <span className="shrink-0 truncate text-muted-foreground text-xs">
                      {hit.detail}
                    </span>
                  </div>
                ),
              )}
            </div>
          ))
        )}
      </div>
      {full && (
        <div className="flex gap-2 px-4 text-sm">
          {cursor && (
            <button onClick={() => setCursors((c) => c.slice(0, -1))}>Previous page</button>
          )}
          {page?.nextCursor && (
            <button onClick={() => setCursors((c) => [...c, page.nextCursor!])}>Next page</button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The dialog and its `/` key, for the whole app: WorkspacesHost mounts it once, so the key works on
 * every page whether or not the sidebar is shown. It is off without a joined company, and on Settings
 * and Usage, which keep `/` for their own search.
 */
export function CompanySearchHost() {
  const enterprise = useEnterpriseFeed();
  const onModalPage = isAppModalPage(useLocation({ select: (location) => location.pathname }));
  const available = useActiveFeature("companySearch") && enterprise !== null && !onModalPage;
  const open = useCompanySearchStore((state) => state.open);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the openers whether there is a company to search, and owns the one document key listener
  useEffect(() => {
    setCompanySearchAvailable(available);
    if (!available) return;
    const onKey = (event: KeyboardEvent) => {
      if (!opensSearch(event)) return;
      event.preventDefault();
      openCompanySearch();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      setCompanySearchAvailable(false);
    };
  }, [available]);
  return (
    <Dialog
      open={open && available && enterprise !== null}
      onOpenChange={(next) => (next ? openCompanySearch() : closeCompanySearch())}
    >
      {open && available && enterprise !== null ? (
        <DialogPopup
          showCloseButton={false}
          className="max-w-xl overflow-hidden"
          data-testid="company-search"
        >
          <SearchBody
            key={relayKey(enterprise.target) + enterprise.enrolment.me?.login}
            enterprise={enterprise}
          />
        </DialogPopup>
      ) : null}
    </Dialog>
  );
}
