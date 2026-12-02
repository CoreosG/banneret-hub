import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { BanneretEnrolmentView } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import { Features, layer } from "./Features.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import * as Workspaces from "./Workspaces.ts";

it.effect("restores independent Personal and company choices for the enrolled member", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const origin = "https://relay.example.test";
    let memberId = "member-1";
    const view = Effect.sync(
      () =>
        ({
          state: "configured",
          workspaceId: "company",
          relayOrigin: origin,
          me: {
            id: memberId,
            login: memberId,
            admission: "member",
            permissions: [],
            role: { id: "staff", name: "Staff" },
          },
        }) satisfies BanneretEnrolmentView,
    );
    const configLayer = ServerConfig.layerTest(process.cwd(), dir);
    const services = layer.pipe(
      Layer.provideMerge(
        Layer.succeed(BanneretEnrolment, {
          ...BanneretEnrolment.defaultValue(),
          status: () => view,
          list: Effect.map(view, (current) => [current]),
        }),
      ),
      Layer.provideMerge(configLayer),
    );
    yield* Effect.gen(function* () {
      yield* Workspaces.put({
        workspaces: [
          {
            id: "company",
            kind: "enterprise",
            name: "Company",
            projectKeys: [],
            relay: { origin, displayName: "Company" },
            updatedAt: "2026-12-02T00:00:00Z",
          },
        ],
      });
      const features = yield* Features;
      yield* Effect.all(
        [
          features.set({ workspaceId: null, feature: "pause", enabled: false }),
          features.set({ workspaceId: "company", feature: "orchestrators", enabled: false }),
        ],
        { concurrency: "unbounded" },
      );
    }).pipe(Effect.provide(services));

    yield* Effect.gen(function* () {
      const features = yield* Features;
      expect(yield* features.enabled("pause")).toBe(false);
      expect(yield* features.enabled("pause", origin)).toBe(true);
      expect(yield* features.enabled("orchestrators")).toBe(true);
      expect(yield* features.enabled("orchestrators", origin)).toBe(false);
      memberId = "member-2";
      expect(yield* features.enabled("orchestrators", origin)).toBe(true);
      const visible = yield* Stream.runHead(features.watch);
      expect(visible).toMatchObject({
        _tag: "Some",
        value: [{ workspaceId: null, feature: "pause", enabled: false }],
      });
    }).pipe(Effect.provide(services));
  }).pipe(Effect.provide(NodeServices.layer)),
);
