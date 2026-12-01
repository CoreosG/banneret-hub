# CHAT-02: Roles are named sets of permissions; the role templates are replaceable

**Status:** Approved decision · 2026-12-01

## Context

An earlier design had two fixed kinds of person, with every power tied to one role name. A contractor or an outside collaborator may need one
repository and one conversation, without seeing the roadmap, people or private talk. Companies differ.

## Decision

- Each person has an admission (`member` or `outside`) and one role. A role is a named set of permissions from one
  catalog. A company creates, edits and assigns roles, like roles in a team chat.
- Permissions are what the product checks, never a role's name. Every power that used to be tied to one role name is
  a named permission any role can hold.
- The four role templates (Founder, Staff, Contractor and Outside collaborator) are part of the shipped default
  template pack. They are created on a new relay by default, and a company may edit, remove or replace them.
- A new member gets a role that sees only public things.
- Outside collaborators may hold only roles marked for them. Their chat limits are permissions on those roles; the
  Outside collaborator template keeps today's limits.
- At least one member always keeps `relay.admin`.

## Boundaries

- Admission checks for outside collaborators (grant, two-factor, identity, recheck timers) are RELAY's.
- Single sign-on, SCIM and identity providers are not built, and are deliberately out of scope.
- Not built: new members get `staff`, templates cannot be removed, and outside collaborator limits follow
  admission. See [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R9–R12.

## Rejected options and why

- A single limited-staff flag: cannot say which channels a contractor may manage.

## Sources

relay `contract/relay-v1/roles.go`, `store/relay_roles.go`; relay-v1/README.md:971-995.
