# PRD-MEM: Configurable target for workflow-review drafts

## Status

Pending approval. Not built.

## Current behaviour

The draft's "open as issue" button always opens the fork's own GitHub issues page and cannot be hidden
[apps/web/src/banneret/WorkflowReview.tsx:180-190].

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

## Open points

Whether the setting is per relay or per machine; agent decision, pending approval: per relay, read from capabilities.

## Folds into

[map/memory.md](../map/memory.md).
