import { useRelayFeature } from "./featuresStore";
// Banneret Hub: a board card's menu. Take, Continue, Release, Finish and Withdraw follow the server's
// `leases.check`, read only when the menu opens, never for every card on the board, on the machine the
// route picked (leaseRoute.logic).
import { useAtomValue } from "@effect/atom-react";
import { useBoardChat } from "./offices/OfficeChat";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEnvironmentFeed } from "./relayFeedStore";
import type { BanneretBoardCard, BanneretBoardTask } from "@t3tools/contracts";
import { EllipsisVerticalIcon } from "lucide-react";
import { useId } from "react";

import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import type { RelayTarget } from "./enrolmentStore";
import { isFreeToContinue, releaseForOther, retryLeaseLabel, withdrawLabel } from "./lease.logic";
import { routeMachine, startLease, takeLabel, useLeaseCheck } from "./LeaseControls";
import { useLeaseRoute } from "./leaseMachineStore";
import { routeProblem } from "./leaseRoute.logic";
import { takeCommand, useLeaseEntry, type BoardLeaseContext } from "./leaseStore";

function LeaseItems(props: {
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly project?: BoardLeaseContext | undefined;
  readonly onOpen: ((task: BanneretBoardTask) => void) | undefined;
}) {
  const { card, target } = props;
  const sandboxRequired = !!useEnvironmentFeed(target).pool;
  const route = useLeaseRoute(target, card.task);
  const entry = useLeaseCheck(
    target,
    card.task.id,
    routeMachine(route),
    true,
    undefined,
    props.project?.selection,
  );
  if (route.kind !== "ready") {
    return (
      <MenuItem disabled data-testid="lease-menu-off">
        {routeProblem(route) ?? "Checking who holds it…"}
      </MenuItem>
    );
  }
  const status = entry?.status ?? null;
  if (status?.availability !== "available") {
    const message = status?.detail ?? entry?.notice?.message;
    return (
      <>
        <MenuItem disabled data-testid="lease-menu-off">
          {message ??
            (status ? "Take and release are off for this task." : "Checking who holds it…")}
        </MenuItem>
        {message && route.source !== undefined && route.machines.length > 1 && (
          <MenuItem onClick={() => props.onOpen?.(card.task)}>Choose machine…</MenuItem>
        )}
      </>
    );
  }
  const running = entry?.phase.kind === "running" || status.busy;
  const forOther = releaseForOther(status);
  const run = (operation: "take" | "takeover" | "release" | "finish" | "withdraw") =>
    startLease(
      {
        forOther: forOther ?? undefined,
        target,
        taskId: card.task.id,
        title: card.task.title,
        route,
        openDestination: !!route.source,
        project: props.project,
      },
      operation,
    );
  const items = [
    status.actions.take
      ? !props.project && isFreeToContinue(card)
        ? // Continue shows the last holder's note first, in the Task dialog, then takes from there.
          { id: "continue", label: "Continue…", act: () => props.onOpen?.(card.task) }
        : {
            id: "take",
            label: props.project?.takeStatus
              ? `Take · ${props.project.takeStatus}…`
              : takeLabel(route, false, sandboxRequired),
            act: () => run("take"),
          }
      : null,
    status.actions.takeover
      ? { id: "takeover", label: "Request takeover…", act: () => run("takeover") }
      : null,
    status.actions.release
      ? {
          id: "release",
          label: props.project?.releaseStatus
            ? `Release · ${props.project.releaseStatus}…`
            : "Release…",
          act: () => run("release"),
        }
      : null,
    forOther
      ? {
          id: "release-for",
          label: `Release for ${forOther.holder}…`,
          act: () => run("release"),
        }
      : null,
    status.actions.finish
      ? { id: "finish", label: retryLeaseLabel(status), act: () => run("finish") }
      : null,
    status.actions.withdraw
      ? { id: "withdraw", label: withdrawLabel(status), act: () => run("withdraw") }
      : null,
  ].filter((item) => item !== null);
  if (items.length === 0) {
    const holder = status.lease?.holder;
    return (
      <MenuItem disabled data-testid="lease-menu-off">
        {holder === undefined ? "Nothing to do here." : `${holder} holds this task.`}
      </MenuItem>
    );
  }
  return items.map((item) => (
    <MenuItem key={item.id} disabled={running} data-lease-action={item.id} onClick={item.act}>
      {item.label}
    </MenuItem>
  ));
}

