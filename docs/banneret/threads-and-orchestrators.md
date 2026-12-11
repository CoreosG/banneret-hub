# Threads and orchestrators

What Banneret Hub adds to a thread's menu, beyond T3's own items.

## Move a thread

Open the thread menu and choose **Move to…**, press Ctrl+Alt+M (⌘⌥M on a Mac), or pick **Move thread to…** in
the command palette. One searchable list shows every workspace and project on the thread's machine. Type to filter,
use the arrow keys, and press Enter: the thread moves at once, and the toast's **Undo** moves it back. A row says
when the move makes a copy or ends an orchestrator role, and a workspace or project the thread cannot move to says
why.

A move on the same machine never changes the folder a thread works in, so the agent's own memory of that
folder carries over. Moving into **No project**, in this workspace or another, keeps the thread's folder,
including one from T3 Code's or an earlier install's No project, and never makes a new folder or a project for
it. The first move into **No project** on a machine that has none makes it, as a new No project chat does. To put
a thread into a project of another workspace, pick that project.

A project set to start new threads in a new worktree gets one for the moved thread too, and its setup script runs
there, as for a new thread. If the script fails, the thread stays moved and its setup card says so. The script
runs only when you move the thread yourself, not when an agent does or when the thread arrives from another
machine.

When you choose a project with a different folder and the thread has a worktree or files in its own folder, Enter
reads **Copy here**. The copy starts from the conversation and the original stays where it is.

## Thread groups and workspaces

With **Settings → Labs → Thread groups** on, a group stays inside one workspace. **Add to group** lists only the
active workspace's groups, and a thread you move or copy to another workspace leaves its group. An agent in a
company workspace does not group threads on a linked machine.

## Moving a thread to another machine

A thread in a repository with a remote goes to the project there with that repository. A thread in a local
repository with no remote asks you where: any project on the other machine, its **No project**, or **New project on
`<machine>`**. Type in the list to filter it by name or folder. A new project starts with your project's name, which
you can change, and is made in the other machine's folder for new projects. It needs a full-access link, and company
and Solo threads are not offered it. If that machine also has T3 Code's old No project folder, only the real **No
project** is listed.

A thread in Default or a Solo workspace is yours: it moves to any project on your other machine that is not a
company's, or into its **No project**, even when one of the machines has joined a company.

A company's thread moves only into that company's project, or into **No project** on a machine that has joined the
company, from a machine the company lists. If a move says a company claims the folder the thread comes from, open
Banneret Hub on the sending machine so its workspaces catch up, then move the thread again.

A thread that an earlier version brought here without a workspace is listed in the workspace menu as "Moved here or
lost its workspace". Choose **Assign…** there to give it one. The dialog shows any message the other machine wrote
to start it, with a **Continue** button that sends it as that machine's text, so the agent asks before acting as
usual.

## Thread titles

A No project thread's folder is named after its first message, so its title is written in an empty, plainly named
folder instead. Every generated title, in or out of a project, then drops words the title model copied from where it
ran: the folder's name, a No project folder's date and id, the names of the folders the Hub and its providers run
title models in, and hex ids. A word from the conversation is always kept, except a leading "workspace:", or a
leading "No project:" on a No project thread's title, that you did not write that way. If nothing is left, the
thread keeps the title it has.

## Delete a No project thread, or move it out

