import {
  PromoteNotesAnswer,
  PromoteNotesCard,
  PromoteNotesFailed,
} from "~/banneret/PromoteNotesCard";
import { joinCompany } from "../company";
import { Inject } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { THREADS, threadPath } from "../world";

const TESTS = "Run tests before telling me something is done.";
const NOTES = [
  {
    id: "short",
    text: "I prefer short answers with the result first.",
    about: "How you like to work",
  },
  { id: "tests", text: TESTS, about: "How you like to work" },
  {
    id: "mornings",
    text: "I work mornings; keep long jobs for the afternoon.",
    about: "About you",
  },
  {
    id: "approvals",
    text: "Reviews for this team need two approvals.",
    about: "How you like to work",
  },
];

function Item({ state }: { readonly state: string }) {
  if (state === "card" || state === "picked")
    return (
      <PromoteNotesCard
        notes={NOTES}
        picked={new Set(state === "picked" ? ["short", "tests"] : [])}
        onToggle={noop}
        onMove={noop}
        onKeep={noop}
      />
    );
  if (state === "partial")
    return (
      <PromoteNotesFailed note={TESTS} failed={1} tried={2} company="Northstar" onRetry={noop} />
    );
  return (
    <PromoteNotesAnswer
      answer={state === "moved" ? "moved" : state === "kept" ? "kept" : "nothing"}
      moved={2}
      company="Northstar"
      onUndo={noop}
    />
  );
}

const scene: Scene = {
  path: () => threadPath(THREADS.orchestrator),
  setup: () => joinCompany({ admin: true }),
  Layer: ({ state }) => (
    <Inject anchor={() => document.querySelector('[data-message-role="assistant"]')} place="last">
      <div className="py-3">
        <Item state={state} />
      </div>
    </Inject>
  ),
};
export default scene;
