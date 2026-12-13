import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { Input } from "../components/ui/input";
import community from "../../../../docs/banneret/plugins/community.json";

type Listing = {
  name: string;
  description: string;
  publisher: string;
  version: string;
  repository?: string;
  installer?: string;
};

const docs = "https://github.com/CoreosG/banneret-hub/blob/main/docs/banneret";

function Reference({ href, label }: { href: string; label: string }) {
  if (!href.startsWith("https://")) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 underline underline-offset-2"
    >
      {label}
      <ExternalLinkIcon aria-hidden className="size-3" />
    </a>
  );
}

export function PluginDirectory({ entries = community.plugins }: { entries?: readonly Listing[] }) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = entries.filter((entry) =>
    [entry.name, entry.publisher, entry.description].some((text) =>
      text.toLowerCase().includes(term),
    ),
  );
  return (
    <details className="grid min-w-0 rounded-lg border">
      <summary className="cursor-pointer p-3 font-medium">Find a plugin</summary>
      <div className="grid gap-3 px-3 pb-3">
        <p className="text-muted-foreground">
          For work, switch to your company workspace to see the plugins it provides. For personal
          use, ask the provider for a Banneret-compatible MCP link.
        </p>
        <div className="grid gap-2">
          <strong>Community plugins</strong>
          {entries.length === 0 ? (
            <p className="text-muted-foreground">No community plugins are listed in this build.</p>
          ) : (
            <>
              <Input
                aria-label="Search community plugins"
                placeholder="Name, feature or publisher"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              <p className="text-xs text-muted-foreground">
                Third-party listings are unverified. Follow the publisher’s setup instructions to
                get a plugin link.
              </p>
              {!matches.length && <p role="status">No matches. Try a different name or feature.</p>}
              {matches.map((entry) => (
                <div
                  key={entry.publisher + "/" + entry.name}
                  className="grid min-w-0 gap-1 border-t pt-2"
                >
                  <strong>{entry.name}</strong>
                  <p className="text-xs text-muted-foreground">
                    {entry.publisher} · {entry.version}
                  </p>
                  <p>{entry.description}</p>
                  <div className="flex flex-wrap gap-3">
                    {entry.repository && <Reference label="Repository" href={entry.repository} />}
                    {entry.installer && <Reference label="Installer" href={entry.installer} />}
                  </div>
                </div>
              ))}
            </>
          )}
          <Reference label="Latest community list" href={docs + "/plugins/community.md"} />
        </div>
        <div className="grid gap-1 border-t pt-2">
          <strong>Build your own</strong>
          <p className="text-muted-foreground">
            The starter runs locally and demonstrates tasks, skills and memory.
          </p>
          <div className="flex flex-wrap gap-3">
            <Reference label="Setup guide" href={docs + "/plugins.md"} />
            <Reference
              label="Starter project"
              href="https://github.com/CoreosG/banneret-plugin-template"
            />
          </div>
        </div>
      </div>
    </details>
  );
}
