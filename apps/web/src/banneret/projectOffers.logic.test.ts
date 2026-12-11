import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { relayKey } from "./enrolmentStore";
import { mainOrchestratorPlaces, offerAnswer } from "./projectOffers.logic";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const project = ProjectId.make("api");
const main = { main: ThreadId.make("main"), projects: {} };

describe("mainOrchestratorPlaces", () => {
  it("names each workspace with a main orchestrator on a machine that has the project", () => {
    const byRelay = {
      [relayKey({ environmentId: laptop, relayOrigin: "" })]: main,
      [relayKey({ environmentId: laptop, relayOrigin: "https://relay.example" })]: main,
      [relayKey({ environmentId: server, relayOrigin: "" })]: main,
    };
    expect(mainOrchestratorPlaces(byRelay, [{ environmentId: laptop, id: project }])).toEqual([
      { environmentId: laptop, relayOrigin: "", projectId: project },
      { environmentId: laptop, relayOrigin: "https://relay.example", projectId: project },
    ]);
  });

  it("asks nothing where there is no main orchestrator, as on a stock machine", () => {
    const members = [{ environmentId: laptop, id: project }];
    expect(mainOrchestratorPlaces({}, members)).toEqual([]);
    expect(
      mainOrchestratorPlaces(
        { [relayKey({ environmentId: laptop, relayOrigin: "" })]: { main: null, projects: {} } },
        members,
      ),
    ).toEqual([]);
  });
});

describe("offerAnswer", () => {
  it("says which line an answered card shrinks to", () => {
    expect((["designated", "not_now", "never"] as const).map(offerAnswer)).toEqual([
      "created",
      "notNow",
      "never",
    ]);
  });
});
