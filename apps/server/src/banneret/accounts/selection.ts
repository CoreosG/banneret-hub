import * as Schema from "effect/Schema";

const Scope = Schema.Struct({
  workspace: Schema.NullOr(Schema.String),
  origin: Schema.optionalKey(Schema.String),
  member: Schema.optionalKey(Schema.String),
  enrolment: Schema.optionalKey(Schema.String),
});
export type AccountScope = typeof Scope.Type;
export const ClaudeProfile = Schema.Struct({
  id: Schema.String,
  login: Schema.String,
  home: Schema.String,
  auth: Schema.String,
  organization: Schema.optionalKey(Schema.String),
  profile: Schema.optionalKey(Schema.String),
});
export type ClaudeProfile = typeof ClaudeProfile.Type;
export const Binding = Schema.Struct({ scope: Scope, profile: Schema.NullOr(ClaudeProfile) });
export type Binding = typeof Binding.Type;

export const remedies = {
  workspace_unknown:
    "The executing machine cannot confirm this workspace. Check its projects and membership.",
  account_required: "Choose a Claude account in Manage workspaces on the executing machine.",
  account_unavailable:
    "Check the selected Claude instance and refresh its sign-in in Settings → Providers.",
  account_changed:
    "The Claude login or home changed. Confirm the account again in Manage workspaces.",
  selection_conflict:
    "This selection conflicts with the workspace account or thread history. Use the chosen account in a new thread.",
  usage_held: "This Claude account is on hold until its usage resets or is resumed.",
};
export type Hold = keyof typeof remedies;
export function sameScope(a: AccountScope, b: AccountScope) {
  return (
    a.workspace === b.workspace &&
    a.member === b.member &&
    a.origin === b.origin &&
    a.enrolment === b.enrolment
  );
}
function sameProfile(a: ClaudeProfile, b: ClaudeProfile) {
  return (
    a.home === b.home &&
    a.auth === b.auth &&
    a.organization === b.organization &&
    a.profile === b.profile &&
    a.login === b.login
  );
}
export const sharesLogin = (a: ClaudeProfile, b: ClaudeProfile) =>
  a.home === b.home || a.login === b.login || (!!a.profile && a.profile === b.profile);

export function chooseAccount(
  bindings: readonly Binding[],
  scope: AccountScope,
  profile: ClaudeProfile | null,
  share: boolean,
): Binding | { hold: Hold } {
  if (
    profile &&
    !share &&
    bindings.some(
      (other) =>
        !sameScope(scope, other.scope) && other.profile && sharesLogin(other.profile, profile),
    )
  )
    return { hold: "account_required" };
  return { scope, profile };
}

/** Called only for a known Claude request. Never chooses an alternative driver or model. */
export function resolveWorkspaceProvider(
  context: {
    catalog: readonly (ClaudeProfile | null)[];
    bindings: readonly Binding[];
    scope: AccountScope | null;
  },
  request: {
    id: string;
    implicit?: boolean;
    history?: ClaudeProfile;
    transferred?: boolean;
    stopped?: boolean;
  },
): { id: string } | { hold: Hold } {
  const { scope, catalog, bindings } = context;
  if (!scope) return { hold: "workspace_unknown" };
  const binding = bindings.find((b) => sameScope(b.scope, scope));
  const pinned = binding?.profile;
  if (
    !pinned &&
    (binding ||
      scope.origin ||
      request.transferred ||
      catalog.length !== 1 ||
      bindings.some((b) => b.profile))
  )
    return { hold: "account_required" };
  if (pinned && !request.implicit && pinned.id !== request.id)
    return { hold: "selection_conflict" };
  const selected = catalog.find((profile) => profile?.id === (pinned?.id ?? request.id));
  if (!selected) return { hold: "account_unavailable" };
  if (pinned && !sameProfile(pinned, selected)) return { hold: "account_changed" };
  if (request.history && !sameProfile(request.history, selected))
    return { hold: "selection_conflict" };
  if (request.stopped) return { hold: "usage_held" };
  return { id: selected.id };
}
