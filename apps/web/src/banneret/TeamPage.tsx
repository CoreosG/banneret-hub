import { Link } from "@tanstack/react-router";
import { useActiveFeature } from "./featuresStore";
import type { ReactNode } from "react";
import { FeedStatus } from "./FeedParts";
import { offersSection } from "./relayFeed.logic";
import { useEnterpriseFeed } from "./useEnterpriseFeed";
import { PageHeader } from "./ui/PageHeader";
import { QuietLine } from "./ui/QuietLine";
import { LAYOUT_PAGE } from "./ui/tokens";
import { TeamFrame } from "./TeamFrame";
import { TeamView } from "./offices/TeamView";

function PageColumn(props: { readonly children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-0 w-full flex-1 flex-col gap-4" {...LAYOUT_PAGE}>
      {props.children}
    </div>
  );
}

export function TeamPage() {
  const enterprise = useEnterpriseFeed();
  const enabled = useActiveFeature("teamOffice");
  if (!enabled)
    return (
      <TeamFrame>
        <PageColumn>
          <QuietLine
            fact="Team office is off in this workspace."
            action={
              <Link to="/settings/banneret" hash="teamOffice">
                Banneret settings
              </Link>
            }
          />
        </PageColumn>
      </TeamFrame>
    );
  if (enterprise === null) {
    return (
      <TeamFrame>
        <PageColumn>
          <PageHeader title="Team" />
          <QuietLine
            fact="No company here yet."
            hint="Choose an Enterprise workspace that this machine has joined to see its company here."
          />
        </PageColumn>
      </TeamFrame>
    );
  }
  const { feed, workspace } = enterprise;
  if (!offersSection(feed, "team")) {
    return (
      <TeamFrame company={workspace.name}>
        <PageColumn>
          <PageHeader title="Team" />
          <QuietLine fact={`${workspace.name} does not offer a team view.`} />
        </PageColumn>
      </TeamFrame>
    );
  }
  const read = feed.team;
  const status = (
    <FeedStatus
      feed={feed}
      company={workspace.name}
      fetchedAt={read?.fetchedAt ?? null}
      problem={read?.problem ?? null}
    />
  );
  if (read?.value?.office) {
    return (
      <TeamView
        key={enterprise.environmentId + workspace.id}
        enterprise={enterprise}
        people={read.value.people}
        office={read.value.office}
        status={status}
      />
    );
  }
  return (
    <TeamFrame company={workspace.name}>
      <PageColumn>
        <PageHeader title="Team" />
        {status}
        {read?.problem ? null : <p>Loading team…</p>}
      </PageColumn>
    </TeamFrame>
  );
}
