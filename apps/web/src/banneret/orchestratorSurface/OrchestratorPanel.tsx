// Banneret Hub: the Orchestrator surface. One entry in the right panel's "Open a surface" menu, offered
// only in orchestrator threads, with three inner tabs: Work, Memory and Setup. It remembers its tab and
// folded sections for each person on this device. Memory and Setup show only data that exists today; their
// fuller screens come later, and a section with nothing in it is not drawn.
import { DEFAULT_WORKSPACE_LABEL } from "@t3tools/contracts";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { BuildingIcon, UserIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { cn } from "../../lib/utils";
import { useEnrolmentView } from "../enrolmentStore";
import { scopeOf } from "../threadMenu";
import { CompanyChatView, useCompanyChat, useCompanyChats, type ChatTarget } from "./CompanyChat";
import { OrchestratorIcon } from "./OrchestratorIcon";
import { useOrchestratorRole } from "./role";
import {
  personKey,
  setSurfaceTab,
  SURFACE_TABS,
  toggleSurfaceFolded,
  useRemembered,
  type SurfaceTab,
} from "./surfaceState";
import { MemoryTab } from "./MemoryTab";
import { SetupTab } from "./SetupTab";
import { useWork } from "./useWork";
import { WorkTab } from "./WorkTab";

const TAB_WORD: Readonly<Record<SurfaceTab, string>> = {
  work: "Work",
  memory: "Memory",
  setup: "Setup",
};

export function OrchestratorPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const role = useOrchestratorRole(props.threadRef);
  const login = useEnrolmentView(role?.environmentId ?? null, role?.relayOrigin || null)?.me?.login;
  const scope = role === null ? null : scopeOf(role.environmentId, role.relayOrigin);
  if (role === null || (role.relayOrigin !== "" && !scope))
    return (
      <p
        data-testid="orchestrator-none"
        className="px-6 py-14 text-center text-muted-foreground text-sm"
      >
        This thread is not an orchestrator.
      </p>
    );
  // Keyed by relay and person: another company's selection, conversation and draft never carry over.
  return (
    <Panel
      key={`${role.environmentId}/${role.relayOrigin}/${login ?? ""}`}
      threadRef={props.threadRef}
      role={role}
      workspaceId={scope?.workspaceId ?? "personal"}
    />
  );
}

function Panel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly role: NonNullable<ReturnType<typeof useOrchestratorRole>>;
  readonly workspaceId: string;
}) {
  const { role, threadRef } = props;
  const scope = scopeOf(role.environmentId, role.relayOrigin);
  const login = useEnrolmentView(role.environmentId, role.relayOrigin || null)?.me?.login;
  const key = personKey(role.relayOrigin, login);
  const remembered = useRemembered(key);
  const company = role.relayOrigin !== "";
  // Company chat opens inside the Work tab, in place of its sections, with a way back.
  const enterprise = useCompanyChat(role, threadRef);
  const work = useWork(threadRef, role, props.workspaceId, enterprise);
  const chats = useCompanyChats(enterprise);
  const [chat, setChat] = useState<ChatTarget | null>(null);
  const reading = remembered.tab === "work" && chat !== null && enterprise !== null;
  const onKeys = (event: KeyboardEvent) => {
    const at = SURFACE_TABS.indexOf(remembered.tab);
    const next = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const tab = SURFACE_TABS[(next + SURFACE_TABS.length) % SURFACE_TABS.length] ?? "work";
    setSurfaceTab(key, tab);
    // Focus follows the selected tab, so the next arrow key starts from it.
    document.getElementById(`orchestrator-tab-${tab}`)?.focus();
  };
  return (
    <div data-testid="orchestrator-surface" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3.5 pt-2.5 pb-2">
        <span
          className={cn(
            "inline-flex h-5 min-w-0 items-center gap-1.5 truncate rounded-full px-2 font-medium text-xs",
            company ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
          )}
        >
          {company ? (
            <BuildingIcon aria-hidden className="size-3" />
          ) : (
            <UserIcon aria-hidden className="size-3" />
          )}
          {scope?.name ?? DEFAULT_WORKSPACE_LABEL}
        </span>
        <span className="flex items-center gap-1.5 truncate text-muted-foreground text-xs">
          <OrchestratorIcon
            project={role.role === "project" ? { id: role.projectId } : undefined}
          />
          {role.role === "main" ? "Main orchestrator" : "Project orchestrator"}
        </span>
      </div>
      <div
        role="tablist"
        aria-label="Orchestrator tabs"
        onKeyDown={onKeys}
        className="flex shrink-0 gap-0.5 px-2.5 pb-2"
      >
        {SURFACE_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`orchestrator-tab-${tab}`}
            aria-selected={tab === remembered.tab}
            aria-controls="orchestrator-tabpanel"
            tabIndex={tab === remembered.tab ? 0 : -1}
            onClick={() => setSurfaceTab(key, tab)}
            className={cn(
              "inline-flex h-7 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full font-medium text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
              tab === remembered.tab && "bg-foreground/9 text-foreground",
            )}
          >
            {TAB_WORD[tab]}
            {tab === "work" && work.needs.length > 0 ? (
              <span
                data-testid="needs-badge"
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-semibold text-2xs text-background"
              >
                {work.needs.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div
        id="orchestrator-tabpanel"
        role="tabpanel"
        aria-labelledby={`orchestrator-tab-${remembered.tab}`}
        className={cn(
          "min-h-0 flex-1 overscroll-contain border-t",
          reading ? "flex flex-col overflow-hidden" : "overflow-y-auto",
        )}
      >
        {reading ? (
          <CompanyChatView
            key={chat.id}
            enterprise={enterprise}
            target={chat}
            show={setChat}
            draftChanged={work.refreshRecipes}
          />
        ) : remembered.tab === "work" ? (
          <WorkTab
            thread={threadRef}
            work={work}
            chat={enterprise ? { ...chats, open: setChat } : null}
            folded={remembered.folded}
            toggle={(section) => toggleSurfaceFolded(key, section)}
          />
        ) : remembered.tab === "setup" ? (
          <SetupTab
            threadRef={threadRef}
            role={role}
            workspaceId={scope?.workspaceId ?? "personal"}
            workspaceName={scope?.name ?? DEFAULT_WORKSPACE_LABEL}
            scope={scope}
            folded={remembered.folded}
            toggle={(section) => toggleSurfaceFolded(key, section)}
          />
        ) : (
          <MemoryTab
            threadRef={threadRef}
            main={role.role === "main"}
            folded={remembered.folded}
            toggle={(section) => toggleSurfaceFolded(key, section)}
          />
        )}
      </div>
    </div>
  );
}
