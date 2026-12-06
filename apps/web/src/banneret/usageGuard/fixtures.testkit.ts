// Made-up sample data for the usage guard UI tests: "person-a" and "Company workspace". Percentages only.
import type {
  EnvironmentId,
  UsageGuardAccountView,
  UsageGuardStatus,
  UsageGuardWorkspaceView,
  UsageSwitchPreview,
} from "@t3tools/contracts";

export const ENVIRONMENT = "environment-test" as EnvironmentId;
export const COMPANY = "company";

export const preview: UsageSwitchPreview = {
  id: "preview-1",
  target: { instanceId: "codex-a", model: "gpt-5.5" } as never,
  projects: [
    { projectId: "p1", title: "Billing" },
    { projectId: "p2", title: "Docs" },
  ],
  chats: [
    { threadId: "thread-1", title: "Invoice export", when: "after_turn" },
    { threadId: "thread-2", title: "Release notes", when: "now" },
  ],
  staying: [{ threadId: "thread-3", title: "Orchestrator", reason: "orchestrator" }],
};

const view = (
  workspaceId: string,
  name: string,
  change: Partial<UsageGuardWorkspaceView> = {},
): UsageGuardWorkspaceView => ({
  workspaceId,
  name,
  state: "normal",
  effective: { warn: 75, switch: 85, stop: 95 },
  companySet: [],
  ...change,
});

export const account = (
  accountKey: string,
  label: string,
  change: Partial<UsageGuardAccountView> = {},
): UsageGuardAccountView => ({
  accountKey,
  driver: accountKey,
  label,
  enabled: true,
  thresholds: { warn: 75, switch: 85, stop: 95 },
  readOnly: false,
  reading: {
    kind: "percent",
    percent: 86,
    resetsAt: "2026-12-06T14:00:00.000Z",
    checkedAt: "2026-12-06T09:50:00.000Z",
  },
  workspaces: [view("personal", "Personal"), view(COMPANY, "Company workspace")],
  ...change,
});

export const status = (change: Partial<UsageGuardStatus> = {}): UsageGuardStatus => ({
  accounts: [
    account("claude:person-a", "Claude · person-a", {
      workspaces: [
        view("personal", "Personal", {
          state: "switched",
          switch: {
            status: "applied",
            preview,
            moved: { projects: 2, chats: 1, pendingChats: 1, skipped: 0, failed: 0 },
          },
        }),
        view(COMPANY, "Company workspace", {
          state: "warned",
          effective: { warn: 75, switch: 85, stop: 90 },
          companySet: ["stop"],
          switch: { status: "awaiting", preview },
        }),
      ],
    }),
    account("claude:seat", "Claude · Company seat", {
      readOnly: true,
      thresholds: {},
      reading: { kind: "percent", percent: 40, checkedAt: "2026-12-06T09:50:00.000Z" },
      workspaces: [
        view(COMPANY, "Company workspace", { effective: { stop: 90 }, companySet: ["stop"] }),
      ],
    }),
    account("cursor:person-a", "Cursor · person-a", {
      reading: { kind: "unreadable" },
      workspaces: [view("personal", "Personal", { state: "unreadable" })],
    }),
    account("codex:person-a", "Codex · person-a", {
      reading: { kind: "percent", percent: 12, checkedAt: "2026-12-06T09:50:00.000Z" },
      workspaces: [view("personal", "Personal"), view(COMPANY, "Company workspace")],
    }),
  ],
  workspaces: [
    {
      workspaceId: "personal",
      fallbacks: [{ instanceId: "codex-a", model: "gpt-5.5" } as never],
      options: { runningChats: true, orchestrator: false, switchBack: true, withoutAsking: false },
    },
  ],
  events: [],
  person: true,
  ...change,
});
