# SAFE-04: A person may set exact-call approvals per thread and per tool; a company can set or lock them

- **Status:** approved decision · 2026-12-04
- **Kind:** approver decision, made on the first composer access mockup and amended on the "Banneret"
  settings popover mockup (UI-03 reviews). Wording to be confirmed on the pull request that records it.
- **Date:** 2026-12-04
- **Supersedes:** none
- **Superseded by:** none

## Context

Every built-in Hub write waits for an exact-call approval, and [SAFE-02](SAFE-02-safety-limits-vs-policy.md)
lists that hold as a safety limit only a company may loosen. A person who gives an agent Full access to code
still got a card for each relay write.

## Decision

- A composer chip, **Banneret**, opens the thread's settings. Its **Relay** row sets the thread to **Ask
  first** (the default) or **Allow**. Its **Tools** rows set each write tool to **Auto**, **Ask** or **Off**.
- A tool row that is not set on its own follows Relay: Ask first means Ask, Allow means Auto.
- **Auto** (or Allow) skips the card. It has the same limits on every row:
  - It applies only in turns the person started, including turns started by the person's own agent threads.
  - Delegated and linked threads never inherit it from a default.
  - Sensitive tools always ask. Plugin tools offer Ask and Off only.
  - A company can set or lock any row.
- These always ask: sensitive tools, review threads, and turns started by another person or by an agent
  acting for another person.
- **Off** refuses the call.
- A value is decided in this order: company lock, this thread, the person's default (Settings → Banneret),
  the company default, then the built-in Ask first. An unknown or unreadable company policy means Ask.
- **Always allow** stays, for passing one tool while its row is on Ask.
- The approval card offers **Approve once** and a neutral **Deny** with an optional reason.

This is a person-level loosening of the exact-call approval rule, within what the company allows.

## Map pages that rely on this

- [Safety](../map/safety.md#banneret-settings)
