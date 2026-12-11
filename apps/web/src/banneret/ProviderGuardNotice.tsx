// Banneret Hub: the composer line for a provider that cannot hold Hub guards itself.
import { InfoIcon } from "lucide-react";

import type { ChatComposerProps } from "../components/chat/ChatComposer";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import type { ProviderInstanceEntry } from "../providerInstances";
import { useQuietThreadProjection, useQuietThreadShell } from "../state/entities";
import { useActiveWorkspaceId, useThreadWorkspaceId } from "./featuresStore";
import { providerGuardNotice } from "./providerGuardNotice.logic";
import { useWorkspaces } from "./workspacesStore";

export function useProviderGuardBanner(
  { routeThreadRef }: ChatComposerProps,
  provider: ProviderInstanceEntry | undefined,
): ComposerBannerStackItem | null {
  const workspaceId = useThreadWorkspaceId(routeThreadRef, useActiveWorkspaceId());
  const company = useWorkspaces().some((w) => w.id === workspaceId && w.kind === "enterprise");
  // A draft has no shell, and so no thread detail to read.
  const started = useQuietThreadShell(routeThreadRef) !== null;
  const detail = useQuietThreadProjection(started ? routeThreadRef : null);
  const title = providerGuardNotice(company, provider, detail?.projection.providerSessions ?? []);
  return title
    ? { id: "banneret-provider-guard", variant: "info", icon: <InfoIcon />, title }
    : null;
}
