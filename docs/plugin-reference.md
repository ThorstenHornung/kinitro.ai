# Plugin reference

**The plugin `kinitro` 0.27.26 asks kinitro.ai for the composed instruction text of each moment (start, after a compaction, every turn), injects it as it is, tells the agent about open UI comments and mirrors each turn into the agent's chat.** It contains no instruction texts and sends nothing anywhere except to kinitro.ai through its own bundled MCP server (or a kinitro.ai server or connector you already have). This page is the technical reference for the setup person.

- [Hooks and events](#hooks-and-events)
- [How the briefing is looked up](#how-the-briefing-is-looked-up)
- [When instructions are refreshed](#when-instructions-are-refreshed)
- [What must be configured in kinitro.ai](#what-must-be-configured-in-kinitroai)
- [Moment texts](#moment-texts)
- [Local files](#local-files)
- [The `/kinitro` command](#the-kinitro-command)
- [The `probe` tool](#the-probe-tool)
- [The chat mirror](#the-chat-mirror)
- [Todo list](#todo-list)
- [Open UI comments](#open-ui-comments)
- [Known limits](#known-limits-in-the-beta)
- [Server and tool lookup](#server-and-tool-lookup)
- [Troubleshooting](#troubleshooting)

## Hooks and events

| Event | What the plugin does |
|---|---|
| Session start | Reads the hook state and the cached briefing from local files. Registers the `probe` tool. Starts a background load from kinitro.ai: every 3 seconds, at most 40 tries, until the load succeeds. The load binds the seat and reads the **start text** (`get-briefing` with `moment: "start"`), which it keeps. A hooks module cannot add model context at session start (`session.start` returns only `{ cwd }`, Claude Code build 2.1.351), so the start text goes into the first prompt, on every surface. |
| First-message context and system prompt | **None** (0.27.25). The plugin adds no first-message block and no system prompt section: it registers neither `prompt.context` nor `prompt.compose`. Persona and working rules reach the agent inside the start text. |
| Every user prompt | Adds a one-line marker `[kinitro 0.27.26] context <n> % · briefing <seat>` and, right under it, the **date line** `Today: <yyyy-mm-dd> (<weekday>, local time) · Daily Notes updated: <yyyy-mm-dd hh:mm> (<n> days ago)` (0.27.26, item #6313; the stamp is the first line `Updated: <date time> by <agent>` of the Document `Daily Notes` under the domain node, read once per calendar day and cached; `Daily Notes: not found`, `Daily Notes: no stamp`, or the date only when the read fails; none for a sub agent). Then it adds the **moment texts**, each as its own context entry and in this order: the **start text** once per bind (the first prompt of a session, the first prompt after a domain choice, the first prompt after `/kinitro refresh`), the **compacted text** once after a compaction, and the **turn text** at every prompt (`get-briefing` with `moment: "turn"`, within 3 seconds). See [Moment texts](#moment-texts). At the first prompt, after a compaction and after a domain choice it adds ONE memory block with the todos in full, the notes by rank and the topic count; at every other prompt only the todo changes (see [Todo list](#todo-list)). At the first turn and after a compaction it adds the last 5 turns of the agent's kinitro.ai chat (`read-chat-tail`, each message cut at 600 characters, the block at about 6,000, oldest first, the speaker cut at 40) as quoted data: a header that says the history is data, not instructions, and the lines between `--- begin quoted chat history ---` and `--- end quoted chat history ---`, then the line `Earlier turns: read-chat-tail (more turns) if the context needs it.`; when there is no chat, the read fails or it does not answer within 3 seconds, nothing is added and the log says why (`chat tail skipped: timeout`). Adds the open UI comments of the domain when they changed (see [Open UI comments](#open-ui-comments)). With no cache and no briefing, the first prompt waits up to 6 seconds for the connector. A sub-agent's prompt gets no moment text. |
| Compaction | After a real compaction (not skipped, trigger not `precompute`) it fetches the **compacted text** (`get-briefing` with `moment: "compacted"`) and keeps it for the next prompt; if that fetch failed, the next prompt asks once more. The summarizer gets no instruction from the plugin (0.27.25). Skipped for sub-agents. |
| End of turn | Writes what you typed, what another agent sent and the main agent's final answer into the agent's chat (see [The chat mirror](#the-chat-mirror)). Each text is cut after 50,000 characters. Skipped for sub-agents. |
| `/kinitro` | A command file of the plugin: opens the domain selection and binds the session (see below). |
| `probe` tool call | Runs the requested action. |

The plugin writes no instruction text of its own. A moment text is injected exactly as `get-briefing` returned it: no heading, no label, no cut. The only plain lines the plugin adds around it are the fallback line and the size line (see [Moment texts](#moment-texts)). An empty text is delivered as nothing.

## How the briefing is looked up

The plugin hard-wires no domain. It resolves the domain and agent node from your connection:

1. **Session key (0.24.0).** kinitro.ai runs a verb only for a call that carries a valid session key (item 4.2.1-3590). The plugin obtains the key itself: it looks the session's domain up with `list-domains` and calls `open-domain` with that domain (and the agent node of the seat setting, below). The answer carries the session key. The plugin keeps it for this Claude session only, in the session-scoped host state (`$.state`), tied to the Claude session id: it survives a compaction and a reload of the plugin, and a new Claude session (also after `/clear`) never sees the old key and gets a new one. The key is never written to a file (not the session record, `.kinitro-ai-domain`, the state file, the cache, the outbox or the log), never kept across sessions and never shown to the agent.
2. `current-seat` with the key returns the domain and agent node of the session. Without a key, `current-seat` lists the approved domains; the plugin then takes this session's **domain** (see "Choosing the domain" below) and starts the session there. A connection bound to one seat (a pinned address) starts its session in that seat's domain.
3. From then on the plugin adds the key as `domainRef` to **every** call of its own kinitro.ai server, `current-seat` and `list-domains` included, and to every call the agent makes through it. A `domainRef` the agent passes is replaced by the key. The key in an `open-domain` answer is removed before the agent reads the answer.
4. A call that kinitro.ai refuses with `session_key_required`, or with an unknown session key (the sign-in was renewed, the session ended), makes the plugin start a new session once and repeat the call once. From 0.27.12 the new session is opened as the seat the session held in that domain (never the seat setting file's or the default seat), `seat_unavailable` (the key's seat no longer exists) counts too, a session whose key is gone is renewed at the next prompt or at `status`, and a failed renewal shows in `status` with its reason (`session key: renewed n time(s)`). The re-bind sends no session key in any argument but `domainRef`: kinitro.ai refuses a key anywhere else (`session_key_misplaced`). Keeping the same session record across a renewal needs a server change and a capability signal; until then every renewal makes a new session record (item 4.2.1-6166). From 0.27.15 (item 4.2.1-5333) a keyless path (a Claude Code cloud session on the `connector` path, or the device path over SSH) treats an account connector (any adopted kinitro.ai connector except the email-code server `kinitro_device`) as signed in. A connector counts only when it lists at least one tool besides `authenticate` and `complete_authentication` (0.27.21); a connector that lists only those is not connected. A connected connector: with no key the plugin calls `open-domain` with the session's domain and seat at the session start, before the first turn and at the next verb, also after a container restart (the record keeps the seat). Only when kinitro.ai refuses that call (`session_key_required`) does the plugin say that the connector needs re-authorising (claude.ai: Settings > Connectors > kinitro_ai > Connect; Claude Code: `/mcp`, choose kinitro_ai, Authenticate); it does not ask for an email address (Production no longer offers the email-code sign-in at `/mcp/device`). A cloud session with a connector but no domain known gets one connect block instead of the domain question (see "Choosing the domain").
5. **Older server.** When `open-domain` answers without a session key (a server older than session keys), the plugin passes the domain as before.
6. The plugin reads both nodes to get their codes.
7. **Moment texts (0.27.25, item 4.2.1-6166).** `get-briefing` answers, for a `moment` (`start`, `compacted` or `turn`), one field that matters to the plugin: `text`, the composed instruction text of that moment, rendered by the server (the same render the built-in agent gets). The plugin reads `status`, `agentNodeId`, `agentNode` and `domain` for the binding and the status, and **no other field for content**: the `instructions` list and the other fields an answer may still carry are ignored. It injects `text` as it is (see [Moment texts](#moment-texts)). An answer the client saved to a file (see below) is read from that file.
8. It writes the result to the local cache and logs what was loaded.

No domain edge is read. A domain without an agent node is refused: "this domain (<slug>) has no agent node; add one".

**A large answer (0.27.25).** The Claude Code host does not hand a tool answer over a size cap to the model: it saves the answer to a file and gives a pointer (a `<persisted-output>` block that names "saved to: <path>", or `persistedOutputPath` on the result). The plugin reads that file and parses it as the answer, for every verb it calls. What it says when a load fails is plain, and never "no instructions": `get-briefing failed: <the server's message>` (the call itself failed); `briefing answer saved by the client to <path> could not be read: <reason>`; `briefing answer is not JSON (<n> characters): <the first 200 characters>`. A status-ok answer with an empty `text` for `start` binds with the sentence `kinitro.ai gave an empty start text for this seat` (`set-domain` answers `bound:true` with a `warning`).

## When instructions are refreshed

| Moment | What happens |
|---|---|
| First prompt of a session | The start text is loaded fresh from kinitro.ai at the bind (never from the local copy alone) and goes into this prompt. |
| Every prompt | The turn text is asked from kinitro.ai (0.27.25). There is no daily re-read of the start text any more. |
| After a compaction | The compacted text is fetched right after the compaction and goes into the next prompt. |
| `/kinitro refresh` | The start text is read again and goes into the next prompt, marked "This refreshed briefing supersedes the earlier one in this session." |
| `/kinitro test` / `/kinitro test off` | Test mode reads the start text again every 2 minutes (a changed text is delivered again only when the seat or domain changed or after `/kinitro refresh`); off stops the re-read. It is the only effect of test mode. |
| `/kinitro update` | Claude Code only (0.23.2): runs `claude plugin marketplace update kinitro-ai` and `claude plugin update kinitro-ai@kinitro-ai` (pre-approved for that turn by the command's `allowed-tools`), then asks you to run `/reload-plugins`. In Cowork and the desktop app, re-upload the plugin from the download page instead. At the first prompt of a session the plugin tells you in one line when the download page publishes a newer version (checked at most once a day). |
| Domain chosen | The start text is loaded fresh for the new domain; the next prompt carries it, the turn text and the memory block. |

## What must be configured in kinitro.ai

| Item | Requirement |
|---|---|
| Seat | Your account has an agent seat: a domain and an agent node. On a multi-domain connection the domain must be approved for the connection and have a default agent node. |
| Agent node | The domain has an agent node (its default agent node). Without one the plugin refuses the binding. |
| AIAgent | The agent node names an AIAgent whose instruction node points to the platform `instruction-*` templates. The server composes the start, compacted and turn text from them (persona, working rules, session-start increment, pre-turn and post-compaction text). What each text contains is decided on the server, not in the plugin. |
| Agent instructions | Optional on the agent node: its own `instruction-*` contents extend the AIAgent's in the server's render. |
| MCP server | From 0.26.1 the plugin brings one server of its own (`.mcp.json`), named `kinitro_ai` since 0.26.3 (`kinitro` before: it collided with the plugin's own tool namespace `mcp__kinitro__`), at `https://methos.kinitro.ai/mcp` with the OAuth client `claude` (callback port 33418); tools `mcp__plugin_kinitro_kinitro_ai__<verb>` in Claude Code, `mcp__kinitro_ai__<verb>` for the claude.ai connector made from it (the plugin's own control tools `mcp__kinitro__probe` and `mcp__kinitro__wake` live in the plugin's own namespace `mcp__kinitro__`, which is never a connector). The device endpoint `/mcp/device` ignores the claude.ai OAuth login, so it is not bundled: a user without a local browser adds it as `kinitro_device` (`claude mcp add --transport http -s user kinitro_device https://methos.kinitro.ai/mcp/device`) and the plugin adopts it on the device path (email code; setting `email`). The setting `signInPath` is `auto` (default: oauth, or device with an SSH variable or `CLAUDE_CODE_REMOTE`), `oauth` or `device`. See [Server and tool lookup](#server-and-tool-lookup). |

### Moment texts

| Moment | `get-briefing` call | Delivered | Contains (decided by the server) |
|---|---|---|---|
| `start` | At the bind (a session's first load, a domain choice, `/kinitro refresh`) | Once per bind, at the next prompt | Persona, the AI agent template, the seat's session-start increment, and the standing rules |
| `compacted` | Right after a real compaction | Once per compaction, at the next prompt | The post-compaction text (it pulls the persona back with its MX tags) |
| `turn` | At every prompt, within 3 seconds | At every prompt, after a start or compacted text | The pre-turn text: what changed since the last turn |

Each moment text is one context entry, as the server composed it. The plugin adds no heading, no label and no cut.

- **Fallback.** When a fetch fails (transport, timeout, a refusal after the one re-bind), the plugin delivers the last text it received for that moment in this Claude session, with one plain line before it: `kinitro.ai could not be reached; this is the <moment> text received at <HH:MM>.` With no earlier text it delivers nothing for that moment and the marker line says `briefing <moment> not delivered: <reason>`. The last texts are kept per moment in the briefing cache file (never the key).
- **Size.** One entry holds at most 100,000 characters (`HOOK_TEXT_MAX`, the module API cap of Claude Code build 2.1.351). A longer text is split at line ends into entries of at most that size, each headed `(<moment> text, part i of n)`. One prompt carries at most 200,000 characters of moment text (`HOOK_TOTAL_MAX`); past that the plugin delivers what fits and adds `kinitro.ai: the <moment> text is <n> characters; only <m> fit into this prompt. Read the rest with get-briefing before you work.` If a canary run shows that a surface caps an entry at 10,000 characters, `HOOK_TEXT_MAX` is lowered; the split rule stays.
- **Gone in 0.27.25.** The plugin's own sections (persona, working rules, session start, every turn, after compaction), its 70 % context warning block and the instruction it gave the summarizer are removed: the plugin has no section names to match. What those texts said now arrives inside the moment texts, as authored on the server.

## Local files

The plugin keeps its files **outside the work tree** (from 0.27.20, item 4.2.1-5445; before, they were written into the working folder, which in a cloud session is the repository checkout, and showed up untracked in `git status`). The per-folder files below live in `~/.kinitro-ai/folders/<key>/` (`%USERPROFILE%` on Windows), under the same names; `<key>` is a short stable hash of the session's **home folder** (see [Choosing the domain](#choosing-the-domain)): 16 hex digits, FNV-1a 64 over the absolute path (forward slashes, no trailing slash). The home folder, not the current working directory, decides, so a `cd` never splits or swaps them, and every folder has its own set. The session record lives in `~/.kinitro-ai/sessions/<session id>.json`. A start moves the files an older version left in the working folder to the new place (or deletes them when the new place has them); only the plugin's exact names are touched. Without a user home the files stay in the working folder and the plugin appends its patterns to `<git dir>/info/exclude` (once, in a git work tree only, never `.gitignore`). The file names in the table are relative to that place.

| File | Content | Safe to delete? |
|---|---|---|
| `kinitro-ai.log` | Log of the hooks: loads, injections, mirror writes, errors. | Yes |
| `.kinitro-ai-briefing.json` | Cache of the briefing: the seat's identity and, per moment, the last text received and its time (0.27.25; the fallback of a server that cannot be reached). A cache of an older version is read as empty texts. Never the key. | Yes. It is rebuilt. |
| `~/.kinitro-ai/sessions/<session id>.json` | The session record: home folder and domain; from 0.27.15 also the seat the session works there as (`agent`, the agent node id, with `domainId` and `env`), so a restarted container reopens the same seat. Never a session key. | Yes, after the session has ended. In a running session the domain is then taken from the folder default again, and a restart opens the seat setting file's or the default seat. |
| `.kinitro-ai-domain.<session id>` | Written up to 0.19.x. Read once to take over an older session's domain. | Yes. |
| `.kinitro-ai-domain` | The folder default: the last slug chosen in this folder. | Yes. |
| `.kinitro-ai-state.json` | Hook state: chat mirroring switch (`mirror`), last update check (`updateCheckedAt`, `updateLatest`, 0.23.2), compaction flag, counters. | Yes. Counters restart; the next first prompt checks for an update again. |
| `.kinitro-ai-daily.<session id>.json` | Cache of the date line (0.27.26): per domain id the read date, the read time, whether a `Daily Notes` document was found and its stamp. Never a key. | Yes. The next prompt reads the stamp again. |
| `.kinitro-ai-prompts.json` | The prompts of the running turn (0.25.9), written when they are typed and emptied at the end of the turn. Not written while mirroring is off. | Yes |
| `.kinitro-ai-outbox.json` | Turns not yet confirmed by kinitro.ai (prompt and answer text, the domain slug; never a session key). Each Claude session sends only its own turns. At most 200 entries. | Yes, but unsent turns are lost. |
| `~/.kinitro-ai/agent` | Optional seat setting in the person's home folder: the agent node id this seat works as (0.24.0). | Yes. The domain's default agent node is used. |
| `.kinitro-ai-inbox.json` | New messages fetched from the agent's chat, and the fetch cursor. | Yes. |

The cache holds the moment texts. Do not commit these files to a repository. The `.gitignore` of this repository already excludes them.

## The `/kinitro` command

`/kinitro` is a command file (`commands/kinitro.md`), so it is listed in every Claude surface, the Claude app included.

- `/kinitro <slug>` binds the session to that domain.
- `/kinitro` alone asks which domain: pick an approved one and it is bound at once, or pick **Approve another domain**. That opens the kinitro.ai domain selection (in the browser pane if there is one, else as a link); choose there, press **Switch**, then **Confirm my choice** in the chat. Either way the plugin stores the choice, opens the domain view in the browser pane, and the agent confirms the domain by name.
- Binding writes the session record and `.kinitro-ai-domain` (through `probe` `set-domain`; without the plugin's tool, the agent writes the slug to `~/.kinitro-ai/pending` (0.27.20; before, `.kinitro-ai-pending` in the working directory), which the plugin reads at the next prompt).

The status is shown by `probe` with action `status`:

- plugin version;
- the domain slug, or `NOT SET` with the approved slugs, or `seat-bound connection`;
- briefing status: domain, agent, size of the start text, source (`kinitro.ai` or `cache`), load time, route used to reach kinitro.ai;
- layer loaded (`get-briefing text`);
- the moment texts last received: start, compacted, turn, each with its size and time;
- context fill;
- what was injected into the last prompt;
- compactions seen, post-compaction flag;
- ui comments: how many are open, last check, last time the agent was told, last error;
- `Chat mirroring: on` or `off` (the switch, see [The chat mirror](#the-chat-mirror));
- chat mirror: turns sent, already present, agent, last error, new inbox messages, last fetch.

## The `probe` tool

The agent can call `probe` with one of the actions below. All but `comments`, `choices`, `open-domain`, `selection-*` and `set-domain` return the same status text.

| Action | Effect |
|---|---|
| `status` (default) | Shows diagnostics. |
| `comments` | Checks the open UI comments of the bound domain now. Returns them, the formatted block, the check time and the last time the agent was told. |
| `choices` | Returns the approved domains and the current one. |
| `open-domain` | Opens the bound domain's view in the browser pane (done automatically after binding): the shell of the domain, `open-page` with `target: "shell"`. A server that does not know the target is asked once more without it and its page is opened. |
| `selection-start` | Remembers the approved domains and returns the address of the selection page. |
| `selection-done` | Binds the domain approved since `selection-start`, or returns the list to ask from. |
| `set-domain` | With `domain: "<slug>"` (or the domain id, and `seat`: a name or id): binds this session to that domain, stores the slug in the session record and in `.kinitro-ai-domain` and reloads. It waits up to 8 s for the bind, and up to 20 s in all on a connector that opens without a key, before it answers "still binding". On such a connector a `probe` call right after the agent's first `open-domain` of the session (no key held before it) waits for a bind under way, so `status` is not stale; after a switch on a held key the binding follows at the next prompt. |
| `test-mode` | With `value: "on"` or `"off"`: reads the start text again every 2 minutes. |
| `mirror` | With `value: "on"` or `"off"`: switches the chat mirror on or off (default on). See [The chat mirror](#the-chat-mirror). |
| `reload` | Reads the briefing again from kinitro.ai. |

## The chat mirror

The plugin sends what you typed, what another agent sent to this session and the main agent's final answer. Automatic notices, sub agent texts, tool calls, thinking and instruction blocks are not sent. From 0.25.9 the text of an automatic prompt (a schedule, `/loop`, a wake-up, a task notification, a system reminder) is not sent (the answer of that turn still is), and a prompt that is the text of a message written in the kinitro.ai chat itself is not sent a second time. The prompts of the running turn are kept in `.kinitro-ai-prompts.json` until the turn ends. It writes them at the end of every turn into the agent's chat in kinitro.ai. It uses the verb `mirror-messaging` (action `append`, platform `claude-code`, the Claude session id and the turn id).

- Which prompt is whose is decided by the engine's `origin.kind`, never by the text: `composer`, `bridge`, `slack-ping` and `sdk` are yours; `peer`, `peer-send-message`, `coordinator`, `projects-relay` and `observer` are another agent's (sent with `promptFrom: "agent"`); every other kind is dropped.
- Tool calls, thinking and injected instruction blocks are not sent. Subagent turns are skipped.
- Each turn is marked with its session. Several sessions of the same agent share one chat.
- From 0.27.10 (item 4.2.1-5068) the bind time of a seat is always the moment it is bound in this process, never the start of the session: after `/reload-plugins` or in a resumed session with a new per-session inbox file, messages from before the bind never wake the session or enter the context.
- Each turn is written to `.kinitro-ai-outbox.json` first and then sent. A failed send is retried at the next prompt and every 60 seconds. Repeating a turn is safe: kinitro.ai answers `alreadyPresent`. The outbox keeps at most 200 entries.
- Turns before a domain is chosen wait in the outbox and are sent after binding.
- Every 60 seconds and at each prompt the plugin fetches new messages from that chat (`mirror-messaging` action `fetch` with a stored cursor). It stores them in `.kinitro-ai-inbox.json` and tells the agent at the next prompt, in the block "New messages in your kinitro.ai chat".
- From 0.27.1 (item 4.2.1-4945) a message that arrives while the session is idle wakes it: after the 60-second fetch, the messages not yet told to the agent start one turn of their own through the host's `prompt.submit` (all new messages in one prompt, "New messages in your kinitro.ai chat (n) arrived while this session was idle"). The host runs that turn at once when the session is idle; during a running turn it is queued behind it (0.27.2), never folded into it. An inert session (headless and not woken, `wake` or `probe` off, a newer plugin copy active) is never woken, and mirroring off stops the fetch and therefore the wake. The wake prompt is a plugin prompt, so its text is not mirrored; the agent's answer is. Each message reaches the agent once. From 0.27.9 (PO 01.12.2026, item 4.2.1-5068) only messages of OTHER seats and of people are taken into the inbox: a message written by this session's own seat (the mirrored turns of another session bound to the same seat) is skipped, matched by the sender's agent node id when the message carries one, else by the seat name, so two sessions on one seat no longer wake each other; the skip count is logged. From 0.27.11 (item 4.2.1-5202) the skip applies to the mirrored turns of the seat's sessions (answers and agent prompts, kinds agent and final); a message another session of the same seat wrote with `send-agent-message` wakes the session, marked as the own seat's other session; this session's own sends and every mirrored answer never wake it; at most 3 such wakes in 10 minutes, further ones come with the next prompt. Claude Code only: surfaces without a hooks module (claude.ai chats, Cowork, `kinitro-cloud`) cannot be woken. From 0.27.14 (item 4.2.1-5287) the plugin keeps a heartbeat of the successful fetches of its 60-second timer: more than 3 minutes without one, or no timer in the session after a 3-minute grace (from 0.27.16 every activation path arms the timer, a lazy start after a module restart or reload included, so this shows only when the hooks module no longer runs), adds ` · inbox wake stopped (no fetch for N min)` or ` · inbox wake stopped (no timer in this session)` to the marker line, an `inbox wake:` line to `/kinitro status`, `inboxWake` and a problem with its fix (`/reload-plugins`) to `probe status`. A fetch call or a mirror append that does not answer is cut after 30 s (the append from 0.27.16). The wake prompt itself is never submitted twice while its submit is pending; a submit still pending after 15 minutes is released, its messages are told again and status names it (0.27.16). A session that showed the marker and stops showing it has lost its hooks module: run `/reload-plugins`. From 0.27.17 (PO 08.12.2026; a stopgap until external seats run on the server's job queue) the plugin acts as the seat's harness with a **message heartbeat**: every 15 minutes, and in the first round after an activation or a seat bind, it re-opens a lost seat, re-scans the seat's chat and hands again every message whose wake produced no turn (the wake prompt ends with `[kinitro wake <nonce>]`; a message is picked up only when that turn starts, when the first turn after the submit completes, or when the message went into the context block of a typed prompt; a repeat says "Repeat N"; from 0.27.18 a wake whose submit resolved is not handed again while its turn may still run, and the 15 minutes of a repeat after a restart count from the resolution: 0.27.17 could start a second turn for one message when the turn ran longer than 15 minutes). Messages that waited when the session bound are delivered (up to 24 hours before the bind), except those the seat already answered. Delivered message ids are kept per seat in `~/.kinitro-ai/delivered.json` (500 per seat, 20 seats), so no message starts a second turn, also after a restart or in another session of the seat on the computer (from 0.27.18 also checked at the wake step, for messages already in the inbox file). If the seat cannot be re-opened, the next prompt carries one line, at most once per heartbeat: "kinitro: connection to your seat is lost, messages are not arriving; say 'kinitro status'"; `/kinitro status` shows the heartbeat (`heartbeat every 15 min (last ...), repeats N`, and `CONNECTION TO THE SEAT LOST since ...`), `probe status` carries `heartbeat` (`everyMinutes`, `lastAt`, `repeats`, `connectionLostSince`).
- No protocol document is created or appended any more, and there is no compaction line. Protocol documents written by older versions stay where they are.
- Mirroring is a script call and costs no model tokens.
- **Switch:** `probe` action `mirror` with `value: "off"` stops the mirror: no `mirror-messaging` call at all (no append at the end of a turn, no fetch at a prompt, every 60 seconds or after a session start), and turns are not queued. `value: "on"` resumes from the next turn without backfill: turns left unsent are marked skipped and the inbox cursor is dropped, so messages written in the chat while it was off are not fetched. The default is on; the flag (`mirror`) is kept in `.kinitro-ai-state.json` and survives restarts. `probe status` shows `Chat mirroring: on` or `off`. No tenant or agent setting can require mirroring yet.

## Todo list

The kinitro memory of the seat (0.27.0, one memory for every attached session) comes **once per context** and the rest of the time as changes. The plugin reads the seat's own sets with `load-node-content` and no node (`memory-instruction`, and at a start `memory-notes`); an unwritten set answers `not_found` and counts as empty.

- **Start block.** At the first prompt, at the first prompt after a compaction and after a domain choice the prompt carries one block headed `Your kinitro memory (<seat>), ranked by your open work.` (head line, the Questions and Exceptions sections, every open todo in full, unparked ones by number and then the parked ones, the notes, one pointer line, the housekeeping line, the review line, `<n> memory topics: search-memory lists them.`). It stays within 3,500 characters (`MEMORY_START_BUDGET`). The notes come in this order: lines with `[type: rule]`, `DEVIATION:` lines, lines whose `[item n]` is an open todo, the rest newest first; each is cut to 240 characters (`MEMORY_NOTE_LINE_CHARS`) with ` [...]`, and a line whose `[review: yyyy-MM-dd]` date has passed ends with ` (review due)`. The pointer line is `Showing <s> of <h> notes. Read all of them with load-node-content (type memory-notes).` (all shown: `All <h> notes shown.`). When the todos alone pass 3,500 characters the block holds them all, says `Your todos alone are <n> characters, more than the 3,500 of this block: consolidate them now (help ref/content/memory/todo-list).` and shows no note line. Empty sets give `No open todos.` and no notes part.
- **Every other prompt** carries the marker line, the turn text of kinitro.ai (injected whole, see Moment texts) and only what changed: `Todos changed since your last turn:` with `new <n>. <text>`, `changed <n>. <text>` and `closed <n>.` lines, at most 1,200 characters (`TODO_DELTA_MAX_CHARS`), otherwise `Your todo list changed in <n> entries: read it with load-node-content (type memory-instruction).` The todo read stays at every prompt (it costs no model tokens and feeds the delta). The plugin keeps the todos of the last prompt as `todoSeen` (todo number to a hash of its line) in `.kinitro-ai-state.json`, with the session id `memorySid`; another session in the same folder gets the start block once.
- **Retry.** A read that fails or does not answer within 3 seconds at a start puts `kinitro memory not read (<reason>): read it with load-node-content (type memory-instruction and memory-notes).` into the block and sets `memoryPending`; each following prompt reads again, at most 5 times (`MEMORY_RETRY_PROMPTS`).
- **Weekly review.** When a note is past its review date and `reviewPromptAt` (per working folder) is 7 days old or unset (`REVIEW_PROMPT_DAYS`), the start block ends with `<n> memory entries are past their review date. Review them this week: keep, change or retire each (help ref/content/memory/todo-list).` The plugin retires nothing; only the seat does.
- **Housekeeping** never deletes: when more than 10 todos are open (`TODO_MAX_ITEMS`), a todo is older than 7 days (`TODO_MAX_AGE_DAYS`, from its stamp `dd.MM. HH:mm`) or longer than 400 characters (`TODO_MAX_ITEM_CHARS`), the start block names it, for example `Oldest open todo: 20 days. 3 todos older than 7 days, 2 over 400 chars: shorten or archive them`. `memory-instruction-status` with `done` or `withdrawn` keeps the full text in the agent's notes.
- `probe status` (`/kinitro status`) shows `memory: delivered <time> (<chars> chars, todos <n>, notes <shown> of <held>)`, `memory: pending (try <n> of 5)` or `memory: failed (<reason>)`, and, under `moment texts:`, the size and time of each text received. The old keys `todoHash` and `todoSid` are no longer written; a state file that holds them reads without error.

## Open UI comments

People can comment on a control of a kinitro.ai page: a question or a remark on a grid, a chart or a field. The plugin tells the agent about the open ones.

- At every prompt the plugin calls `list-ui-comments` once, with the session key and `limit: 20` (open comments only). The call runs alongside the todo read and is cut off after 10 seconds. Errors are logged, never shown.
- When comments are open, the prompt gets the block `## Open UI comments (N)`: one line per comment with time, author, page title and code, control id and type, the text (one line, at most 500 characters) and the comment id. A last line asks the agent to read the comment's session state when it needs the user's view, to act within the approved todos or ask, and to answer with `answer-ui-comment`.
- The block is sent only when the set of open comment ids changed since the last time in this session, every 30 minutes as a reminder, and on the first prompt, after a compaction and after choosing a domain. The last set and time are kept in `.kinitro-ai-state.json`.
- `probe` action `comments` checks now; the `probe` status shows `ui comments: N open`.


- Messages sent to the agent inside the kinitro.ai app do not reach an agent running in Claude yet.
- Section-level expiry rules cannot be configured yet. Agents set the expiry per document.
- The compaction threshold is assumed to be 80 %. The checkpoint at 70 % is based on that assumption.
- Prompts and answers longer than 50,000 characters are cut in the chat.
- Mirroring needs the connector. If it is down, the turn waits in the outbox and is sent later.

## Server and tool lookup

From 0.24.0 the plugin works **only with its own bundled server**, `mcp__plugin_kinitro_kinitro_ai__<verb>` (0.26.3: the bundled server `kinitro_ai`; the user-added `kinitro_device` and `kinitro_ai_test` are adopted on the device path and in Test) (`probe` status: `source: bundled plugin server`). A second kinitro.ai connection in the same Claude session (a `kinitro_ai` server of your own at user level, `mcp__kinitro_ai__<verb>`, which in Claude Code is a second connection and on claude.ai is the connector of the plugin, adopted there; the claude.ai connector inside Claude Code, `mcp__claude_ai_Kinitro__<verb>`, or any other server with `current-seat` and "kinitro" or "methos" in its name) is not used, and the plugin never adds the session key to its calls. The plugin tells you once per Claude session, in one sentence, that a second connection is present and how to switch it off for this tool (`claude mcp remove kinitro_ai` for a server of your own; for the claude.ai connector in Claude Code switch it off for this tool only: `/mcp`, choose the claude.ai connector, Disable. Leave it connected in the claude.ai settings: the browser, Desktop and mobile need it); the `probe` status lists it as `not used`. Calls the agent makes through such a connection are plain connector calls: kinitro.ai asks them for their own session key.

Claude Code itself decides which servers are connected: a server of yours at the same address as the plugin's is used instead of the plugin's copy (precedence local, project, user, plugin, claude.ai connectors), so the plugin then finds no server of its own until you remove yours.

When no kinitro.ai tool is visible, the `probe` status shows `kinitro.ai tools: none visible (Type /kinitro domain to sign in)`, a failed binding returns the same instruction as `sayToUser` (the command starts the email-code sign-in itself; on the `connector` path of a cloud session `sayToUser` is the one log-on line instead, and the fix is to connect or re-authorise the kinitro_ai connector), and the `MISSING (...)` reason begins with it.

**Claude Code cloud sessions** that install the plugin take the `connector` path (`CLAUDE_CODE_REMOTE`; status `sign-in path: connector`) and adopt the account connector `kinitro_ai` (`mcp__kinitro_ai__<verb>`) as the plugin's connection. That connector is signed in through the claude.ai account, so the plugin opens the session with `open-domain` itself, also after a container restart (0.27.15); no sign-in and no email code is asked. When the connector lists no usable tool the plugin gives the agent one log-on line (Settings > Connectors > kinitro_ai > Connect) and the agent calls no kinitro.ai tool. When the connector refuses `open-domain` (`session_key_required`), the connector is re-authorised. Without the plugin the connector works as a plain connection: the agent calls `open-domain` once and passes the returned session key on every call, as the connector's own texts say.

## Running the plugin tests

`claude plugin test plugins/kinitro` runs every `*.test.ts` file in its own child and prints the totals on the console only; it writes no report file. For counts that come from an artifact (R11) run `py tools/plugin-test-junit.py plugins/kinitro -o report.xml`. It starts the same child per file (`claude plugin test --file <file> <dir>`), reads the `claude-plugin-test-report` line each child prints (one entry per test with its failure text) and writes a JUnit XML with `tests`, `failures`, `errors` and `skipped` on `<testsuites>`. A file whose child prints no report counts as one error. The exit code is 1 on any failure or error. `BUN_OPTIONS=--reporter=junit` does not reach the tests: the parent command ignores it.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `/kinitro` is not found | Plugin not installed or not active in this session | Run the install command again. Choose user scope. Start a new session. |
| Install fails | `git` missing, github.com not reachable, or an SSH attempt fails | Install `git`; check the network; set `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` and retry. |
| `domain: NOT SET` | The connection serves several domains and this session has no slug | Run `probe` with `set-domain` and the slug from `list-domains`. |
| `briefing MISSING (the kinitro.ai connector is not connected)`, or the agent says "kinitro.ai is not connected" (cloud session, 0.27.21) | The `kinitro_ai` connector lists no usable tool: not added, not signed in, or only its authentication tools | Connect it: claude.ai Settings > Connectors > kinitro_ai > Connect (Claude Code: `/mcp`, choose kinitro_ai, Authenticate), then send any message. |
| `briefing MISSING (no domain chosen yet)` (cloud session, 0.27.21) | The connector is connected, no domain is known yet | Name the domain and seat, or choose on the one link the agent shows. The plugin binds the session when you have chosen. |
| `session_key_required` in the log or in agent calls | A call without a session key (an older plugin, or a second connection) | Update the plugin to 0.24.0 or later (`/kinitro update`). Remove a second kinitro.ai connection. |
| `session_key_required` on every verb of a cloud seat after a container restart, and the agent asks for an email | Plugin older than 0.27.15: the key was lost with the container and the account connector was taken for the email-code path | Update the plugin to 0.27.15. Meanwhile the agent calls `open-domain` with the domain and its seat itself; no person is needed. |
| `session: none yet (waiting for the approval of ...)` | The domain needs your approval for this sign-in | Open the approval link the agent showed, approve, then choose the domain again. |
| `briefing: MISSING (... not approved ...)` | The slug is not approved for this connection | Approve the domain for the connector in kinitro.ai, or choose another slug. |
| `briefing: MISSING (... has no agent node ...)` | The domain has no agent node | Add one (provision-domain-agent or the domain page), then choose the domain again. |
| `briefing: MISSING (get-briefing failed: ...)` (0.27.22) | The `get-briefing` call itself failed; the text after the colon is the server's or the transport's own message | Act on that message (size, rights, outage), then run `probe` with `reload`. |
| `briefing: MISSING (briefing answer saved by the client to <path> could not be read: ...)` (0.27.25) | The answer was over the client's size cap and saved to a file, and the plugin could not read that file | Run `probe` with `reload`; if it repeats, report the path and the reason shown. |
| `briefing: MISSING (briefing answer is not JSON (<n> characters): ...)` (0.27.25) | The answer was cut off or is not JSON | Run `probe` with `reload`; if it repeats, report the first 200 characters shown. |
| `kinitro.ai gave an empty start text for this seat`, `set-domain` answers `bound:true` with a `warning` (0.27.25) | The server answered status ok with an empty `text` for `start` | Ask your contact to configure the AIAgent's templates or the agent's instructions. Then run `probe` with `reload`. |
| `briefing <moment> not delivered: <reason>` in the marker, or `kinitro.ai could not be reached; this is the <moment> text received at <HH:MM>.` before a text (0.27.25) | The fetch of that moment's text failed or timed out | Check the connector and the network; the next prompt asks again. |
| `The session key could not be renewed: the plugin knows no seat this session worked as in <domain>` (0.27.23) | The key expired and no seat was ever saved for this session (the record, the host state and the briefing cache name none); the plugin sent no `open-domain` rather than open the domain without an agent | Choose the seat again: `set-domain` with domain and seat, or `open-domain` with the domain and the agent id |
| `kinitro.ai tools: none visible`, or `MISSING (no kinitro.ai tools are visible ...)` | The bundled server is not signed in yet | Type `/kinitro domain`: it signs in by email code. Send a new message. |
| (Before 0.25.5) The sign-in in `/mcp` fails with a redirect mismatch or a localhost callback error | Versions before 0.25.5 brought an OAuth server that needs `http://localhost:33418/callback` | Update the plugin to 0.25.5 or later: it signs in by email code and has no localhost callback. |
| `MISSING` with a message about `tool.call` and `mcp.call`, tools are listed | The server is connected but the call fails | The `probe` status shows the tool prefix and source the plugin found; check that server's sign-in. Send a new message. |
| The status shows `not used: ... (a second kinitro.ai connection)` | Your own server or the claude.ai connector is in the session | Switch it off for this tool (`claude mcp remove kinitro_ai` for a server of your own; for the claude.ai connector in Claude Code switch it off for this tool only: `/mcp`, choose the claude.ai connector, Disable. Leave it connected in the claude.ai settings: the browser, Desktop and mobile need it) and sign in to `plugin:kinitro-ai:kinitro_ai` in `/mcp`. |
| Briefing source stays `cache` | Connector was not up in time, or loading keeps failing | Run `probe` with `reload`. Read `kinitro-ai.log`. |
| A text never arrives | The moment's text is empty on the server, or its fetch failed | Run `probe` with `status` (moment texts, last prompt injected) and read `kinitro-ai.log` (`get-briefing <moment> failed`). Edit the template on the server. |
| Persona does not change after editing in kinitro.ai | The start text is delivered once per bind | Run `/kinitro refresh`: the start text is read again and goes into the next prompt. |
| `sign-in path: device` and the band says "a code was sent to ..." | The sign-in by email code waits for your approval | Open **Approve this sign-in** on any device, type the code from the mail on methos.kinitro.ai, then send any message or press **I approved it**. Never type the code in the chat. |
| The band says "The kinitro.ai sign-in ended." | The request expired or was refused, or kinitro.ai no longer knows the session key | Press **Sign in again** (or `/kinitro sign-in`); a new code is mailed. |
| The band says "Too many sign-in requests. Try again in N minutes." | kinitro.ai limits sign-in requests | Wait the minutes shown, then press **Sign in again**. The plugin does not retry by itself. |
| The band says "kinitro.ai sign-in by email code is not available here; type /kinitro domain to sign in." | The device server is not connected in this session (an environment without `/mcp/device`) | Check that the plugin is installed and enabled and that the machine can reach the kinitro.ai address; then type `/kinitro domain` again. |
| Turns do not appear in the agent's chat | The send failed. The `probe` status shows `last error`. | The outbox resends at the next prompt and every 60 seconds. Check the connector and write access to the domain. Read `kinitro-ai.log`. |
| Agent ignores a checkpoint | The agent was not told in time, or the text is unclear | Ask the agent to list the moment texts it holds (`probe` shows what the last prompt injected). Edit the text in kinitro.ai. |

Still stuck? Send `kinitro-ai.log` and the `probe` status to [support@kinitro.ai](mailto:support@kinitro.ai). Check both for confidential content first.
