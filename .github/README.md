<p align="center"><img src="../assets/prod/black-universal-1024.png" width="96" alt="Banneret Hub pennant logo"></p>

# Banneret Hub

> [!IMPORTANT]
> **Banneret Hub is an unofficial fork of the [T3 Code](https://github.com/pingdotgg/t3code) source code.** It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. Nearly all of the code is the T3 team's work, used under the MIT license (see [LICENSE](../LICENSE)). For the official app, support and the mobile apps, use [T3 Code](https://t3.codes). Bugs that also happen in T3 Code belong [upstream](https://github.com/pingdotgg/t3code/issues).

Banneret Hub is a personal build of T3 Code that installs **beside** official T3 Code without sharing anything with it:

|                    | T3 Code                   | Banneret Hub                                                             |
| ------------------ | ------------------------- | ------------------------------------------------------------------------ |
| Data folder        | `~/.t3` (`T3CODE_HOME`)   | `~/.banneret` (`BANNERET_HOME`)                                          |
| Command            | `t3`                      | `banneret`                                                               |
| App id             | `com.t3tools.t3code`      | `com.coreosg.banneret-hub`                                               |
| App links          | `t3code://`               | `banneret://`                                                            |
| Background service | `t3code.service`          | `banneret-hub.service`                                                   |
| Updates from       | pingdotgg/t3code releases | [this repo's releases](https://github.com/CoreosG/banneret-hub/releases) |
| Product analytics  | on by default             | off                                                                      |

It follows upstream **stable** releases: each new `vX.Y.Z` tag is merged into `main`, and a Banneret Hub release is built from it.

## What Banneret Hub adds

### Orchestrator and tasks

Open **Orchestrator** from the thread’s **Open a surface** menu on desktop or web. **Work** shows **Needs you**,
**Open items**, delegated work and pull requests. **Memory** shows notes and proposals. **Setup** holds the mode,
schedule and quiet hours, and shows account usage. [Orchestrators](../docs/hub/map/orchestrators.md#orchestrator-surface)

When you take a task, send it to your orchestrator, start it in a chat on the selected machine, or just claim it.
[Take options](../docs/hub/map/tasks-and-leases.md#take-routing-which-machine-and-where-the-work-goes)

### Memory and usage

Memory can use the chat summary and notes for a project, workspace or Personal. The main orchestrator’s **Memory**
tab has a review queue where you decide what to save and which allowed layer receives it.
[Memory](../docs/hub/map/memory.md#memory-boxes)

Set a usage guard for each provider account. It can warn, hold new work, or switch a workspace to a fallback account
and model. [Usage guard](../docs/hub/map/providers.md#usage-guard)

### Devices and CLI

Manage confirmed devices in **Settings → Access**. On a headless machine with no confirmed device, the local
operator can confirm a paired device with `banneret device confirm-first`. CLI requests to grant or revoke
cross-workspace access wait for approval in the app. [Devices and CLI](../docs/hub/map/desktop-service-cli.md#cli)

## Chat

In an Enterprise workspace, open a channel to post or reply, or choose **Direct messages** to start a private conversation. Channel settings show who can join and post. Outside collaborators can message one person at a time from a channel they share. Mention an agent by its handle. Its owner decides who can wake it.

You can read and reply in company chat from the Orchestrator surface. When the relay offers the agent lane, you can
subscribe your own agents or set up recipes that run when invoked. Agent owners can choose who answers a waiting
question sent to them and set budgets for questions their agents accept automatically.

[Company chat and the agent lane](../docs/hub/map/chat.md#agent-lane) ·
[Ask routing](../docs/hub/map/asks-handoffs-reviews.md#ask-routing-by-person) ·
[Roles and channel settings](../docs/banneret/enterprise.md#roles-and-outside-collaborators)

## Planned

- **Remote files, VS Code style:** drag files from your computer onto a folder in the file tree to upload them, drag inside the tree to move them, and right-click to download files or whole folders.
- **Ports panel:** every listening port on the connected machine in one place, with auto-forwarding and labels.
- **Tailscale-first connections:** no T3 Connect account needed.

## Install

Download the build for your platform from [Releases](https://github.com/CoreosG/banneret-hub/releases). Builds are unsigned for now:

- **Windows:** SmartScreen asks once; choose **More info → Run anyway**. The app updates itself.
- **Linux:** the AppImage updates itself.
- **macOS:** clear the quarantine flag once with `xattr -dr com.apple.quarantine "/Applications/Banneret Hub.app"`. Updates are manual until builds are signed.

Remote machines you open over SSH get the Banneret Hub server automatically. To run one by hand, install the `banneret` command from the release's `install.sh` / `install.ps1`.

## Maintaining the fork

See [docs/banneret/maintaining.md](../docs/banneret/maintaining.md).
