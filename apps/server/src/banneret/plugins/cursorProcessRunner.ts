import * as CursorAgentSdkProcessRunner from "@t3tools/provider-cursor/server/CursorAgentSdkProcessRunner";
import * as Layer from "effect/Layer";
import * as OwnCopies from "../sources/ownCopyGuards.ts";
import * as CursorPlugins from "./cursor.ts";

export const layer = (resolveLaunch: Parameters<typeof CursorAgentSdkProcessRunner.layer>[0]) =>
  Layer.merge(
    OwnCopies.layer,
    CursorPlugins.layer.pipe(Layer.provide(CursorAgentSdkProcessRunner.layer(resolveLaunch))),
  );
