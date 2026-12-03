# Banneret Hub privacy notice

Banneret Hub is an unofficial fork of the T3 Code source code and is not affiliated with T3 Tools,
Inc. T3 Tools' privacy policy does not apply to it.

- **No product analytics.** The shipped server disables analytics delivery, including anonymous feedback. Usage totals and dollar estimates remain available.
- **No hosted relay or account.** T3 Connect sign-in and relay are not configured; remote access is
  direct (LAN or Tailscale) between your own machines. See [mobile access and optional services](mobile.md) for source builds.
- **Your data stays on your machines.** Projects, threads and settings live in `~/.banneret` on the
  machine that runs the server.
- **A company relay, only if you join one.** A machine joined to a company's relay (an Enterprise
  workspace) sends that relay a heartbeat every 30 seconds: the machine's name, kind, hostname,
  operating system and version; for threads in that workspace's projects only, each session's
  state, branch, provider, model, times and a hash of the repository name; and how much of each
  usage window your own Claude and Codex logins have used. Never prompts, replies, code, thread
  titles or local paths. Colleagues see a shared session's state, provider and task. They see the machine name only when you share it.
  The Hub sends nothing about what you do. Your presence and status line are values you set yourself. Solo projects send nothing, and a machine that has not joined, or has
  left, contacts no relay.
- **Third parties you choose.** Coding agents you connect (Codex, Claude Code, and others) send your
  prompts and code to their providers under those providers' terms.
- **Updates.** The app checks GitHub releases of `CoreosG/banneret-hub` for updates, which reveals
  your IP address to GitHub.

Operator-configured health sources can send alarm titles, details, links and timestamps to the
relay. Enrolled staff can read active alarms. Critical alarm notifications go to configured people
or, by default, founders. Alarm records and signing secrets stay out of GitHub. Opening a dashboard
contacts its configured HTTPS address in the system browser.

The Hub never records or shows human activity times or last-seen status. It shows agent session state and machine connectivity. Today keeps its previous visit boundary only on this device, per workspace. The relay filters shipped work using that timestamp and never stores it.

When Enterprise chat is enabled, posted messages and agent handle names leave the machine. A tool call can post thread content. The relay stores chat in plaintext. The operator and anyone with a backup and its key can read channels and DMs. Each person's read position is private and has no timestamp, and so are the chats they pinned and their order. Agents may read their owner's DMs with people only after the owner opts in. Every participant sees which owners have opted in.

The Hub checks the serialized body immediately before sending a chat write, including on retry.
If the relay's secret policy is pending or changes while the write is in flight, the Hub refuses
the next send. A matching chat or memory write is refused before a Hub approval card appears. Other Hub
approval cards mask matches in their displayed arguments. Tool activity and provider event logs mask
matches before storage. Deleting a thread removes its provider event files and their rotated copies.
When the server starts, it also removes per-thread provider logs whose filenames cannot be matched
to an existing thread. After the server reports ready, a background job scrubs the remaining per-thread files and
rotations. It resumes after interruption and skips files with a matching policy version and file
identity. A change to the company patterns queues another pass. Global provider
logs are masked when written and expire under log retention.

Message search applies the same read permissions as opening the conversation. Confirming Post to an issue copies the selected message to the issue under your own tracker login. People with access to that issue can read the comment.
