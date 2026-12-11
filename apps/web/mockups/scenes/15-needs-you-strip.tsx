import { TASK_LEASE_WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";

import { relayKey } from "~/banneret/enrolmentStore";
import { useOrchestrators } from "~/banneret/orchestratorStore";
import { OpenItemCard } from "~/banneret/orchestratorSurface/OpenItemCard";
import { CountButton, Strip } from "~/banneret/orchestratorSurface/NeedsYouStrip";
import type { OpenItem } from "~/banneret/orchestratorSurface/openItems";
import { answerRpc } from "../../test/fakeEnvironment";
import { Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { MACHINE, THREADS, threadPath } from "../world";

const DESIGNATIONS = { main: THREADS.orchestrator.id, projects: {} };

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function item(
  n: number,
  hours: number,
  fields: Pick<OpenItem, "title" | "kind"> & { readonly summary: string } & Partial<OpenItem>,
): OpenItem {
  return {
    id: `oi_${String(n).padStart(24, "0")}` as OpenItem["id"],
    workspace: "personal",
    thread: THREADS.orchestrator.id,
    role: "main",
    project: null,
    status: "open",
    createdAt: hoursAgo(hours),
    updatedAt: hoursAgo(hours),
    updated: false,
    revision: 1,
    entries: 1,
    resolution: null,
    options: [],
    briefing: [{ seq: 1, at: hoursAgo(hours), happened: fields.summary }],
    ...fields,
  };
}

const header = item(1, 3, {
  title: "Ship the new header now, or wait for the release notes?",
  kind: "decide",
  summary: "The header fix passed review. The release notes still miss two changes.",
  updated: true,
  options: [
    {
      id: "o1",
      label: "Ship the header today",
      detail: "Users get the fix now; the notes follow a day later.",
      recommended: true,
    },
    {
      id: "o2",
      label: "Wait and ship both",
      detail: "One announcement, but the spacing bug stays up until then.",
      recommended: false,
    },
    {
      id: "o3",
      label: "Ship it behind a flag",
      detail: "Safe to turn off, and one more thing to remove afterwards.",
      recommended: false,
    },
  ],
});
const preview = item(2, 26, {
  title: "Approve sending the preview link to the design review",
  kind: "approve",
  summary: "The preview build is ready and the link has not been shared yet.",
});
const report = item(3, 50, {
  title: "Weekly report: two pull requests merged, one waiting",
  kind: "report",
  summary: "The redesign is on schedule.",
});
const more = Array.from({ length: 6 }, (_, index) =>
  item(index + 4, index + 5, {
    title: `Which wording for empty state ${index + 1}?`,
    kind: "answer",
    summary: "Two drafts are ready and they differ in tone.",
  }),
);

function Layer({ state }: { readonly state: string }) {
  const [expanded, setExpanded] = useState(state !== "folded");
  // The page is the orchestrator's own chat, so its header has the orchestrator's controls.
  useEffect(() => {
    useOrchestrators.setState({
      byRelay: { [relayKey({ environmentId: MACHINE, relayOrigin: "" })]: DESIGNATIONS },
    });
  }, []);
  if (state === "empty") return null;
  const items = state === "many" ? [header, preview, report, ...more] : [header, preview, report];
  const initially = (entry: OpenItem) => {
    if (state === "card" && entry === header) return "open";
    if (state === "note" && entry === header) return "note";
    if (state === "approve" && entry === preview) return "open";
    return undefined;
  };
  const toggle = () => setExpanded((was) => !was);
  return (
    <>
      <Inject
        anchor={() => document.querySelector('[aria-label="Open Orchestrator surface"]')}
        place="before"
      >
        <CountButton count={items.length} expanded={expanded} onClick={toggle} />
      </Inject>
      <Inject
        anchor={() => document.querySelector('[data-workspace-area="conversation"]')}
        place="first"
      >
        <Strip count={items.length} expanded={expanded} onToggle={toggle}>
          {items.map((entry) => (
            <OpenItemCard
              key={`${state}-${entry.id}`}
              item={entry}
              detail={entry}
              source={THREADS.orchestrator.title}
              initially={initially(entry)}
              onOpen={async () => noop()}
              act={async () => noop()}
            />
          ))}
        </Strip>
      </Inject>
    </>
  );
}

const scene: Scene = {
  path: () => threadPath(THREADS.orchestrator),
  setup: () => {
    answerRpc(TASK_LEASE_WS_METHODS.orchestrator, () => Effect.succeed(DESIGNATIONS));
  },
  Layer,
};
export default scene;
