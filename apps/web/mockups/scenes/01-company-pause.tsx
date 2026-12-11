import {
  CompanyPauseDialog,
  CompanyPausedBanner,
  CompanyPauseSection,
} from "~/banneret/CompanyPause";
import { joinCompany } from "../company";
import { Inject, settingsSection } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";
import { threadPath, THREADS } from "../world";

const isMember = (state: string) => state.startsWith("member");

const scene: Scene = {
  path: (state) => (state === "memberPaused" ? threadPath(THREADS.header) : "/settings/banneret"),
  setup: (state) => joinCompany({ admin: !isMember(state), off: ["sharedMachines"] }),
  Layer: ({ state }) => {
    if (state === "member") return null;
    if (state === "memberPaused")
      return (
        <Inject anchor={() => document.querySelector("[data-chat-canvas]")} place="first">
          <div className="mx-auto w-full max-w-2xl px-4 pt-3">
            <CompanyPausedBanner company="Northstar" onDismiss={noop} />
          </div>
        </Inject>
      );
    return (
      <>
        <Inject anchor={() => settingsSection("Workspace features")} place="before">
          <CompanyPauseSection
            company="Northstar"
            state={
              state === "paused" ? "paused" : state === "unsupported" ? "unsupported" : "running"
            }
            failed={state === "error"}
            onPause={noop}
            onResume={noop}
          />
        </Inject>
        <CompanyPauseDialog
          company="Northstar"
          open={state === "confirm"}
          onOpenChange={noop}
          onConfirm={noop}
        />
      </>
    );
  },
};

export default scene;
