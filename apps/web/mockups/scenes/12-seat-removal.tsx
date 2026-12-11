import { enrolmentRpc } from "~/banneret/enrolmentStore";
import {
  RemoveSeatCommandDialog,
  RemoveSeatPreviewDialog,
  type Seat,
  SeatList,
  SeatRemovalProblemDialog,
  SeatRemovedAlert,
} from "~/banneret/SeatRemoval";
import { PageHeader } from "~/banneret/ui/PageHeader";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Route as OfferRoute } from "~/routes/_chat.offer-machine";
import { joinCompany } from "../company";
import { noop } from "../noop";
import type { Scene } from "../scene";

const PERSON = "p_example";

function seats(state: string): ReadonlyArray<Seat> {
  if (state === "empty") return [];
  const four: Seat =
    state === "waiting"
      ? { number: 4, detail: "Waiting for the machine's next report.", removing: true }
      : { number: 4, detail: "1 sandbox running" };
  return [
    { number: 2, detail: "2 sandboxes running" },
    { number: 3, detail: "No sandboxes" },
    ...(state === "done" ? [] : [four]),
  ];
}

/** Offer a machine's own frame, with the seat list the page will gain. */
function Page({ state }: { readonly state: string }) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={false}>Northstar / Offer a machine</WorkspacePageHeader>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full min-w-0 max-w-4xl space-y-4 p-4">
          <PageHeader title="Offer a machine" />
          {state === "done" ? <SeatRemovedAlert seat={4} /> : null}
          <SeatList host="Build server" seats={seats(state)} onRemove={noop} onShowCommand={noop} />
        </div>
      </div>
    </SidebarInset>
  );
}

function Layer({ state }: { readonly state: string }) {
  return (
    <>
      <RemoveSeatPreviewDialog
        open={state === "preview" || state === "previewDelete"}
        seat={4}
        host="Build server"
        company="Northstar"
        sandboxes={1}
        deleteFiles={state === "previewDelete"}
        onDeleteFilesChange={noop}
        onCancel={noop}
        onContinue={noop}
      />
      <RemoveSeatCommandDialog
        open={state === "command" || state === "commandDelete"}
        host="Build server"
        personId={PERSON}
        deleteFiles={state === "commandDelete"}
        onCopy={noop}
        onClose={noop}
        onRan={noop}
      />
      <SeatRemovalProblemDialog
        open={state === "stopped" || state === "revoke"}
        seat={4}
        problem={state === "revoke" ? "stillInCompany" : "stopped"}
        company="Northstar"
        personId={PERSON}
        onCopy={noop}
        onOpenMachines={noop}
        onClose={noop}
      />
    </>
  );
}

const scene: Scene = {
  path: () => "/offer-machine",
  setup: (state) => {
    joinCompany({ admin: true });
    enrolmentRpc.poolFounder = async () => ({
      ok: true,
      value: { enrolments: [], hosts: [], requests: [] },
    });
    OfferRoute.update({ component: () => <Page state={state} /> });
  },
  Layer,
};
export default scene;
