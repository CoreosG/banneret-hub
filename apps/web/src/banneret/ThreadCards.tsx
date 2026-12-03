import { createContext, useContext, useRef, type ComponentProps, type ReactNode } from "react";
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
import { useCallApprovalCards } from "./CallApprovals";
import { useMemoryStrip } from "./MemoryStrip";
import { ThreadSignIns } from "./SourceSignIns";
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
): ComposerBannerStackItem | null {
  const count = approvals.length + memory.count;
  if (count === 0 && !memory.canUndo) return null;
  return {
    id: "thread-decisions",
    variant: "warning",
    icon: <KeyRoundIcon />,
    title: count > 0 ? `${count} waiting for your decision` : "Memory proposals confirmed",
    actions: (
      <DecisionReview>
        <div className="max-h-[50dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
          {approvals}
          {(memory.count > 0 || memory.canUndo) && memory.content}
        </div>
      </DecisionReview>
    ),
  };
}

function DecisionReview({ children }: { children: ReactNode }) {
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
  const local = useCallApprovalCards(thread.environmentId, thread.threadId, isServerThread).filter(
    ({ call }) => call.threadId === thread.threadId,
  );
  const waiting = local.filter(({ call }) => call.state === "pending");
  return (
    <ThreadCardsContext
      value={
        isServerThread
          ? {
              banner: decisionBanner(
                waiting.map(({ content }) => content),
                pending,
              ),
              cards: [
                ...cards,
                ...local.flatMap(({ call, content }) =>
                  call.state !== "pending" && call.turn ? [{ turn: call.turn, content }] : [],
                ),
              ],
              footer: (
                <>
                  {footer}
                  <ThreadSignIns {...thread} />
                </>
              ),
              wrapTimeline,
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
