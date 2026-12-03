# Orchestrator thread header

## Status

Approved PRD · 2026-12-02. Mockup approved by the approver, 2026-12-02.

## Requirements

- Use the existing thread-title menu for Memory, Tool access, Wake settings, Pause new work and Stop all. Place machine actions in a separate group after thread actions. Keep the existing availability and permissions.
- Open Memory in a collapsible region above the conversation for designated orchestrator threads. Keep the storage notice, notes, preferences, reviews and conversation cards. Explain when notes will appear in an empty view. Return focus to the conversation when Memory closes.
- Open Tool access and per-agent Wake settings in focused dialogs. When the relay offers only a shared wake preference, open that preference in Chat settings. Omit Wake settings for Personal and relays without wake support. Return focus to the opener when a dialog closes.
- Pause new work holds new automatic work. Stop all asks before interrupting running turns on the thread's machine. Ask for a workspace first when needed. Use the machine banner for a matching action and scope. Keep a menu route when the banner covers a different scope or lacks the action.
- Show a Paused chip next to the title when automatic work is paused. The chip resumes work when permitted. Show a Tool access chip when any tool source is below its default level, Read and write. The chip opens Tool access.
- Keep the existing desktop and web menu interaction. Keep the timeline and composer available when the menu closes. Only the conversation and opened content scroll.

## Settled points

| Choice                                                                                      | Reason                                                                                                                 |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Agent decision. Show a Memory chip only while its panel is open. The chip closes the panel. | The menu already shows availability. The chip shows the current state and gives a direct way back to the conversation. |

## Acceptance

- In a Personal ordinary thread with no project and in a company orchestrator thread, the header has one title menu. Actions stay in that menu and the status chips stay beside the title without large gaps. Verify the header, menu and dialogs at all six viewport sizes, including 900 × 700 and device scale 2.
- An ordinary thread retains its available actions and has no Memory item. A designated orchestrator can open and close Memory. The empty and populated views are readable.
- Tool access loads and saves levels. Wake settings follows the relay's capability. Closing a dialog restores focus.
- Pause and Resume each take one step when the workspace is known. Cancel or Escape from Stop all leaves work running. Confirm sends a stop request for the intended machine. Waiting, unavailable and read-only states follow the underlying permissions and machine state.