function DraftTakeItem(props: {
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly project: BoardLeaseContext;
  readonly triggerId: string;
}) {
  const repository = props.project.selection.draftRepository!;
  const route = useLeaseRoute(props.target, {
    ...props.card.task,
    ref: { ...props.card.task.ref, scope: repository, key: "1" },
  });
  const allowed = useAtomValue(
    takeCommand.permissionAtom(
      route.kind === "ready" ? route.chosen.environmentId : props.target.environmentId,
    ),
  );
  if (route.kind !== "ready") {
    return <MenuItem disabled>{routeProblem(route) ?? "Finding a joined machine…"}</MenuItem>;
  }
  if (!allowed) return <MenuItem disabled>Taking tasks is off on this machine.</MenuItem>;
  return (
    <MenuItem
      data-lease-action="take"
      onClick={() =>
        startLease(
          {
            target: props.target,
            taskId: props.card.task.id,
            title: props.card.task.title,
            route,
            project: props.project,
            triggerId: props.triggerId,
          },
          "take",
        )
      }
    >
      {props.project.takeStatus ? `Take · ${props.project.takeStatus}…` : "Take…"}
    </MenuItem>
  );
}

function SandboxMenuItem({ target, taskId }: { target: RelayTarget; taskId: string }) {
  const navigate = useNavigate();
  const feed = useEnvironmentFeed(target);
  return feed.sections.includes("pool") && !feed.elsewhere?.tasks ? (
    <MenuItem onClick={() => void navigate({ to: "/pool", search: { taskId } })}>
      Launch a sandbox
    </MenuItem>
  ) : null;
}

export function BoardCardMenu(props: {
  readonly project?: BoardLeaseContext | undefined;
  readonly leases: boolean;
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly onOpen: ((task: BanneretBoardTask) => void) | undefined;
}) {
  const entry = useLeaseEntry(props.target, props.card.task.id);
  const running = entry?.phase.kind === "running";
  const pool = useRelayFeature(
    props.target.environmentId,
    props.target.relayOrigin,
    "sharedMachines",
  );
  const chat = useBoardChat();
  if (props.card.kind === "draft" || (!props.leases && !chat)) return null;
  return (
    <Menu>
      <CardMenuTrigger title={props.card.task.title} />
      <MenuPopup align="end" sideOffset={4} className="min-w-48">
        {props.onOpen && (
          <MenuItem onClick={() => props.onOpen?.(props.card.task)}>Open task</MenuItem>
        )}
        {chat?.channelId ? (
          <MenuItem
            render={
              <Link
                to="/channels/$channelId"
                params={{ channelId: chat.channelId }}
                search={{ thread: undefined, message: undefined }}
              />
            }
          >
            Open chat
          </MenuItem>
        ) : (
          chat && (
            <MenuItem disabled>
              <span className="grid">
                Open chat
                <small className="text-muted-foreground">
                  {chat.private ? "A private channel" : "No channel for this board"}
                </small>
              </span>
            </MenuItem>
          )
        )}
        {pool && props.onOpen && (
          <SandboxMenuItem target={props.target} taskId={props.card.task.id} />
        )}
        {props.leases && <MenuSeparator />}
        {props.leases &&
          props.onOpen &&
          (running ? (
            <MenuItem disabled data-testid="lease-menu-off">
              A change to this task is running…
            </MenuItem>
          ) : (
            <LeaseItems
              target={props.target}
              card={props.card}
              project={props.project}
              onOpen={props.onOpen}
            />
          ))}
      </MenuPopup>
    </Menu>
  );
}

function CardMenuTrigger({ title, id }: { readonly title: string; readonly id?: string }) {
  return (
    <MenuTrigger
      render={
        <button
          type="button"
          id={id}
          aria-label={`Actions for ${title}`}
          className="absolute top-2 right-2 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      <EllipsisVerticalIcon aria-hidden className="size-4" />
    </MenuTrigger>
  );
}

export function DraftBoardCardMenu(props: {
  readonly target: RelayTarget;
  readonly card: BanneretBoardCard;
  readonly project: BoardLeaseContext;
}) {
  const triggerId = useId();
  const entry = useLeaseEntry(props.target, props.card.task.id);
  return (
    <Menu>
      <CardMenuTrigger title={props.card.task.title} id={triggerId} />
      <MenuPopup align="end" sideOffset={4} className="min-w-48">
        {entry?.phase.kind === "running" ? (
          <MenuItem disabled>A change to this task is running…</MenuItem>
        ) : (
          <DraftTakeItem {...props} triggerId={triggerId} />
        )}
      </MenuPopup>
    </Menu>
  );
}
