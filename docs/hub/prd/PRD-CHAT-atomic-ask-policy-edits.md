# PRD-CHAT: Atomic ask policy edits

## Status

Agent decision. Folds into the [safety map](../map/safety.md).

## Requirements

1. A settings save will change only the limits, default, or source and kinds the person edits.
2. The relay will apply the change atomically to the caller's current settings.
3. The Hub will enable preference edits when the relay advertises either `pauseResource: true` or
   `agent_ask_policy_patch`. Ask policy edits, including mixed requests, will require
   `agent_ask_policy_patch`.

## Agent decision

Use a capability-gated settings PATCH with an explicit ask policy edit. Its preference fields use the same
shape as the personal pause work. This lets two machines save unrelated changes without asking either person
to reload. The Hub will use the PATCH for wake defaults and DM access too, since the whole-settings write for
those controls also carries a policy snapshot.

## Acceptance criteria

1. A machine removes a rule. Another machine saves a token limit from an earlier read. The rule stays removed.
2. A machine saves a limit. Another machine adds or removes a rule from an earlier read. The limit stays saved.
3. A relay without scoped editing can still return settings for display. The Hub sends no whole-settings write.
4. For opposing edits to the same source and kind, add then remove leaves the kind absent.
   Remove then add leaves one copy. Both orders preserve other kinds for the source.
