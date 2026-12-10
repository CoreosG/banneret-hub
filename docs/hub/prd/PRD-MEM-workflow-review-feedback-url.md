# PRD-MEM: Configurable target for workflow-review drafts

## Status

Approved PRD · 2026-12-01. Built in the Hub, the relay contract and the fake relay. The reference relay does not
publish `feedback.url` yet.

## Current behaviour

The draft's "open as issue" button opens the relay's `feedback.url`, or the fork's own GitHub issues page when
the relay publishes none [apps/web/src/banneret/workflowFeedback.logic.ts].

## Requirements

- R1. A `feedback.url` setting holds the address the button opens. Default: the product's own issues page.
- R2. An empty value hides the button.
- R3. The draft stays anonymous (no names, repositories, links or quotes), and the person submits it.

## Acceptance criteria

1. With `feedback.url` empty, the review shows Copy draft and no open-issue button.
2. With a company URL set, the button opens that URL with the title and body filled in.

## Mechanism vs default

A setting; the shipped default is the fork's issues page.

## Out of scope

Finding the company channel by id instead of the name `feedback` (not approved; listed in MEM gaps).

## Settled points

The setting is per relay, read from capabilities.

- Agent decision, pending review: the capabilities field is `feedback: {url}`, and a value that is not `https`
  hides the button.
- Agent decision, pending review: the button stays hidden until a company's capabilities are read, and reads
  "Open draft as an issue" for a company address.

## Open points

None.

## Folds into

[map/memory.md](../map/memory.md).
