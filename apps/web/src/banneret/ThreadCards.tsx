import { createContext, useContext, useRef, type ComponentProps, type ReactNode } from "react";
import { RecipeSetupNotice } from "./chat/RecipeSetupNotice";
import { KeyRoundIcon } from "lucide-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  ComposerBannerStack,
  type ComposerBannerStackItem,
} from "../components/chat/ComposerBannerStack";
import { ThreadTimeline as Timeline } from "../components/chat/ThreadTimeline";
import { ProviderSubagentBar as SubagentBar } from "../components/chat/ProviderSubagentBar";
import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useLocation } from "@tanstack/react-router";
import { useCallApprovalCards } from "./CallApprovals";
import { heldCallHash } from "./heldCallHash";
import { ThreadHeldContinue } from "./HeldContinue";
import { useMemoryStrip } from "./MemoryStrip";
import { NeedsYouStrip } from "./orchestratorSurface/NeedsYouStrip";
import { usePersonaChat } from "./personas/PersonaChat";
import { ThreadSignIns } from "./SourceSignIns";
import { ThreadProjectOffers } from "./ThreadProjectOffers";
import { MemoryRoundupCard } from "./memoryChip/MemoryRoundup";
import { UsageSwitchCards } from "./usageGuard/UsageSwitchCard";
import { TimelineCardsContext, type TimelineCard } from "./timelineCards";
import "./threadCards.css";

const ThreadCardsContext = createContext<{
  banner: ComposerBannerStackItem | null;
  cards: readonly TimelineCard[];
  footer: ReactNode;
  wrapTimeline: (timeline: ReactNode) => ReactNode;
} | null>(null);

export const useDecisionBanner = () => useContext(ThreadCardsContext)?.banner;

export function ProviderSubagentBar(props: ComponentProps<typeof SubagentBar>) {
  const banner = useDecisionBanner();
  return (
    <>
      {banner && <ComposerBannerStack items={[banner]} detached />}
      <SubagentBar {...props} />
    </>
  );
}

function decisionBanner(
  approvals: readonly ReactNode[],
  memory: ReturnType<typeof useMemoryStrip>["pending"],
  showNow: boolean,
): ComposerBannerStackItem | null {
  // Memory never adds to this count: it counts exact-call approvals only. A memory proposal alone gets a
  // banner with no number.
  const count = approvals.length;
  if (count === 0 && memory.count === 0 && !memory.canUndo) return null;
  return {
    id: "thread-decisions",
    variant: "warning",
    icon: <KeyRoundIcon />,
    title:
      count > 0
        ? `${count} waiting for your decision`
        : memory.count > 0
          ? "Memory proposals to review"
          : "Memory proposals confirmed",
    actions: (
      <DecisionReview defaultOpen={showNow}>
        <div className="max-h-[50dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
          {approvals}
          {(memory.count > 0 || memory.canUndo) && memory.content}
        </div>
      </DecisionReview>
    ),
  };
}

function DecisionReview({ children, defaultOpen }: { children: ReactNode; defaultOpen: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLElement | null>(null);
  const outsideFocusFrame = useRef<number | null>(null);
  function composerFocusTarget() {
    const target = editor.current;
    if (!target?.isConnected) return false;
    if (target.checkVisibility()) return target;
    target
      .closest("[data-chat-composer-surface]")
      ?.querySelector<HTMLButtonElement>("[data-chat-composer-transition-prompt]")
      ?.click();
    return false;
  }
  return (
    <Popover
      defaultOpen={defaultOpen}
      onOpenChange={(open) => {
        if (outsideFocusFrame.current !== null) {
          window.cancelAnimationFrame(outsideFocusFrame.current);
          outsideFocusFrame.current = null;
        }
        if (open) {
          editor.current =
            trigger.current
              ?.closest("[data-chat-column]")
              ?.querySelector<HTMLElement>('[data-testid="composer-editor"]') ?? null;
        } else {
          // The outside pointer press can focus the timeline after Base UI restores focus.
          outsideFocusFrame.current = window.requestAnimationFrame(() => {
            outsideFocusFrame.current = null;
            const target = composerFocusTarget();
            if (target) target.focus({ preventScroll: true });
          });
        }
      }}
    >
      <PopoverTrigger
        ref={trigger}
        data-banneret-decision-trigger
        render={<Button type="button" size="xs" variant="outline" aria-label="Review decisions" />}
      >
        Review
      </PopoverTrigger>
      <PopoverPopup
        aria-label="Pending decisions"
        data-banneret-decision-popup
        side="top"
        className="w-[min(32rem,calc(100vw-2rem))]"
        finalFocus={composerFocusTarget}
      >
        {children}
      </PopoverPopup>
    </Popover>
  );
}

export function ThreadCards({
  routeThreadRef,
  isServerThread,
  isWorking,
  children,
}: {
  routeThreadRef: ScopedThreadRef;
  isServerThread: boolean;
  isWorking: boolean;
  children: ReactNode;
}) {
  const thread = routeThreadRef;
  const { footer, pending, cards, wrapTimeline } = useMemoryStrip(
    thread,
    true,
    isWorking,
    isServerThread,
  );
  const persona = usePersonaChat(thread);
  const local = useCallApprovalCards(thread.environmentId, thread.threadId, isServerThread).filter(
    ({ call }) => call.threadId === thread.threadId,
  );
  const waiting = local.filter(({ call }) => call.state === "pending");
  // A Needs you row that names one held call opens the thread with its decision list showing.
  const hash = useLocation({ select: (location) => location.hash });
  const named = waiting.some(({ call }) => hash === heldCallHash(call.id));
  return (
    <ThreadCardsContext
      value={
        isServerThread
          ? {
              banner: decisionBanner(
                waiting.map(({ content }) => content),
                pending,
                named,
              ),
              cards: [
                ...cards,
                ...persona.cards,
                ...local.flatMap(({ call, content }) =>
                  call.state !== "pending" && call.turn ? [{ turn: call.turn, content }] : [],
                ),
              ],
              footer: (
                <>
                  {thread.threadId.startsWith("recipe-setup-") && (
                    <RecipeSetupNotice key={thread.threadId} thread={thread} />
                  )}
                  {persona.footer}
                  {footer}
                  <ThreadHeldContinue {...thread} />
                  <ThreadProjectOffers {...thread} />
                  <ThreadSignIns {...thread} />
                  <UsageSwitchCards thread={thread} />
                  <MemoryRoundupCard thread={thread} />
                </>
              ),
              // Needs you sits above the messages; the Memory panel covers both.
              wrapTimeline: (timeline) =>
                wrapTimeline(
                  <>
                    <NeedsYouStrip {...thread} />
                    {timeline}
                  </>,
                ),
            }
          : null
      }
    >
      {children}
    </ThreadCardsContext>
  );
}

export function ThreadTimeline(props: ComponentProps<typeof Timeline>) {
  const view = useContext(ThreadCardsContext);
  if (!view) return <Timeline {...props} />;
  return view.wrapTimeline(
    <TimelineCardsContext value={view.cards}>
      <Timeline
        {...props}
        footer={
          <>
            {props.footer}
            {view.footer}
          </>
        }
      />
    </TimelineCardsContext>,
  );
}
