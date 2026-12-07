import * as Layer from "effect/Layer";
import * as Forwarding from "../peer/PeerForwarding.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import * as PeerDispatch from "./peerSensitiveDispatch.ts";

export const layer = PeerDispatch.layer;

export const withWorkflowLink = <A, E, R>(links: Layer.Layer<PeerLinks | A, E, R>) =>
  Layer.provide(layer.pipe(Layer.provideMerge(links)));

export const forwardingLayer = Forwarding.layer.pipe(Layer.provide(layer));
