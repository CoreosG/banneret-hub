# ORCH-02: Company personas are relay state run by one holder at a time

**Status:** Approved decision · 2026-12-01

## Context

An earlier persona design ran a persona on whoever tagged it, kept its memory in a Git repository,
fixed five persona names and had one fixed role approve requests. The relay still holds code for it
(`internal/hub/personas`), wired with an empty catalogue. This decision treats personas as company-wide agents
with company instructions, with no policy built in.

## Decision

1. **A persona is a company-wide agent defined by an approved bundle** (instructions, skills, tools, settings).
2. **Its state lives on the relay:** bundle, settings, memory, report feed, queue and audit log. A session that
   runs it is disposable and is started from that state.
3. **One person holds its duty at a time.** The duty is released automatically when nobody is actually holding
   it (the holder's session stops) or the holder's usage runs out. Any number of permitted people may use it in personal mode at once.
4. **It acts only from the exact approved bundle and an allowed model.** The relay refuses persona actions
   otherwise.
5. **It has its own bot identity**, through the identity provider seam (a GitHub App on the shipped GitHub
   adapter). Every action records whoever was controlling it (the operator) and the requester. The operator is not
   necessarily responsible for the output, since anyone allowed can mention the persona. For personas this wins
   over the rule that writes use the person's own login.
6. **Mechanisms only.** Request rules, approval conditions, review rules and model lists are company
   configuration; the mechanism holds no value. Persona templates ship as optional examples people can just
   pick: they are part of the shipped default template pack, listed out of the box and presented as replaceable
   examples, and no persona exists until someone picks one. Company personas, their names and their policies
   are company configuration.
7. **Words:** "company persona", "assume", "persona holder", "persona reports".

## Boundaries

- Not covered: the request and approval card mechanics (SAFE, CHAT), memory layers (MEM), sandboxes (POOL).
- The relay's existing `internal/hub/personas` package is not this design and is not kept.

## Rejected options

- **One literally shared provider session.** Provider sessions are bound to an account and a machine.
- **Persona runs on the tagger's own login** (the earlier design). Replaced by a bot identity with dual attribution.
- **Persona memory as reviewed Git pull requests** (the earlier design). Replaced by proposed notes on the relay.
- **Fixed persona names and trust numbers in code.** They are company policy, and the product ships mechanisms.
- **A built-in "review must be clean" rule.** It would loop forever, because agents always find something.

## Sources

Code: relay `internal/hub/personas`, relay `cmd/hub/phase3.go:189-190`; contract `docs/banneret/relay-v1/openapi.yaml`.
