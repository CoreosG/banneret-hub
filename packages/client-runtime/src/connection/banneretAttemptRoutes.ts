import { preferHttpsRoutes } from "./banneretRouteOrder.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import { connectionRoutes } from "./routes.ts";

export const attemptRoutes = (entry: ConnectionCatalogEntry) =>
  preferHttpsRoutes(connectionRoutes(entry));
