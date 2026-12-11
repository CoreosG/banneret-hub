// Banneret Hub: the offers a main orchestrator raised, as cards at the end of its own chat. Only a
// click here answers one. The lists are also kept read for the menus that undo "Never".
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import type {
  EnvironmentId,
  ProjectOrchestratorActInput,
  ProjectOrchestratorOffer,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useRef, useState } from "react";

import { formatRelativeTimeLabel } from "../timestampFormat";
import { readFeature } from "./featuresStore";
import { useOrchestrators } from "./orchestratorStore";
import { useOrchestratorRole } from "./orchestratorSurface/role";
import {
  ProjectOfferAnswer,
  ProjectOfferCard,
  ProjectOfferChatPicker,
} from "./ProjectOrchestratorOffer";
import { offerAnswer, relaysWithMain } from "./projectOffers.logic";
import {
  answerProjectOffer,
  projectOffersAtom,
  projectOffersKey,
  shownProjectOffers,
} from "./projectOffers";
import { scopeOf } from "./threadMenu";

/** Reads each offer list from start-up, so a menu knows on its first click whether offers are off. */
export function KeepProjectOffersRead({
  environmentIds,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const byRelay = useOrchestrators((state) => state.byRelay);
  return environmentIds.flatMap((environmentId) =>
    relaysWithMain(byRelay, environmentId).flatMap((relayOrigin) => {
      const scope = scopeOf(environmentId, relayOrigin);
      if (!scope || !readFeature(environmentId, scope.workspaceId, "orchestrators")) return [];
      const key = projectOffersKey(environmentId, scope.workspaceId ?? "personal");
      return [<ReadOffers key={key} offersKey={key} />];
    }),
  );
}

function ReadOffers({ offersKey }: { readonly offersKey: string }) {
  useAtomValue(projectOffersAtom(offersKey));
  return null;
}

export function ThreadProjectOffers(thread: ScopedThreadRef) {
  const role = useOrchestratorRole(thread);
  if (role?.role !== "main") return null;
  const workspaceId = scopeOf(role.environmentId, role.relayOrigin)?.workspaceId ?? "personal";
  return <Offers thread={thread} workspaceId={workspaceId} />;
}

function Offers({
  thread,
  workspaceId,
}: {
  readonly thread: ScopedThreadRef;
  readonly workspaceId: string;
}) {
  const list = shownProjectOffers(
    useAtomValue(projectOffersAtom(projectOffersKey(thread.environmentId, workspaceId))),
  );
  const mine = list?.offers.filter((offer) => offer.thread === thread.threadId) ?? [];
  if (mine.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-208 flex-col gap-2 px-3 py-2 sm:px-5">
      {mine.map((offer) => (
        <Offer key={offer.id} thread={thread} workspaceId={workspaceId} offer={offer} />
      ))}
    </div>
  );
}

function Offer({
  thread,
  workspaceId,
  offer,
}: {
  readonly thread: ScopedThreadRef;
  readonly workspaceId: string;
  readonly offer: ProjectOrchestratorOffer;
}) {
  const navigate = useNavigate();
  /** The chat marked in the picker; null while the card shows. */
  const [picked, setPicked] = useState<ThreadId | null>(null);
  const [failed, setFailed] = useState(false);
  const sending = useRef(false);

  const send = async (input: ProjectOrchestratorActInput) => {
    if (sending.current) return;
    sending.current = true;
    setFailed(false);
    const done = await answerProjectOffer(thread.environmentId, input);
    sending.current = false;
    setPicked(null);
    setFailed(!done);
  };
  const answer = (choice: Extract<ProjectOrchestratorActInput, { kind: "offer" }>["answer"]) =>
    void send({ kind: "offer", workspaceId, offerId: offer.id, answer: choice });

  if (offer.status !== "open")
    return (
      <ProjectOfferAnswer
        project={offer.projectName}
        answer={offerAnswer(offer.status)}
        onOpen={() => {
          if (offer.chosenThread)
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: thread.environmentId, threadId: offer.chosenThread },
            });
        }}
        onUndo={() => void send({ kind: "offersOn", workspaceId, projectId: offer.project })}
      />
    );
  if (picked !== null)
    return (
      <ProjectOfferChatPicker
        project={offer.projectName}
        chats={offer.chats.map((chat) => ({
          id: chat.id,
          title: chat.title,
          activity: `Active ${formatRelativeTimeLabel(chat.updatedAt)}`,
        }))}
        selected={picked}
        onSelect={(id) => setPicked(id as ThreadId)}
        onUse={() => answer({ choice: "use_existing", threadId: picked })}
        onBack={() => setPicked(null)}
      />
    );
  return (
    <ProjectOfferCard
      project={offer.projectName}
      reasons={offer.reasons}
      hasChats={offer.chats.length > 0}
      failed={failed}
      onCreate={() => answer({ choice: "create" })}
      onUseExisting={() => setPicked(offer.chats[0]?.id ?? null)}
      onNotNow={() => answer({ choice: "not_now" })}
      onNever={() => answer({ choice: "never" })}
    />
  );
}
