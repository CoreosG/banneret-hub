// Banneret Hub: how the design mockups get into the app, on a `T3CODE_MOCKUPS=1 vp dev` server.
// A build drops the import below, so nothing in apps/web/mockups is bundled.
import type { Connection } from "@t3tools/client-runtime/connection";

type MockupDriver = NonNullable<Parameters<typeof Connection.layerWithOptions>[0]["driver"]>;

let driver: MockupDriver | undefined;

/** A mockup page sets its in-memory driver before any app module loads. */
export function setMockupDriver(next: MockupDriver) {
  driver = next;
}

export const mockupConnection = () => (driver ? { driver } : {});

/** Boots a mockup page in place of the app; undefined on every other page and in every build. */
export function bootMockups(): Promise<unknown> | undefined {
  if (!import.meta.env.DEV || !import.meta.env.BANNERET_MOCKUPS) return undefined;
  if (!window.location.pathname.startsWith("/__mockups/")) return undefined;
  return import("../../mockups/boot").then(({ booted }) => booted);
}
