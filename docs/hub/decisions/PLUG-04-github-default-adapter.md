# PLUG-04: GitHub is the shipped adapter, not an assumption

**Status:** Approved decision · 2026-12-01

## Context

The relay and the Hub's added code were built for one company on GitHub. One organisation name, repository names and a
role name are written into code as powers.

## Decision

- Every part of the work record (tasks and claims, change requests and checks, identity and directory,
  repository access) sits behind an interface. GitHub is the adapter the fork ships and enables.
- The Hub picks its driver from the task's tracker and host, never by the name `github`.
- Company policy values live in one workflow document the relay serves. The mechanism holds no value: a policy
  key that is absent means "no rule". The shipped default template pack sets today's values; it is enabled out of
  the box and a company may replace it or switch any part off. Waking another person's agent and the opt-in
  features stay off on a new relay; a company turns each on.
- Product code and the shipped template pack hold no organisation, repository, host, person, board, domain,
  label, link keyword or branch name that one company created for its own use. A company's own values are its
  configuration, recorded by that company.
- Every power tied to a role name becomes a named permission any role can hold. The four role templates are part
  of the shipped default template pack; a company may edit, remove or replace them.

## Boundaries

The concrete keys and values per area live in each area's PRD. Own SSO or SCIM is not built.

## Rejected options

- **GitHub-only product with a later port:** every literal added now is a later rewrite.
- **No default template pack:** the fork must work out of the box.
- **One company's configuration compiled into the product:** puts company literals in public code.

## Sources

[PRD-PLUG-neutral-1-provider-seams](../prd/PRD-PLUG-neutral-1-provider-seams.md); map/providers.md.
