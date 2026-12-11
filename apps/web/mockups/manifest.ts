// Every mockup screen and its states: the one list the fixture route, the capture script and the
// review page read. Plain data, so Node can import it. `what` and `recommendation` are the first
// mockup round's text.

export interface MockupScreen {
  readonly id: string;
  readonly title: string;
  readonly what: string;
  readonly recommendation: string;
  readonly states: ReadonlyArray<readonly [id: string, label: string]>;
  /** What the first round listed as not built yet. */
  readonly gaps?: string;
  /** States also captured at 900×700, for the densest screens. */
  readonly narrow?: ReadonlyArray<string>;
}

export const MOCKUP_SCREENS: ReadonlyArray<MockupScreen> = [
  {
    id: "01-company-pause",
    title: "Pause agents for the company",
    what: "An admin holds everyone's automatic work (scheduled tasks, mentions, asks, hand-offs) from Settings → Banneret, and resumes it there. Turns a person starts by hand always run. Members see that it is paused and get no control.",
    recommendation:
      "A button with a confirm step rather than a switch, because one click changes every member's agents. The control sits in its own “Company” group above the personal features.",
    states: [
      ["admin", "Admin"],
      ["confirm", "Confirm"],
      ["paused", "Paused"],
      ["member", "Member, running (no control)"],
      ["memberPaused", "Member, paused"],
      ["unsupported", "Server too old"],
      ["error", "Change failed"],
    ],
  },
  {
    id: "02-restart-impact",
    title: "What a restart will stop",
    what: "Before “Update everything” or a reinstall restarts machines, the existing dialog says what each one will stop: replies in progress, terminal commands and other processes, and in how many threads. Jobs that survive a restart are named as kept. With nothing running, the dialog is unchanged.",
    recommendation:
      "Add one line under each machine row instead of a second dialog. When anything would stop, focus starts on Cancel and the confirm button says “Stop work and update”.",
    states: [
      ["running", "Work running"],
      ["checking", "Counting"],
      ["unreachable", "Count unavailable"],
      ["idle", "Nothing running"],
      ["reinstall", "Desktop reinstall"],
      ["cancelled", "Cancelled"],
    ],
    gaps: "Restart counts need server work. (Since then the server side merged, #648; no dialog reads it yet.)",
    narrow: ["running"],
  },
  {
    id: "03-move-follow-ups",
    title: "Move follow-ups",
    what: "What happens around a move to another machine: your Personal orchestrator keeps its role, a sleeping machine can be woken from its row, the old copy is hidden, and scheduled tasks that sent to the moved thread pause and offer “Recreate on” the new machine. It starts from the approved move picker.",
    recommendation:
      "Hide the old copy from the sidebar and offer “Show old copy” in the toast and in search, rather than deleting it. Recreate tasks one at a time, so each can be skipped.",
    states: [
      ["picker", "Move picker"],
      ["machines", "Choose machine"],
      ["offline", "Machine asleep"],
      ["waking", "Waking"],
      ["wakeFailed", "Wake failed"],
      ["moved", "Moved: copy hidden"],
      ["oldCopy", "Old copy"],
      ["needs", "Needs you"],
      ["recreateFailed", "Recreate failed"],
      ["needsEmpty", "Nothing to do"],
    ],
    gaps: "There is no wake command yet; the one shown is a sample.",
    narrow: ["wakeFailed"],
  },
  {
    id: "04-project-orchestrator-offer",
    title: "Project orchestrator offer",
    what: "When a project gets busy, your main orchestrator offers it one of its own. The card sits in that chat with four choices. Only your click sets it up. Once answered, the card shrinks to one line.",
    recommendation:
      "“Create one” is the only filled button; “Not now” and “Never for this project” are quiet. “Never” is undone from the project's thread menu. “Use an existing chat” is hidden when the project has no chats.",
    states: [
      ["offer", "Offer"],
      ["pick", "Pick a chat"],
      ["noChats", "No chats to pick"],
      ["done", "Set up"],
      ["notNow", "Not now"],
      ["never", "Never"],
      ["menu", "Turn offers back on"],
      ["error", "Failed"],
      ["none", "No offer yet"],
    ],
    narrow: ["offer"],
  },
  {
    id: "05-team-machine-setup",
    title: "Team: machine setup",
    what: "A third view on Team shows, for each company machine, whether its company skills are in sync, drifted or off, and which version it has. It reads what machines already report. It changes nothing.",
    recommendation:
      "Three states only (In sync, Drift, Off), with “updating” and “behind” as a second line. Show a short 7-character version so two machines can be compared; the full value stays in the tooltip.",
    states: [
      ["normal", "All good"],
      ["drift", "Drift"],
      ["off", "All off"],
      ["unavailable", "Not offered yet"],
      ["error", "Couldn't load"],
    ],
    gaps: "The relay doesn't send the skills version yet.",
  },
  {
    id: "06-company-skills",
    title: "Company skills on this machine",
    what: "A person turns on, for one machine, installing the company's skills into Claude Code, Codex and Cursor. They preview first. A skill they edited is never overwritten: a drift card lets them take the latest (their file is backed up) or keep theirs. Turning it off puts back what was there before.",
    recommendation:
      "Put it in Settings → Agent setup sync, where the app already previews and writes agent files. “Keep mine” closes the card and leaves a small “Keeping yours” mark with a way back.",
    states: [
      ["off", "Off"],
      ["preview", "Preview"],
      ["stale", "Preview out of date"],
      ["on", "On, up to date"],
      ["waiting", "Waiting for turns"],
      ["drift", "Drift"],
      ["kept", "Kept mine"],
      ["turnOff", "Turn off"],
      ["badDownload", "Download refused"],
      ["unavailable", "Not offered yet"],
    ],
    narrow: ["preview"],
  },
  {
    id: "07-memory-import",
    title: "Memory and your agents' own files",
    what: "On the Memory page: a switch that stops sending a note to an agent that already has it in its own files, labels showing where else a note lives, “Send anyway” per agent, importing notes from a file with a preview, and a notice when an imported note's source changes. The app only reads those files.",
    recommendation:
      "Keep the switch off by default and place it at the top of the Memory page, beside the notes it affects. Show the changed-source notice on the note itself, not in a separate list.",
    states: [
      ["off", "Matching off"],
      ["on", "Matching on"],
      ["sentAnyway", "Send anyway used"],
      ["choose", "Import: choose file"],
      ["preview", "Import: preview"],
      ["imported", "Imported"],
      ["changed", "Source changed"],
      ["missing", "Source gone"],
      ["secret", "File refused"],
      ["stale", "File changed during import"],
      ["empty", "No notes"],
    ],
    narrow: ["changed"],
  },
  {
    id: "08-git-copy-encryption",
    title: "Encrypt the Git memory copy",
    what: "Adds encryption controls to the Git memory copy: set up a recovery phrase, unlock on another machine, change the phrase, and plain states for when copying has stopped. It also fixes “Private Git repository” showing twice: the row keeps the name and the field is now “Repository address”.",
    recommendation:
      "Offer “Encrypt…” on the row itself and keep unencrypted as a clearly labelled choice. Ask “Is this repository private?” in an in-app dialog that names the address.",
    states: [
      ["empty", "Not set up"],
      ["askPrivate", "Is it private?"],
      ["plain", "Unencrypted"],
      ["setup", "Set up phrase"],
      ["setupReady", "Phrase saved"],
      ["encrypted", "Encrypted"],
      ["changeKey", "Change phrase"],
      ["changeKeyReady", "New phrase saved"],
      ["locked", "Locked here"],
      ["unlock", "Wrong phrase"],
      ["setupAgain", "Encryption missing"],
      ["altered", "File altered"],
      ["update", "Update needed"],
    ],
    narrow: ["setup"],
  },
  {
    id: "09-promote-notes",
    title: "Move notes about you to Personal",
    what: "Confirmed notes about you or how you like to work that sit in a company workspace are offered once, in your orchestrator's review, to move to Personal. Nothing moves unless you pick it.",
    recommendation:
      "Nothing is ticked at the start, because a note from a company workspace may belong to the company. “Keep them here” closes the card for good, and a move can be undone from the line it leaves.",
    states: [
      ["card", "Card"],
      ["picked", "Notes picked"],
      ["moved", "Moved"],
      ["partial", "Some failed"],
      ["kept", "Kept here"],
      ["none", "Nothing to move"],
    ],
  },
  {
    id: "10-instructions",
    title: "One instructions file for every agent",
    what: "A person can opt this computer into keeping their instructions in AGENTS.md, with the other agents' files pointing to it. They preview every change, apply, see the backups and undo. A file edited later is never overwritten. Off until switched on, on each computer.",
    recommendation:
      "One “Instructions” group in Settings → Memory, with the preview in a large dialog. Show the merge as three plain groups (For every agent, Only for Claude, Said twice) above the file changes.",
    states: [
      ["off", "Off"],
      ["preview", "Preview"],
      ["applied", "Applied"],
      ["inStep", "Kept in step"],
      ["project", "Project applied"],
      ["projectTracked", "Project: tracked files"],
      ["undo", "Confirm undo"],
      ["undone", "Undone"],
      ["edited", "File edited"],
      ["reference", "Reference only"],
      ["failed", "Apply failed"],
    ],
    gaps: "This screen comes from the PRD only.",
    narrow: ["preview", "projectTracked"],
  },
  {
    id: "11-machine-policy",
    title: "Company policy: outdated or refused",
    what: "Companies can send machines a signed policy. A machine that hasn't picked up the latest one is marked in the Machines list. A policy that fails the signature check turns company features off on that machine, and the app says why.",
    recommendation:
      "One badge on the machine's row, nothing when all is well. For a refusal on this computer, also say it at the top of company pages. No “Check now” button: there is no such action in the server today.",
    states: [
      ["current", "All current"],
      ["otherOutdated", "Another machine outdated"],
      ["thisOutdated", "This computer outdated"],
      ["refusedSig", "Refused: signature"],
      ["refusedNew", "Refused: app too old"],
      ["refusedOld", "Refused: older policy"],
      ["banner", "Refused: company page"],
    ],
  },
  {
    id: "12-seat-removal",
    title: "Remove a seat",
    what: "On “Offer a machine”, an admin previews what removing a seat will do, then gets the command to run on the shared machine. Removal ends its sandboxes, locks its login and takes its machine out of the company. Deleting its files is a separate choice.",
    recommendation:
      "The app shows the preview and the command; it doesn't run it. Removal needs administrator rights on that machine, and no remote action for it exists today (the page already works this way with “Show admin command”).",
    states: [
      ["list", "Seats"],
      ["preview", "Preview"],
      ["previewDelete", "Preview + delete files"],
      ["command", "Apply: command"],
      ["commandDelete", "Command + delete files"],
      ["waiting", "Waiting for the machine"],
      ["done", "Removed"],
      ["stopped", "Stopped part way"],
      ["revoke", "Couldn't leave company"],
      ["empty", "No seats"],
    ],
    gaps: "Seat removal has no app call yet.",
    narrow: ["preview"],
  },
  {
    id: "14-plugin-warning",
    title: "Solo plugins: version warning",
    what: "In a Solo workspace's plugin list, a plugin built for a version that is being retired says so, with the last date it works. A plugin whose version is no longer accepted stays listed, marked as not used, so it can be removed.",
    recommendation:
      "A short badge (“Update needed” or “Not used”) plus one plain sentence under the plugin. The server's own sentence says “contract version”; put it in the tooltip and show plain words on screen.",
    states: [
      ["warning", "Being retired"],
      ["refused", "No longer accepted"],
      ["normal", "All current"],
      ["empty", "No plugins"],
      ["addError", "Add refused"],
    ],
  },
  {
    id: "15-needs-you-strip",
    title: "Needs you, at the top of an orchestrator chat",
    what: "Every orchestrator chat keeps its open items in a strip above the messages: one row each with the question, one line of the briefing, the thread it came from and its age. A row opens into the same card as in the side panel, with lettered options, a note of your own and Dismiss. A count in the thread header opens and closes the strip. With nothing waiting, neither shows.",
    recommendation:
      "The strip starts open with its rows closed, remembers being folded for that chat, and scrolls inside its own height so the messages and composer stay put. Picking an option is one click; Answer sends it.",
    states: [
      ["rows", "Rows"],
      ["card", "Card open"],
      ["note", "Add note"],
      ["approve", "Approval"],
      ["folded", "Folded"],
      ["many", "Many items"],
      ["empty", "Nothing waiting"],
    ],
    gaps: "No “Urgent” badge: an open item carries no blocking or priority signal. No “suggested by” on an option: the briefing doesn't record which model or thread suggested it.",
    narrow: ["card", "many"],
  },
];
