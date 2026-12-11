import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TASK_LEASE_WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { SettingsIcon, SquarePenIcon } from "lucide-react";
import { useEffect } from "react";

import { relayKey } from "~/banneret/enrolmentStore";
import { useOrchestrators } from "~/banneret/orchestratorStore";
import { openOrchestratorSurface } from "~/banneret/orchestratorSurface/surface";
import {
  OfferAgainMenuItem,
  ProjectOfferAnswer,
  ProjectOfferCard,
  ProjectOfferChatPicker,
} from "~/banneret/ProjectOrchestratorOffer";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { answerRpc } from "../../test/fakeEnvironment";
import { Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { MACHINE, THREADS, threadPath } from "../world";

const ref = scopeThreadRef(MACHINE, THREADS.orchestrator.id);
const designations = (state: string) => ({
  main: THREADS.orchestrator.id,
  projects: state === "done" ? { "project-render": THREADS.redesign.id } : {},
});
const CHATS = [
  { id: "redesign", title: "Plan the redesign", activity: "Active today" },
  { id: "header", title: "Fix header spacing", activity: "Active yesterday" },
  { id: "notes", title: "Draft release notes", activity: "Active 3 days ago" },
];

function OfferItem({ state }: { readonly state: string }) {
  if (state === "pick")
    return (
      <ProjectOfferChatPicker
        project="Website"
        chats={CHATS}
        selected="redesign"
        onSelect={noop}
        onUse={noop}
        onBack={noop}
      />
    );
  if (state === "done" || state === "notNow" || state === "never")
    return (
      <ProjectOfferAnswer
        project="Website"
        answer={state === "done" ? "created" : state}
        onOpen={noop}
        onUndo={noop}
      />
    );
  return (
    <ProjectOfferCard
      project="Website"
      reasons={["4 agents started here", "the work spans 3 days", "2 pull requests to watch"]}
      hasChats={state !== "noChats"}
      failed={state === "error"}
      onCreate={noop}
      onUseExisting={noop}
      onNotNow={noop}
      onNever={noop}
    />
  );
}

function Layer({ state }: { readonly state: string }) {
  useEffect(() => {
    useOrchestrators.setState({
      byRelay: { [relayKey({ environmentId: MACHINE, relayOrigin: "" })]: designations(state) },
    });
    openOrchestratorSurface(ref, { relayOrigin: "" });
  }, [state]);
  return (
    <>
      {state === "none" || state === "menu" ? null : (
        <Inject
          anchor={() => document.querySelector('[data-message-role="assistant"]')}
          place="last"
        >
          <div className="py-3">
            <OfferItem state={state} />
          </div>
        </Inject>
      )}
      {state === "menu" ? (
        <Menu open>
          <MenuTrigger
            render={<span aria-hidden className="fixed top-[13.5rem] left-[9rem] size-px" />}
            nativeButton={false}
          />
          <MenuPopup align="start" className="w-72">
            <MenuItem>
              <SquarePenIcon />
              New thread in Website
            </MenuItem>
            <MenuItem>
              <SettingsIcon />
              Project settings
            </MenuItem>
            <MenuSeparator />
            <OfferAgainMenuItem onClick={noop} />
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
}

const scene: Scene = {
  path: () => threadPath(THREADS.orchestrator),
  setup: (state) => {
    answerRpc(TASK_LEASE_WS_METHODS.orchestrator, () => Effect.succeed(designations(state)));
  },
  Layer,
};
export default scene;
