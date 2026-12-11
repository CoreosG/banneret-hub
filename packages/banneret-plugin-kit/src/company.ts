// Tools of the three company capabilities a relay reads from a source: change requests, the member
// directory and repository access. docs/banneret/plugins.md, "Changes, identity and repository access".
import { z } from "zod";
import { Id, OpenToken, PrApprovals } from "./tasks.ts";

const text = z.string().min(1);
const byChange = z.object({ changeId: Id });
const byPerson = z.object({ personId: Id });
const page = z.object({ cursor: text.max(512).optional() });
const nextCursor = text.max(512).optional();
const idempotencyKey = text.max(128).optional();

/** A person as the provider knows them: an opaque stable id and a display login. */
const Member = z.object({ id: Id, login: z.string().regex(/^\S{1,100}$/) });

/** Two or more `/`-separated segments, so nested groups are valid (relay-v1 `RepoPath`). */
const RepoPath = z
  .string()
  .max(200)
  .regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/);

const ChangeSummary = z.object({
  id: Id,
  url: z.url(),
  title: z.string().max(300),
  state: OpenToken,
});

export const companyTools = {
  changes_list_for_task: {
    input: z.object({ taskId: Id }),
    output: z.object({ changes: z.array(ChangeSummary).max(20) }),
  },
  changes_read: {
    input: byChange,
    output: ChangeSummary.extend({
      draft: z.boolean(),
      author: Member.nullable(),
      base: text.max(255),
      head: text.max(255),
      /** Null when the provider has not worked it out yet. */
      mergeable: z.boolean().nullable(),
    }),
  },
  changes_checks: { input: byChange, output: z.object({ state: OpenToken }) },
  changes_approval: {
    input: byChange,
    // Null when the provider cannot measure approvals for this change request.
    output: z.object({ approvals: PrApprovals.nullable() }),
  },
  changes_approvers: {
    input: byChange,
    output: z.object({ approvers: z.array(Member).max(100) }),
  },
  changes_request_review: {
    input: byChange.extend({ personId: Id, idempotencyKey }),
    output: z.object({ status: z.enum(["requested", "not_eligible"]) }),
  },
  identity_list_members: {
    input: page,
    output: z.object({ members: z.array(Member).max(500), nextCursor }),
  },
  identity_is_member: { input: byPerson, output: z.object({ member: z.boolean() }) },
  identity_second_factor: {
    input: byPerson,
    // Null when the provider cannot say.
    output: z.object({ enabled: z.boolean().nullable() }),
  },
  repoaccess_list: {
    input: page,
    output: z.object({
      repositories: z.array(z.object({ path: RepoPath, url: z.url() })).max(500),
      nextCursor,
    }),
  },
  repoaccess_can_read: {
    input: byPerson.extend({ repository: RepoPath }),
    output: z.object({ canRead: z.boolean() }),
  },
  repoaccess_is_private: {
    // A Git remote's HTTPS or SSH address.
    input: z.object({ url: z.string().min(1).max(2000) }),
    // Null when the repository is not on the provider's host, or it cannot say.
    output: z.object({ private: z.boolean().nullable() }),
  },
  repoaccess_grant: {
    input: byPerson.extend({ repository: RepoPath, idempotencyKey }),
    output: z.object({ status: z.literal("granted") }),
  },
  repoaccess_revoke: {
    input: byPerson.extend({ repository: RepoPath, idempotencyKey }),
    output: z.object({ status: z.literal("revoked") }),
  },
} as const;
