import { askWaits, WAIT_TEXT } from "./autoBudgets";
import { answerModeSentence } from "./answerMode";
import { useRelayFeature } from "../featuresStore";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { Button } from "../../components/ui/button";
import { matchesReview, postsReview } from "./reviewPr";
import { askHome } from "./askHome";
import { askEnding, stateLabels } from "./askEnding";
import { MessageSquareIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { OrchestratorIcon } from "../orchestratorSurface/OrchestratorIcon";
import {
  allBoardCards,
  AskRouteView,
  askHandle,
  type BanneretBoardCard,
  ChatSettings,
  type ChatAsk,
  type ChannelAction,
  type BanneretFeedNeedsItem,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { RelayTarget } from "../enrolmentStore";
import { useEnvironmentFeed } from "../relayFeedStore";
import {
  chatErrorMessage,
  chatRpc,
  conversations,
  handles,
  members,
  pageItems,
  useChatRead,
} from "./client";
import { decodeAsksPage } from "./lenient";
import { recipes, recipesOffered } from "./recipes";

const settings = Schema.decodeUnknownSync(ChatSettings);
const decodeRoute = Schema.decodeUnknownSync(AskRouteView);

/** How the owner's Hub finds the agent, in the words the approver set. Nothing else describes it. */
export const ROUTE_RULE =
  "the agent that worked on the task or PR this ask names, if it still exists → its orchestrator → your main orchestrator";

/** The owner's side of a question that names them: who answers, and the owner's own agents to change to. */
export function AskRoute({
  route,
  onChoose,
  onAdd,
  busy,
}: {
  route: AskRouteView;
  onChoose: (handle: string) => void;
  /** Adds the agent to the ask's channel: a step of the owner's own, never part of approving. */
  onAdd: (handle: string) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { current, changeable, candidates } = route;
  const channelName = route.channel ? "#" + route.channel.name : "the channel";
  return (
    <div data-ask-route className="relative grid gap-1.5 text-sm">
      <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3">
        <span className="text-muted-foreground">Will be answered by</span>
        <span>
          {current ? (
            <strong>{current.label}</strong>
          ) : (
            <span className="text-warning-foreground">No agent found yet</span>
          )}
          {changeable && (
            <>
              {" · "}
              <button
                type="button"
                aria-expanded={open}
                disabled={busy}
                onClick={() => setOpen(!open)}
                className="font-medium text-primary hover:underline"
              >
                {current ? "Change" : "Choose an agent…"}
              </button>
            </>
          )}
        </span>
      </div>
      <small className="text-muted-foreground">
        {current
          ? current.why === "chosen"
            ? "You chose it."
            : "Chosen by: " + ROUTE_RULE
          : "No agent that worked on it exists, it has no orchestrator, and you have no main orchestrator here. Choose an agent before you approve."}
      </small>
      {current?.needsAdding && route.channel?.admitsAgents !== false && (
        <div className="flex items-start gap-2 rounded-md bg-muted/60 px-2.5 py-2 text-xs leading-4.5">
          <TriangleAlertIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          />
          <p className="flex-1">
            <span>
              It is not in {channelName}. Its answer is posted there for it, under its name.
            </span>{" "}
            Approving does not add it. Adding it to the channel is a separate step you choose.
          </p>
          <Button
            type="button"
            size="compact"
            variant="outline"
            disabled={busy}
            onClick={() => onAdd(current.handle)}
          >
            Add to {channelName}
          </Button>
        </div>
      )}
      {current?.needsAdding && route.channel?.admitsAgents === false && (
        <small>
          #{route.channel.name} does not admit agents. Its answer is still posted there for it.
        </small>
      )}
      {!changeable && current && (
        <small className="text-muted-foreground">
          Chosen by your rule when it opened this ask. It can't be changed now.
        </small>
      )}
      {open && changeable && (
        <div
          role="group"
          aria-label="Who answers this ask"
          className="absolute top-full right-0 z-20 mt-1 grid w-[min(22rem,100%)] gap-1 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          <p className="px-2 pt-1 font-medium text-muted-foreground text-xs">
            Who answers this ask · your agents only
          </p>
          <ul className="grid gap-0.5">
            {candidates.map((agent) => {
              const off = agent.unavailable !== undefined;
              return (
                <li key={agent.handle}>
                  <button
                    type="button"
                    disabled={busy || off}
                    aria-current={current?.handle === agent.handle ? "true" : undefined}
                    onClick={() => {
                      setOpen(false);
                      onChoose(agent.handle);
                    }}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/50 disabled:opacity-60",
                      current?.handle === agent.handle && "bg-accent",
                    )}
                  >
                    <span
                      aria-hidden
                      className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                    >
                      {agent.role === "chat" ? (
                        <MessageSquareIcon className="size-3.5" />
                      ) : (
                        <OrchestratorIcon
                          {...(agent.role === "project" ? { project: { id: agent.handle } } : {})}
                        />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-2 font-medium">
                        {agent.label}
                        {current?.handle === agent.handle && (
                          <span className="ml-auto font-normal text-muted-foreground text-xs">
                            Current
                          </span>
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs leading-4">
                        {off
                          ? agent.unavailable === "paused"
                            ? "Paused. A paused agent can't answer."
                            : "Not reachable right now."
                          : [
                              agent.role === "main"
                                ? "Your main orchestrator"
                                : agent.role === "project"
                                  ? "Its project orchestrator"
                                  : agent.title,
                              agent.needsAdding
                                ? `not in ${channelName}. Picking it does not add it`
                                : `in ${channelName}`,
                            ].join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
            {candidates.length === 0 && (
              <li className="px-2 py-1">None of your agents is available.</li>
            )}
          </ul>
          <p className="border-t px-2 pt-1.5 pb-1 text-muted-foreground text-xs leading-4">
            Default route: {ROUTE_RULE}. Looked up from records, never matched on content. Picking
            an agent never adds it to the channel; that is the separate Add to {channelName} button
            on the card. Only you see this list; the asker sees only the name of the agent that
            answers.
          </p>
        </div>
      )}
    </div>
  );
}
function CommitSha({ sha }: { sha: string }) {
  return (
    <Tooltip>
      <TooltipTrigger>
        <code>{sha.slice(0, 7)}</code>
      </TooltipTrigger>
      <TooltipPopup>{sha}</TooltipPopup>
    </Tooltip>
  );
}
/** A plain sentence. The relay's code for it stays in the tooltip and the accessible description. */
export function Ending({ text, code }: { text: string; code?: string }) {
  if (!code) return <p>{text}</p>;
  return (
    <Tooltip>
      <TooltipTrigger type="button" className="text-left" aria-description={code}>
        {text}
      </TooltipTrigger>
      <TooltipPopup>{code}</TooltipPopup>
    </Tooltip>
  );
}
export function AskCard({
  ask,
  names = new Map(),
  children,
  currentHead,
  viewer,
  postReview,
  startReview,
  taskTitle,
  route,
  owner: ownerCard = false,
  waitsFor,
}: {
  ask: ChatAsk;
  /** Why a rule's question still waits for the owner's click, from this machine's budgets. */
  waitsFor?: string | undefined;
  /** The answering owner's own card: it alone shows the owner's route and the rule that let the ask in. */
  owner?: boolean;
  /** For a question that names the owner: who answers, and the owner's agents to change to. */
  route?: ReactNode;
  /** The ask's task as this person's boards name it, when they show it. */
  taskTitle?: string | undefined;
  names?: ReadonlyMap<string, string>;
  children?: ReactNode;
  currentHead?: string | undefined;
  viewer?: string | undefined;
  postReview?: (() => Promise<unknown>) | undefined;
  startReview?: (() => Promise<unknown>) | undefined;
}) {
  const [post, setPost] = useState("");
  const [start, setStart] = useState<"idle" | "running" | "started">("idle");
  const [startError, setStartError] = useState("");
  const reviewed = ask.answer?.headSha;
  const stale = reviewed && currentHead && currentHead !== reviewed;
  if (ask.to.kind === "person") return null;
  const owner = ownerCard || viewer === ask.to.owner.login;
  const label = (id: string) => names.get(id) ?? id;
  const answer = ask.answer;
  // The relay names the agent to the asker only once it has answered, as the answer's `by`.
  const answeredBy = typeof answer?.by === "string" ? answer.by : undefined;
  const answering = askHandle(ask) ?? answeredBy;
  const findings = new Map(
    answer?.findings?.map((finding) => [JSON.stringify([finding.severity, finding.text]), finding]),
  );
  const ending = askEnding(ask);
  return (
    <section className="my-2 grid gap-2 rounded-md border bg-card p-3">
      <header className="flex flex-wrap items-center gap-2">
        <strong>
          {label(ask.from.handle)} {ask.kind === "review" ? "requests a review from" : "asks"}{" "}
          {answering !== undefined ? label(answering) : ask.to.owner.login + "’s agent"}
        </strong>
        <span className="ml-auto text-xs">{stateLabels[ask.state]}</span>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {ask.pr && (
          <>
            <dt>Pull request</dt>
            <dd>
              {ask.pr.host}/{ask.pr.repo}#{ask.pr.number} at <CommitSha sha={ask.pr.headSha} />
            </dd>
          </>
        )}
        {ask.to.kind === "routed" && (
          <>
            <dt>To</dt>
            <dd>{ask.to.owner.login}</dd>
          </>
        )}
        <dt>{ask.kind === "review" ? "Review request" : "Question"}</dt>
        <dd>{ask.question}</dd>
        {ask.context && (
          <>
            <dt>Context</dt>
            <dd>{ask.context}</dd>
          </>
        )}
        {ask.doneWhen && (
          <>
            <dt>Answered when</dt>
            <dd>{ask.doneWhen}</dd>
          </>
        )}
        <dt>Asked for</dt>
        <dd>{ask.onBehalfOf.login}</dd>
        {ask.taskRef && (
          <>
            <dt>Task</dt>
            {/* Never the bare id, and no claim about rights: the relay sends an ask only to who may see it. */}
            <dd>{taskTitle ?? "Not on your boards"}</dd>
          </>
        )}
      </dl>
      <small>
        Expires <time dateTime={ask.expiresAt}>{new Date(ask.expiresAt).toLocaleString()}</time>
      </small>
      {route}
      {/* The asking side: the person, never an agent, until one answers. */}
      {ask.to.kind === "routed" && answeredBy !== undefined && (
        <p className="text-sm">
          Answered by <code>{label(answeredBy)}</code>
        </p>
      )}
      {ask.to.kind === "routed" && !owner && ask.state === "waiting_owner" && (
        <small className="text-muted-foreground">
          {ask.to.owner.login} decides whether to answer and which of their agents does. Nothing
          else is shown while you wait.
        </small>
      )}
      {/* On a question that names a person, only that person sees that a rule of theirs let it in. */}
      {ask.byRule && (ask.to.kind !== "routed" || owner) && (
        <small>Auto-accepted by {ask.to.owner.login}’s rule</small>
      )}
      {waitsFor && ownerCard && ask.state === "waiting_owner" && (
        <small data-ask-budget-wait>Your rule matched, but {waitsFor}</small>
      )}
      {ask.sameOwnerWarning && (
        <p>The reviewer’s owner wrote this pull request or holds its task.</p>
      )}
      {ask.reviewRound !== undefined && ask.reviewRound > 0 && (
        <small>Review round {ask.reviewRound}</small>
      )}
      {ending && <Ending {...ending} />}
      {ask.kind === "review" &&
        ask.state === "open" &&
        ask.pr &&
        viewer === ask.to.owner.login &&
        startReview && (
          <div className="grid justify-items-start gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={start !== "idle"}
              onClick={async () => {
                setStart("running");
                setStartError("");
                try {
                  await startReview();
                  setStart("started");
                } catch (e) {
                  setStartError(String(e));
                  setStart("idle");
                }
              }}
            >
              {start === "started" ? "Review started" : "Review in a new thread"}
            </Button>
            {startError && <p role="alert">{startError}</p>}
          </div>
        )}
      {ask.state === "answered" && answer && (
        <section className="grid justify-items-start gap-1.5 border-t pt-2 text-sm">
          <strong>
            {ask.kind === "review"
              ? "Review result: " + answer.verdict?.replaceAll("_", " ")
              : "Answer"}
          </strong>
          {reviewed && (
            <p>
              {stale ? "Stale: reviewed at " : "Reviewed at "}
              <CommitSha sha={reviewed} />
            </p>
          )}
          <p className="whitespace-pre-wrap">{answer.text}</p>
          {findings.size > 0 && (
            <ul className="grid gap-1">
              {[...findings].map(([key, { text, severity }]) => (
                <li key={key}>
                  {severity && <strong>{severity} · </strong>}
                  {text}
                </li>
              ))}
            </ul>
          )}
          {ask.receipts.map((r) => (
            <small key={r.handle} className="block">
              {label(r.handle)} ·{" "}
              {r.tokens ? r.tokens.toLocaleString() + " tokens" : "No tokens reported"} ·{" "}
              {r.seconds} s{r.tools.length ? " · " + r.tools.join(", ") : ""}
            </small>
          ))}
          {ask.kind === "review" &&
            postsReview(ask.pr) &&
            viewer === ask.to.owner.login &&
            postReview &&
            !stale && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={post === "Posting..." || post?.startsWith("Posted to") === true}
                onClick={async () => {
                  setPost("Posting...");
                  try {
                    const posted = await postReview();
                    setPost(typeof posted === "string" ? posted : "Posted to the tracker");
                  } catch (e) {
                    setPost(String(e));
                  }
                }}
              >
                Post as review
              </Button>
            )}
          {post && <p role="status">{post}</p>}
        </section>
      )}
      {children}
    </section>
  );
}

export function TaskReviews(props: Parameters<typeof TaskReviewsContent>[0]) {
  const { environmentId, relayOrigin } = props.target;
  return useRelayFeature(environmentId, relayOrigin, "reviewRequests") ? (
    <TaskReviewsContent {...props} />
  ) : null;
}

function TaskReviewsContent({
  target,
  card,
  revision,
  owner,
}: {
  target: RelayTarget;
  card: BanneretBoardCard;
  revision: number;
  owner: string | undefined;
}) {
  const reviews = useChatRead(
    async () =>
      (
        await pageItems(async (cursor) =>
          decodeAsksPage(
            await chatRpc.run(target, { kind: "reviewAsks", ...(cursor && { cursor }) }),
          ),
        )
      ).filter((a) => a.kind === "review" && card.prs.some((p) => matchesReview(p, a.pr))),
    [card.task.id, JSON.stringify(card.prs.map((p) => [p.url, p.number])), revision].join(":"),
  );
  const feed = useEnvironmentFeed(target);
  const trackerActions =
    useRelayFeature(target.environmentId, target.relayOrigin, "providerIntegrations") &&
    feed.chatFlags?.includes("promote") === true;
  const cards = [card, ...allBoardCards(feed.board?.value)];
  if (reviews.error) return <small role="alert">{reviews.error}</small>;
  return reviews.value?.map((ask) => (
    <AskCard
      key={ask.id}
      ask={ask}
      currentHead={card.prs.find((p) => matchesReview(p, ask.pr))?.headSha}
      taskTitle={cards.find((c) => c.task.id === ask.taskRef)?.task.title}
      viewer={owner}
      startReview={() => chatRpc.run(target, { kind: "startReview", id: ask.id })}
      postReview={
        trackerActions ? () => chatRpc.run(target, { kind: "postReview", id: ask.id }) : undefined
      }
    />
  ));
}

function AskDecision({
  ask,
  change,
  busy,
  canAlways,
}: {
  ask: ChatAsk;
  change: (action: ChannelAction) => void;
  busy: boolean;
  canAlways: boolean;
}) {
  const [always, setAlways] = useState(false);
  const [mode, setMode] = useState<"answer" | "decline" | null>(null);
  const [text, setText] = useState(ask.answer?.text ?? "");
  const id = ask.id;
  if (ask.state === "draft")
    return (
      <fieldset disabled={busy}>
        <label>
          Draft answer
          <textarea value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button
          disabled={!text.trim()}
          onClick={() => change({ kind: "askConfirm", id, confirm: { post: true, text } })}
        >
          Post answer
        </button>
        <button onClick={() => change({ kind: "askConfirm", id, confirm: { post: false } })}>
          Discard draft
        </button>
      </fieldset>
    );
  return (
    <fieldset disabled={busy} className="grid gap-2">
      <div className="flex flex-wrap gap-3">
        <button
          onClick={() =>
            change({
              kind: "askDecision",
              id,
              decision: always ? { allow: "always", kinds: [ask.kind] } : { allow: "once" },
            })
          }
        >
          {ask.kind === "review" ? "Review in a new thread" : "Let it answer"}
        </button>
        {ask.kind === "question" && (
          <>
            <button
              disabled={always}
              onClick={() => change({ kind: "askDecision", id, decision: { allow: "draft" } })}
            >
              Draft first
            </button>
            <button disabled={always} onClick={() => setMode("answer")}>
              Answer myself
            </button>
          </>
        )}
        <button disabled={always} onClick={() => setMode("decline")}>
          Decline
        </button>
      </div>
      {canAlways && (
        <label>
          <input
            type="checkbox"
            checked={always}
            onChange={(e) => {
              setAlways(e.target.checked);
              setMode(null);
            }}
          />{" "}
          Always allow {ask.from.owner.login}'s agents (
          {ask.kind === "review" ? "reviews" : "questions"})
        </label>
      )}
      {mode && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim())
              change(
                mode === "answer"
                  ? { kind: "answer", id, answer: { text } }
                  : { kind: "askDecision", id, decision: { decline: true, reason: text } },
              );
          }}
        >
          <label>
            {mode === "answer" ? "Your answer" : "Reason"}
            <textarea required value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button disabled={!text.trim()}>
            {mode === "answer" ? "Send answer" : "Decline with reason"}
          </button>
        </form>
      )}
    </fieldset>
  );
}

export function WaitingAsks(props: Parameters<typeof WaitingAsksContent>[0]) {
  const { environmentId, relayOrigin } = props.target;
  return useRelayFeature(environmentId, relayOrigin, "asks") ? (
    <WaitingAsksContent {...props} />
  ) : null;
}

function WaitingAsksContent({
  item,
  target,
  chatRevision,
}: {
  item: BanneretFeedNeedsItem;
  target: RelayTarget;
  chatRevision?: number | undefined;
}) {
  const [revision, refresh] = useState(0);
  /** The agent the owner picked for a question, kept here until they approve it. */
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const feed = useEnvironmentFeed(target);
  const cards = allBoardCards(feed.board?.value);

  const data = useChatRead(
    async () => {
      const load = (state: "waiting_owner" | "draft") =>
        pageItems(async (cursor) =>
          decodeAsksPage(
            await chatRpc.run(target, { kind: "ownerAsks", state, ...(cursor ? { cursor } : {}) }),
          ),
        );
      const [waiting, drafts, agents, current, localRecipes] = await Promise.all([
        load("waiting_owner"),
        load("draft"),
        handles(target),
        chatRpc.run(target, { kind: "dmSettings" }),
        recipesOffered(feed.chatFlags ?? []) ? recipes(target).catch(() => []) : [],
      ]);
      const policy = settings(current).agentAsks;
      const recipeHandles = new Set(localRecipes.map((recipe) => recipe.handleId));
      const otherDrafts = drafts.filter((ask) => !recipeHandles.has(askHandle(ask) ?? ""));
      const asks = [...waiting, ...otherDrafts].filter((a) =>
        item.kind === "review_request"
          ? a.kind === "review" && a.id === item.id
          : a.kind === "question" && a.from.owner.login === item.owner?.login,
      );
      // A question that names the owner shows which of their agents will answer, and the others to change to.
      const routes = new Map(
        await Promise.all(
          asks
            .filter((ask) => ask.to.kind === "routed")
            .map(
              async (ask) =>
                [
                  ask.id,
                  await chatRpc
                    .run(target, {
                      kind: "askRoute",
                      id: ask.id,
                      ...(picks[ask.id] && { pick: picks[ask.id] }),
                    })
                    .then(decodeRoute)
                    .catch(() => undefined),
                ] as const,
            ),
        ),
      );
      const channels = await conversations(target);
      const homes = new Map(
        await Promise.all(
          asks.map(
            async (ask) =>
              [ask.id, await askHome(target, ask, channels).catch(() => undefined)] as const,
          ),
        ),
      );

      // "Always allow" needs a member list that shows the asker as a member, not an outsider.
      const unseen = new Set(asks.map((ask) => ask.from.owner.id));
      const insiders = new Set<string>();
      for (const channel of channels) {
        if (!unseen.size) break;
        if (channel.kind !== "channel" || !channel.me.member) continue;
        for (const person of await members(target, channel.id).catch(() => []))
          if (unseen.delete(person.id) && person.admission === "member") insiders.add(person.id);
      }

      const waits = new Map(
        (await askWaits(target).catch(() => [])).map(
          (w) => [w.askId, WAIT_TEXT[w.reason]] as const,
        ),
      );
      return {
        asks,
        waits,
        routes,
        insiders,
        homes,
        names: new Map(agents.map((h) => [h.id, h.login])),
        policy,
      };
    },
    [revision, chatRevision, item.count, item.id, JSON.stringify(picks)].join(":"),
  );
  async function choose(ask: ChatAsk, handle: string) {
    const result = await chatRpc.run(target, { kind: "askChoose", id: ask.id, handle });
    return (result as { set?: boolean } | null)?.set === true;
  }
  async function applyChange(action: ChannelAction) {
    const ask =
      action.kind === "askDecision" && "allow" in action.decision
        ? data.value?.asks.find((row) => row.id === action.id)
        : undefined;
    if (ask?.to.kind === "routed") {
      const route = data.value?.routes.get(ask.id);
      const handle = picks[ask.id] ?? route?.current?.handle;
      if (!handle) throw new Error("Choose one of your agents to answer first.");
      // Approving never adds the agent to the channel: that is its own step on the card.
      if (!(await choose(ask, handle)))
        throw new Error(
          "That agent could not be set for this question. Choose another, or decline.",
        );
    }
    await chatRpc.run(target, action);
  }
  async function change(action: ChannelAction) {
    setBusy(true);
    try {
      await applyChange(action);
      setError("");
    } catch (e) {
      setError(chatErrorMessage(e));
    }
    setBusy(false);
    refresh((n) => n + 1);
  }
  const homes = data.value?.homes;
  return (
    <li className="p-3">
      <strong>
        {item.kind === "review_request"
          ? "Review request"
          : item.owner?.login + "'s agents: " + item.count + " waiting"}
      </strong>
      {data.value?.asks.map((ask) => (
        <AskCard
          key={ask.id}
          ask={ask}
          owner
          waitsFor={data.value!.waits.get(ask.id)}
          names={data.value!.names}
          taskTitle={cards.find((c) => c.task.id === ask.taskRef)?.task.title}
          route={
            data.value!.routes.get(ask.id) && (
              <AskRoute
                route={data.value!.routes.get(ask.id)!}
                busy={busy}
                onAdd={async (handle) => {
                  setBusy(true);
                  try {
                    await chatRpc.run(target, { kind: "askAddAgent", id: ask.id, handle });
                    setError("");
                  } catch (e) {
                    setError(chatErrorMessage(e));
                  }
                  setBusy(false);
                  refresh((n) => n + 1);
                }}
                onChoose={async (handle) => {
                  setBusy(true);
                  try {
                    // A pick changes nothing the channel shows: it is kept here, and held by the relay when it can.
                    setPicks((all) => ({ ...all, [ask.id]: handle }));
                    await choose(ask, handle);
                    setError("");
                  } catch (e) {
                    setError(chatErrorMessage(e));
                  }
                  setBusy(false);
                  refresh((n) => n + 1);
                }}
              />
            )
          }
        >
          <p>
            Answer shows in{" "}
            {homes?.get(ask.id) ? (
              <a href={homes.get(ask.id)?.href}>
                {homes.get(ask.id)?.label}
                {homes.get(ask.id)?.people !== undefined &&
                  " · " + homes.get(ask.id)?.people + " people in this conversation"}
              </a>
            ) : (
              "the shared thread (audience unavailable)"
            )}
          </p>
          <small>
            {answerModeSentence(data.value!.policy.answerMode)} Stops at{" "}
            {data.value!.policy.maxTokens.toLocaleString()} tokens or{" "}
            {data.value!.policy.maxSeconds} seconds.
          </small>
          <AskDecision
            key={ask.state}
            ask={ask}
            change={change}
            busy={busy}
            // An ask between your own agents waits only because of its chain, so no rule applies.
            canAlways={
              (feed.chatFlags?.includes("chat_policy") ||
                data.value!.insiders.has(ask.from.owner.id)) &&
              !(ask.to.kind !== "person" && ask.to.owner.id === ask.from.owner.id)
            }
          />
        </AskCard>
      ))}
      {(error || data.error) && <p role="alert">{error || data.error}</p>}
    </li>
  );
}
