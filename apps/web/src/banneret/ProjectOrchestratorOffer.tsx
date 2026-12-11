// Banneret Hub: the main orchestrator's offer to give a busy project an orchestrator of its own. The
// card sits in that chat and only a click sets one up; once answered it shrinks to one line.
import { CircleCheckIcon, ClockIcon, CrownIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { MenuItem } from "../components/ui/menu";
import { Radio, RadioGroup } from "../components/ui/radio-group";

function OfferFrame({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <CrownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {title}
      </h3>
      {children}
    </section>
  );
}

export function ProjectOfferCard({
  project,
  reasons,
  hasChats,
  failed = false,
  onCreate,
  onUseExisting,
  onNotNow,
  onNever,
}: {
  readonly project: string;
  /** Why now, each a few words. */
  readonly reasons: ReadonlyArray<string>;
  /** "Use an existing chat" is offered only when the project has one. */
  readonly hasChats: boolean;
  readonly failed?: boolean;
  readonly onCreate: () => void;
  readonly onUseExisting: () => void;
  readonly onNotNow: () => void;
  readonly onNever: () => void;
}) {
  return (
    <OfferFrame title={`Give ${project} its own orchestrator?`}>
      <p className="text-muted-foreground text-sm">
        It would run this project's agents and report back here with results, blockers and
        decisions.
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {reasons.map((reason) => (
          <li key={reason}>
            <Badge variant="secondary">{reason}</Badge>
          </li>
        ))}
      </ul>
      {failed ? (
        <p role="alert" className="text-destructive text-xs">
          Couldn't set it up. Nothing changed. Try again.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onCreate}>
          Create one
        </Button>
        {hasChats ? (
          <Button size="sm" variant="outline" onClick={onUseExisting}>
            Use an existing chat
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onNotNow}>
          Not now
        </Button>
        <Button size="sm" variant="ghost-muted" onClick={onNever}>
          Never for this project
        </Button>
      </div>
    </OfferFrame>
  );
}

export function ProjectOfferChatPicker({
  project,
  chats,
  selected,
  onSelect,
  onUse,
  onBack,
}: {
  readonly project: string;
  readonly chats: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly activity: string;
  }>;
  readonly selected: string;
  readonly onSelect: (id: string) => void;
  readonly onUse: () => void;
  readonly onBack: () => void;
}) {
  return (
    <OfferFrame title={`Which chat should run ${project}?`}>
      <RadioGroup
        aria-label="Chat to use"
        value={selected}
        onValueChange={(value) => onSelect(value as string)}
      >
        {chats.map((chat) => (
          <label
            key={chat.id}
            className="flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm"
          >
            <Radio className="mt-0.5" value={chat.id} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{chat.title}</span>
              <span className="text-muted-foreground text-xs">{chat.activity}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      <div className="flex gap-2">
        <Button size="sm" onClick={onUse}>
          Use this chat
        </Button>
        <Button size="sm" variant="ghost" onClick={onBack}>
          Back
        </Button>
      </div>
    </OfferFrame>
  );
}

/** What is left of the card once it is answered. */
export function ProjectOfferAnswer({
  project,
  answer,
  onOpen,
  onUndo,
}: {
  readonly project: string;
  readonly answer: "created" | "notNow" | "never";
  readonly onOpen: () => void;
  readonly onUndo: () => void;
}) {
  const Icon = answer === "created" ? CircleCheckIcon : answer === "notNow" ? ClockIcon : XIcon;
  return (
    <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
      <Icon className="size-4 shrink-0" aria-hidden />
      {answer === "created"
        ? `${project} now has its own orchestrator.`
        : answer === "notNow"
          ? "Not now. You'll be asked again if the project gets busier."
          : `No more offers for ${project}.`}
      {answer === "notNow" ? null : (
        <Button size="xs" variant="link" onClick={answer === "created" ? onOpen : onUndo}>
          {answer === "created" ? "Open it" : "Undo"}
        </Button>
      )}
    </p>
  );
}

/** The main orchestrator's suggestion to demote a project orchestrator that has gone quiet. */
export function ProjectDemoteCard({
  project,
  reasons,
  failed = false,
  onDemote,
  onKeep,
}: {
  readonly project: string;
  readonly reasons: ReadonlyArray<string>;
  readonly failed?: boolean;
  readonly onDemote: () => void;
  readonly onKeep: () => void;
}) {
  return (
    <OfferFrame title={`Demote the orchestrator of ${project}?`}>
      <p className="text-muted-foreground text-sm">
        The project has been quiet. Demoting leaves its chat as an ordinary chat.
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {reasons.map((reason) => (
          <li key={reason}>
            <Badge variant="secondary">{reason}</Badge>
          </li>
        ))}
      </ul>
      {failed ? (
        <p role="alert" className="text-destructive text-xs">
          Couldn't save that. Nothing changed. Try again.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onDemote}>
          Demote
        </Button>
        <Button size="sm" variant="ghost" onClick={onKeep}>
          Keep
        </Button>
      </div>
    </OfferFrame>
  );
}

/** In the project's menu after "Never for this project". */
export function OfferAgainMenuItem({ onClick }: { readonly onClick: () => void }) {
  return (
    <MenuItem onClick={onClick}>
      <CrownIcon />
      Offer a project orchestrator again
    </MenuItem>
  );
}
