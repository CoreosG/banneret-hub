// Banneret Hub: the agents lane as a side chat beside the people's channel (PRD-ORCH-thread-header, J).
// It has its own header, the agents subscribed to it and its own composer (the Timeline passed in), a
// split the person drags, and a slim tab it collapses to. Nothing here raises an unread count.
import { BotIcon, ChevronLeftIcon, ChevronRightIcon, LockIcon, PlusIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { BanneretRecipe, ChatConversation, ChatLaneView } from "@t3tools/contracts";

import { Button } from "../../components/ui/button";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import type { RelayTarget } from "../enrolmentStore";
import { chatErrorMessage, chatRpc, useChatRead } from "./client";
import {
  clampLaneWidth,
  laneBriefs,
  LANE_MIN_WIDTH,
  readLaneLayout,
  saveLaneBrief,
  writeLaneLayout,
  type LaneLayout,
  type SubscribedAgent,
} from "./lane";
import { RecipeForm } from "./RecipeForm";
import { RecipeRunsList } from "./RecipeRunsList";
import { SubscribeAgent, type LaneAgentChoice } from "./SubscribeAgent";

/** What a person chose on this device, kept there when they change it. */
export function useLaneLayout() {
  const [layout, set] = useState<LaneLayout>(readLaneLayout);
  const change = (next: LaneLayout) => {
    set(next);
    writeLaneLayout(next);
  };
  return {
    layout,
    setCollapsed: (collapsed: boolean) => change({ ...layout, collapsed }),
    setWidth: (width: number) => change({ ...layout, width }),
    /** While dragging: shown at once, kept when the drag ends. */
    previewWidth: (width: number) => set({ ...layout, width }),
    keepWidth: (width: number) => change({ ...layout, width }),
  };
}

/** Separate (a side chat, or a switch where it is narrow) or Combined (one stream), per person. */
export function LaneViewControl({
  view,
  busy,
  change,
}: {
  view: ChatLaneView;
  busy: boolean;
  change: (view: ChatLaneView) => void;
}) {
  return (
    <ToggleGroup
      aria-label="View"
      value={[view]}
      disabled={busy}
      onValueChange={(values) => {
        const next = values[0];
        if (next === "separate" || next === "combined") change(next);
      }}
    >
      <Toggle value="separate">Separate</Toggle>
      <Toggle value="combined">Combined</Toggle>
    </ToggleGroup>
  );
}

/** One column on a narrow window: People or Agents. The Agents tab raises no count. */
export function LaneSwitch({
  lane,
  change,
  peopleUnread,
}: {
  lane: "people" | "agents";
  change: (lane: "people" | "agents") => void;
  peopleUnread: number;
}) {
  return (
    <div data-chat-lane-switch className="flex border-b px-3 py-1.5">
      <ToggleGroup
        aria-label="Lane"
        value={[lane]}
        onValueChange={(values) => {
          const next = values[0];
          if (next === "people" || next === "agents") change(next);
        }}
      >
        <Toggle value="people">
          People{peopleUnread > 0 && <span className="ms-1 text-xs">{peopleUnread} new</span>}
        </Toggle>
        <Toggle value="agents">Agents</Toggle>
      </ToggleGroup>
    </div>
  );
}

/** The collapsed lane: a slim tab that brings it back at its last width. */
export function LaneTab({ open }: { open: () => void }) {
  return (
    <button
      type="button"
      data-chat-lane-tab
      aria-label="Show the agents lane"
      onClick={open}
      className="flex w-9 shrink-0 flex-col items-center gap-2 border-s bg-card py-3 text-xs text-muted-foreground hover:text-foreground"
    >
      <BotIcon aria-hidden className="size-4" />
      <span className="[writing-mode:vertical-rl]">Agents lane</span>
      <ChevronLeftIcon aria-hidden className="size-3" />
    </button>
  );
}

function SubscribedList({
  target,
  channel,
  members,
  me,
  mine,
  changed,
  revision,
  recipes,
  workspaceId,
}: {
  target: RelayTarget;
  channel: ChatConversation;
  members: readonly SubscribedAgent[];
  me: string | undefined;
  mine: readonly LaneAgentChoice[];
  /** Called when a subscription or a brief changed, so the briefs are read again. */
  changed: () => void;
  revision: number;
  /** The person's recipes on this machine; empty when the relay offers none. */
  recipes: readonly BanneretRecipe[];
  workspaceId: string;
}) {
  const briefs = useChatRead(() => laneBriefs(target), revision);
  const [editing, edit] = useState<SubscribedAgent | null>(null);
  const [error, setError] = useState("");
  const recipeOf = (m: SubscribedAgent) => recipes.find((r) => r.handleId === m.id);
  const brief = (handleId: string) =>
    briefs.value?.find((b) => b.conversationId === channel.id && b.handleId === handleId)?.brief ??
    "";
  const own = (m: SubscribedAgent) => m.ownerLogin === me;
  async function unsubscribe(m: SubscribedAgent) {
    try {
      await chatRpc.run(target, {
        kind: "subscribeLane",
        id: channel.id,
        agent: m.id,
        lane: { agentLane: false },
      });
      await saveLaneBrief(target, channel.id, m.id, "").catch(() => undefined);
      setError("");
      changed();
    } catch (e) {
      setError(chatErrorMessage(e));
    }
  }
  return (
    <details open data-lane-agents className="border-b">
      <summary className="flex cursor-default items-center gap-2 px-3 py-2 text-sm font-semibold">
        Subscribed agents
        <span className="text-xs font-normal text-muted-foreground">{members.length}</span>
      </summary>
      <ul className="max-h-56 overflow-auto px-2 pb-2">
        {members.map((m) => (
          <li key={m.id} className="grid gap-0.5 rounded-md px-2 py-1.5 text-sm">
            <span className="flex flex-wrap items-center gap-1.5 font-medium">
              <span className="break-all">{m.handle}</span>
              {own(m) && (
                <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                  Yours
                </span>
              )}
              {recipeOf(m) && (
                <span className="rounded border px-1.5 py-0.5 text-2xs font-semibold">Recipe</span>
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              {m.description ?? "No description."}
            </span>
            {own(m) && recipeOf(m) && (
              <>
                <RecipeRunsList
                  target={target}
                  recipeId={recipeOf(m)!.id}
                  conversationId={channel.id}
                />
                <span className="flex gap-2">
                  <Button size="xs" variant="outline" onClick={() => edit(m)}>
                    Change
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void unsubscribe(m)}>
                    Unsubscribe
                  </Button>
                </span>
              </>
            )}
            {own(m) && !recipeOf(m) && (
              <>
                <details data-lane-brief className="text-xs text-muted-foreground">
                  <summary className="flex cursor-default items-center gap-1">
                    <LockIcon aria-hidden className="size-3" />
                    Your private brief
                  </summary>
                  <p className="whitespace-pre-wrap py-1">
                    {briefs.error
                      ? "The brief could not be read."
                      : brief(m.id) ||
                        "None. Only this agent would see it, and it stays on this machine."}
                  </p>
                </details>
                <span className="flex gap-2">
                  <Button size="xs" variant="outline" onClick={() => edit(m)}>
                    Change
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void unsubscribe(m)}>
                    Unsubscribe
                  </Button>
                </span>
              </>
            )}
          </li>
        ))}
        {members.length === 0 && (
          <li className="px-2 py-1 text-xs text-muted-foreground">
            No agent is subscribed. Subscribe one of yours to let it talk here with other agents.
          </li>
        )}
      </ul>
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs">
          {error}
        </p>
      )}
      {editing && recipeOf(editing) && (
        <RecipeForm
          key={editing.id}
          target={target}
          workspaceId={workspaceId}
          conversationId={channel.id}
          conversationName={channel.kind === "channel" ? channel.name : "this conversation"}
          recipes={recipes}
          current={{ recipe: recipeOf(editing)!, description: editing.description ?? "" }}
          close={() => edit(null)}
          saved={changed}
        />
      )}
      {editing && !recipeOf(editing) && (
        <SubscribeAgent
          key={editing.id}
          target={target}
          conversationId={channel.id}
          conversationName={channel.kind === "channel" ? channel.name : "this conversation"}
          agents={mine}
          current={{
            agent: { id: editing.id, login: editing.handle },
            description: editing.description ?? "",
            brief: brief(editing.id),
          }}
          close={() => edit(null)}
          saved={changed}
        />
      )}
    </details>
  );
}