T3 leaves a deleted No project thread's folder on disk, and a thread moved from No project into a project leaves
its old folder behind too. Banneret Hub removes it when the folder is empty or holds
only files the Hub wrote there itself (a setup script's leftover `.t3-setup-*.nu` file). A folder with any other
file stays, and so does a folder another thread still works in, a folder that is a link, or one a project now owns.
Only the thread's own folder directly in the machine's scratch folder is ever removed. If cleanup fails, the thread
is still deleted or moved and the folder stays. Installed packages (`node_modules`) let a thread move, but the folder
that holds them stays.

When the Hub starts, it also removes empty No project folders, older than an hour, that no thread works in. These
are left over from deletes before this cleanup existed.

## Orchestrators

Each person has one main orchestrator for Default and one for each company they have joined. Choose **Orchestrator**
in a thread's menu to make the thread your main orchestrator for a workspace, to use it as its project's
orchestrator, or to retire, replace or demote one. Replacing asks whether to settle the old thread or keep both.

The first time you open **Orchestrator** (or **Set up orchestrator** after you said not now) in the sidebar, a
card asks you to set it up: the model, who can wake it (in a company), its tool access and Banneret memory for the
machine. Nothing is made until you press **Create my main orchestrator** or pick **Use an existing thread**; **Not
now** and **I don't want one** are answers too, and Escape changes nothing. **Orchestrator setup…** in the main
orchestrator's menu reopens the card with its current values. Default has the same card and row, without the wake
setting. Mobile does not have the card. Once set, the row stays at the top of the sidebar with the thread's
status (Working, Waiting or Needs you) and its title in the tooltip; the thread list below leaves that thread out.

In an orchestrator thread, the right panel's **+** menu has an **Orchestrator** entry (shortcut R). It opens one tab with
Work, Memory and Setup. Work lists what needs you (each row has only **Open**, which goes to the message, question,
approval or review itself), the orchestrator's open items, the agents and chats it started with their status, its
project orchestrators and their pull requests. Sections with nothing in them are hidden. The sidebar's **Needs you**
opens this tab on Work. A project orchestrator wears the orchestrator mark with a folder badge in the project's colour.
In a company workspace that offers chat, Work also lists your channels and direct messages: open one to read it and reply without leaving the orchestrator, in a thread too (channel settings open on the Chats page). A mention in a thread opens that thread with the message outlined. **Company chat** is also its own entry in the **+** menu (shortcut C). Neither exists in Default. The tab and folded sections are remembered for each person on this device. Memory and Setup show nothing yet.

T3's automatic settlement never settles a thread that holds an orchestrator role. Archiving or settling it by hand
ends the role.

## Reach other workspaces

Cross-workspace grants apply only where a company workspace policy turns them on. Without one, a Full access link
needs no grant and Settings shows no **Cross-workspace access** section.

An agent works in its own workspace. To let one thread reach threads in every workspace on a machine, ask on that
machine: `t3 thread cross-workspace grant <thread>`. The command only asks and prints "Waiting for confirmation in the
app": a person confirms or declines it in **Settings → Environments → Cross-workspace access**, under **Waiting for
you**. An unanswered request expires after 24 hours. For a thread on a linked environment, add the environment:
`t3 thread cross-workspace grant --from <environment id> <thread>`. The grant belongs to that environment's link
to this machine. If it has several links here, the command lists them: pick one with `--link <link id>`. `revoke`
asks with the same arguments, and `t3 thread cross-workspace list` shows every grant and the live links in two groups:
**incoming** links, which are environments that link to this machine (a grant goes on one of these), and **outgoing**
links, which are this machine's own links to others (a grant never goes on these). No agent tool grants access.

**Settings → Environments → Cross-workspace access** lists the linked threads that hold a grant here, with the link
they call through, and **Revoke**. On mobile the same list is on the environment's settings screen. A thread with no
known title shows by its ID. A grant stops showing once its link is revoked or expires. It is removed once the link is
revoked, or a week after it expires.

A thread on a linked environment reaches only the threads its own link started here, whatever the link's access.
To let it read, message, wait on, interrupt or change another thread here by ID, grant it; without a grant the
thread reads as not found. The server logs each such call as `Granted cross-workspace access` or `Denied
cross-workspace access`.

Grants for linked threads made before this release do not carry over, and linking an environment again starts a new
link that needs its own grant. Grant again with `t3 thread cross-workspace grant --from <environment id> <thread>`;
a link made before this release is not found by `--from`, so use `--link <link id>` from
the incoming links in `t3 thread cross-workspace list`. An environment records itself on the link it makes _to_ this
machine, so to record one, link from that environment to this one with a pairing code made here; linking from this
machine to it records nothing here.
