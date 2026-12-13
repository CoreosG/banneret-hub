import { ownedElsewhereNote, workspaceViewAllowed, type RelayCapability } from "@t3tools/contracts";
import { ExternalLinkIcon } from "lucide-react";
import { Button } from "../components/ui/button";
import type { EnvironmentFeed } from "./relayFeedStore";
import { QuietLine } from "./ui/QuietLine";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import { useOpenPluginView } from "./useOpenPluginView";

export function ProviderNotice({
  company,
  capability,
  feed,
  open,
  error,
  className,
}: {
  company: string;
  capability: RelayCapability;
  feed: Pick<
    EnvironmentFeed,
    "elsewhere" | "workspacePlugins" | "joined" | "live" | "pluginsStale" | "unreachable"
  >;
  open: (id: string, url: string) => void;
  error: boolean;
  className?: string | undefined;
}) {
  const owner = feed.elsewhere?.[capability];
  if (!owner) return null;
  const fact = ownedElsewhereNote(capability, owner, company);
  // Match the selected source, never a provider's display name or an unrelated hosted view.
  const entry =
    owner.owner === "external" && (capability === "chat" || capability === "tasks")
      ? feed.workspacePlugins?.find((plugin) => plugin.mcp?.sourceId === owner.source)
      : undefined;
  const url = entry?.view?.url;
  if (!entry || !url || !workspaceViewAllowed(url))
    return <QuietLine fact={fact} {...(className && { className })} />;
  const { id, title } = entry;
  const stale = pluginViewStale(feed);
  const host = new URL(url).host;
  return (
    <QuietLine
      fact={fact}
      {...(className && { className })}
      hint={
        <span className="block wrap-anywhere">
          {stale ? "Reconnect to open this provider." : host}
          {error && !stale && (
            <span className="block text-destructive" role="alert">
              Could not open the provider. Check the workspace connection and browser pop-ups.
            </span>
          )}
        </span>
      }
      action={
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={`Open ${title}`}
          title={`Open ${host} in browser`}
          disabled={stale}
          onClick={() => void open(id, url)}
        >
          Open <ExternalLinkIcon aria-hidden className="size-3" />
        </Button>
      }
    />
  );
}

function pluginViewStale(
  feed: Pick<EnvironmentFeed, "joined" | "live" | "pluginsStale" | "unreachable">,
) {
  return !feed.joined || !feed.live || !!feed.pluginsStale || !!feed.unreachable;
}

function ConnectedNotice({
  enterprise,
  capability,
  className,
}: {
  enterprise: NonNullable<ReturnType<typeof useEnterpriseFeed>>;
  capability: RelayCapability;
  className?: string | undefined;
}) {
  const { open, error } = useOpenPluginView(enterprise.target, pluginViewStale(enterprise.feed));
  return (
    <ProviderNotice
      company={enterprise.workspace.name}
      feed={enterprise.feed}
      capability={capability}
      className={className}
      open={open}
      error={error}
    />
  );
}

export function OwnedElsewhere(props: {
  readonly capabilities: ReadonlyArray<RelayCapability>;
  readonly className?: string;
}) {
  const enterprise = useEnterpriseFeed();
  if (!enterprise) return null;
  return props.capabilities.map((capability) => {
    const owner = enterprise.feed.elsewhere?.[capability];
    if (!owner) return null;
    const source = owner.owner === "external" ? owner.source : null;
    const view = source
      ? enterprise.feed.workspacePlugins?.find((p) => p.mcp?.sourceId === source)?.view
      : undefined;
    return (
      <ConnectedNotice
        key={JSON.stringify([enterprise.workspace.id, capability, source, view?.url])}
        enterprise={enterprise}
        capability={capability}
        className={props.className}
      />
    );
  });
}