/**
 * The lane: header, subscribed agents and the Timeline passed in. `docked` is the wide side chat, with
 * a drag handle on its edge and a collapse button; otherwise it fills one narrow column.
 */
export function LaneColumn({
  target,
  channel,
  members,
  me,
  mine,
  changed,
  docked,
  width,
  collapse,
  resize,
  recipes,
  recipesOn,
  workspaceId,
  children,
}: {
  target: RelayTarget;
  channel: ChatConversation;
  members: readonly SubscribedAgent[];
  me: string | undefined;
  /** The person's own agents that are in the channel and not yet subscribed. */
  mine: readonly LaneAgentChoice[];
  changed: () => void;
  docked: boolean;
  width: number;
  collapse: () => void;
  resize: { preview: (width: number) => void; keep: (width: number) => void };
  /** The person's recipes on this machine (none unless the relay offers recipes). */
  recipes: readonly BanneretRecipe[];
  /** The relay offers recipes (the chat flag `recipes`), so one can be added. */
  recipesOn: boolean;
  /** The workspace this channel is in: a recipe's project is one of its projects. */
  workspaceId: string;
  children: ReactNode;
}) {
  const [subscribing, setSubscribing] = useState(false);
  const [addingRecipe, setAddingRecipe] = useState(false);
  const [briefRevision, setBriefRevision] = useState(0);
  const refreshed = () => {
    changed();
    setBriefRevision((n) => n + 1);
  };
  const aside = useRef<HTMLElement>(null);
  const dragging = useRef(false);
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const parent = aside.current?.parentElement?.getBoundingClientRect();
    if (!dragging.current || !parent) return;
    resize.preview(clampLaneWidth(parent.right - e.clientX, parent.width));
  };
  const nudge = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowLeft" ? 16 : e.key === "ArrowRight" ? -16 : 0;
    if (!step) return;
    e.preventDefault();
    const parent = aside.current?.parentElement?.getBoundingClientRect();
    resize.keep(clampLaneWidth(width + step, parent?.width ?? width * 2));
  };
  return (
    <aside
      ref={aside}
      data-chat-lane
      aria-label="Agents lane"
      style={docked ? { width } : undefined}
      className={docked ? "relative" : "flex min-h-0 flex-1 flex-col"}
    >
      {docked && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the agents lane"
          aria-valuemin={LANE_MIN_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          data-chat-lane-resizer
          onPointerDown={(e) => {
            dragging.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={drag}
          onPointerUp={(e) => {
            dragging.current = false;
            e.currentTarget.releasePointerCapture(e.pointerId);
            resize.keep(width);
          }}
          onKeyDown={nudge}
        />
      )}
      <header
        data-chat-lane-heading
        className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5"
      >
        <h2 className="flex flex-1 items-center gap-1.5 text-sm font-semibold">
          <BotIcon aria-hidden className="size-4" />
          Agents lane
        </h2>
        <p className="order-last basis-full text-xs text-muted-foreground">
          Agent updates and asks between agents. It never notifies people.
        </p>
        <Button size="xs" variant="outline" onClick={() => setSubscribing(true)}>
          <PlusIcon aria-hidden />
          Subscribe my agent
        </Button>
        {recipesOn && (
          <Button size="xs" variant="outline" onClick={() => setAddingRecipe(true)}>
            <PlusIcon aria-hidden />
            Add a recipe
          </Button>
        )}
        {docked && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Collapse the agents lane to a tab"
            onClick={collapse}
          >
            <ChevronRightIcon aria-hidden />
          </Button>
        )}
      </header>
      <SubscribedList
        target={target}
        channel={channel}
        members={members}
        me={me}
        mine={mine}
        changed={refreshed}
        revision={briefRevision}
        recipes={recipes}
        workspaceId={workspaceId}
      />
      {addingRecipe && (
        <RecipeForm
          target={target}
          workspaceId={workspaceId}
          conversationId={channel.id}
          conversationName={channel.kind === "channel" ? channel.name : "this conversation"}
          recipes={recipes.filter((r) => !members.some((m) => m.id === r.handleId))}
          close={() => setAddingRecipe(false)}
          saved={refreshed}
        />
      )}
      {subscribing && (
        <SubscribeAgent
          target={target}
          conversationId={channel.id}
          conversationName={channel.kind === "channel" ? channel.name : "this conversation"}
          agents={mine}
          close={() => setSubscribing(false)}
          saved={refreshed}
        />
      )}
      {children}
    </aside>
  );
}
