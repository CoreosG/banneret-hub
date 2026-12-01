# CHAT-05: A review is information, never a built-in gate

**Status:** Approved decision · 2026-12-01

## Context

Agents can review a pull request on request and return a verdict. A product rule that waits for a clean verdict
loops forever, because a reviewing agent nearly always finds something to change. Which reviews count is the
repository's or the company's rule.

## Decision

- The product ships the review mechanism: a review ask bound to a pull request and head, a verdict, findings, and a
  person who may post the result to the change-request host.
- The product holds no rule that waits for a clean verdict.
- Whether a reviewer may share an owner with the author is policy. The mechanism holds no value. The shipped default
  template sets "refuse a reviewer with the same owner"; it is enabled out of the box and a company may replace it or
  switch it off.
- Who may mark a task checked is a named permission (`board.signOff`), not a role's name.
- Severity of findings and a count of review rounds are mechanisms. The mechanism holds no value, and the shipped
  default template sets no severity list and no rule on the count.
- Who may approve or merge stays with the change-request host's own rules (branch protection, code owners).

## Boundaries

- A company's own review practice for its repositories is its configuration, not a product rule.
- Not built: the same-owner refusal is fixed in code with no setting. See
  [PRD-CHAT-neutral-chat-policy](../prd/PRD-CHAT-neutral-chat-policy.md) R5 and R13–R15.

## Rejected options and why

- Hard-coded maker-and-checker: a restriction fixed in code for every company is company policy in code.
- A built-in condition that waits for a clean review: loops; duplicates the host's approval rules.

## Sources

relay `chat/reviews.go`; relay-v1/README.md:1597-1639.
