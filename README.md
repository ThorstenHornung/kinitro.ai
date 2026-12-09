<p align="center"><img src="assets/kinitro-ai-logo.png" alt="kinitro ai" width="420"></p>

<p align="center"><strong>The agentic collaboration and solution platform.</strong></p>

<p align="center">Beta 0.8 · plugin <code>kinitro</code> 0.27.21 · <code>kinitro-cloud</code> 0.27.5</p>

---

**kinitro.ai lets business users work with AI agents that know their business, follow their procedures and keep their results in one governed place. This repository holds what you need to run a kinitro.ai agent in Claude.**

## About kinitro.ai

kinitro.ai is an AI-native workspace for teams that work with AI agents. Each team or project gets its own **domain**: a governed place where its agents, knowledge, data and work management (tasks, todos, documents) live together. **Agents** in a domain carry a persona, working rules and procedures that the domain owner maintains, so they know the business and act the same way every time. **Knowledge** and memory stay in the domain instead of in a single chat, and every conversation is mirrored back into it. The `kinitro` plugin for Claude Desktop and Claude Code connects Claude to your kinitro.ai tenant through MCP (`https://methos.kinitro.ai/mcp`), briefs Claude as your domain agent and keeps the work in kinitro.ai.

## What kinitro.ai is

- **A platform for rich agentic solutions.** Memory, skills, domain knowledge, data, procedures and user interface live together in one governed place.
- **Built for business users.** You work with an agent in plain language. You do not need platform or technical knowledge.
- **Open to partners.** Partners can offer specialized agent solutions on kinitro.ai, at a charge. [Verum](docs/for-partners.md#example-verum) ("agent-led business planning & intelligence") is one example.
- **Works with several agentic platforms.** It starts with Claude (Anthropic) and is being extended to other platforms rapidly.
- **Governed.** Instructions, knowledge and results sit in your own kinitro.ai domain, where the domain owner controls them.

## What is in this repository

| Path | What it is |
|---|---|
| `plugins/kinitro/` | The plugin `kinitro` (version 0.27.21) for Claude Code on your own machine (terminal, desktop Code tab, IDE) and in Claude Code cloud sessions. It briefs your agent from kinitro.ai, mirrors each conversation turn into your domain and wakes the session when a message arrives in the agent's chat. |
| `plugins/kinitro-cloud/` | The lighter plugin `kinitro-cloud` (version 0.27.5) for chat sessions, where `kinitro` cannot run because its hooks module is not supported: claude.ai and Cowork chats. In a Claude Code session, cloud sessions included, it stays silent. It briefs your agent with the seat's instructions; it does not mirror the chat and cannot wake a session. |

### Which plugin to install

| Where you work | Plugin |
|---|---|
| Claude Code: terminal, the Code tab of the desktop app, VS Code or JetBrains, and cloud sessions (claude.ai/code, web and mobile). A cloud session uses the `kinitro_ai` connector of your account: no email code | `kinitro` (`/plugin install kinitro@kinitro-ai`) |
| claude.ai chats, Cowork | `kinitro-cloud` (`/plugin install kinitro-cloud@kinitro-ai`, or the plugin file from the download page) |

Both can be installed side by side: where `kinitro` is active, `kinitro-cloud` stays silent. Both need the kinitro connector (`kinitro_ai`) for the kinitro verbs.
| `.claude-plugin/marketplace.json` | The marketplace entry that lets Claude Code install the plugin. |
| `docs/` | Guides for users, setup people and partners. |
| `assets/` | The kinitro ai logo. |

## Quick start

You need three things:

1. A kinitro.ai account with an **agent seat** (a domain and an agent node, set up by kinitro or a partner).
2. Nothing to connect: the plugin brings the kinitro.ai MCP server. After installing, type `/kinitro domain`: the plugin signs you in with a code from your email (no browser callback, no `/mcp` step) and then offers your domains; this works in the Claude Code terminal and in the Claude desktop app.
3. **Claude Code** with plugin support (terminal, or the Code tab of the desktop app), and `git` on the machine.

Install the plugin once per machine, in a Claude Code session:

```
/plugin marketplace add ThorstenHornung/kinitro.ai
/plugin install kinitro@kinitro-ai
```

The plugin is active at once and in every later session. Choose your domain with:

```
/kinitro
```

It opens the kinitro.ai domain selection and binds the session to the domain you choose (`/kinitro verum` binds directly). Step-by-step help: [Getting started](docs/getting-started.md).

### Other ways to install

- **Download page (Claude Desktop, Cowork and Claude Code):** [kinitro.ai/download/plugins/claude](https://kinitro.ai/download/plugins/claude/) has the plugin zip for upload under Customize, Plugins, and the step-by-step guide. In Claude Code you can add the served marketplace instead of GitHub:

  ```
  /plugin marketplace add https://methos.kinitro.ai/download/plugins/claude/marketplace.json
  /plugin install kinitro@kinitro-ai
  ```

- **GitHub (Claude Code):** `/plugin marketplace add ThorstenHornung/kinitro.ai`, as in the quick start above.

## Updating the plugin

From 0.23.2 the plugin checks once a day, at the first prompt of a session, whether the download page publishes a newer version, and tells you in one line. In Claude Code, run:

```
/kinitro update
```

It runs `claude plugin marketplace update kinitro-ai` and then `claude plugin update kinitro@kinitro-ai`. Claude Code **asks for your permission** before these commands run, so nothing changes without your approval. Then run `/reload-plugins` to load the new version. In Cowork and the Claude desktop app, download the new zip from the download page and upload it again.

## How the plugin briefs your agent

All instruction texts live in kinitro.ai and are edited by the domain owner. The plugin only decides **when** each section is handed to the agent.

| Moment | What is injected |
|---|---|
| First message of a conversation, and again after each compaction | Persona and Working rules |
| First prompt of a session | Session start |
| Every prompt | A one-line marker, the Every turn section as one rule line of at most 300 characters, and the todos that changed since the last prompt; at the first turn, after a compaction and after a domain choice also one memory block (the todos in full, the notes by rank, within 3,500 characters) and the last 5 turns of the agent's chat |
| First prompt, after a compaction and after a domain choice | One memory block headed "Your kinitro memory": the agent's todos in full and its notes by rank, within 3,500 characters (see the Every prompt row) |
| Context window reaches 70 % (and again every 5 points more) | Context nearly full |
| First prompt after a compaction | After compaction |
| While Claude compacts the conversation | Compaction instruction (goes to the summarizer) |
| End of every turn | Your prompt and the agent's final answer are written into the agent's chat in kinitro.ai |

Details: [How it works](docs/how-it-works.md) and [Plugin reference](docs/plugin-reference.md).

## For partners

Partners build specialized agent solutions on kinitro.ai and offer them to customers, at a charge. A solution combines persona, procedures, knowledge, data model, views and documents. Commercial terms are agreed individually during the beta. See [For partners](docs/for-partners.md). To get access, contact Kinitro Consulting, [support@kinitro.ai](mailto:support@kinitro.ai).

## Documentation

- [Getting started](docs/getting-started.md): account, connector, plugin, first conversation.
- [How it works](docs/how-it-works.md): platform concepts, instruction layers, agent principles, session flow.
- [Plugin reference](docs/plugin-reference.md): hooks, configuration, local files, commands, troubleshooting.
- [Domain setup](docs/domain-setup.md): the recommended structure of a kinitro.ai domain.
- [For partners](docs/for-partners.md): building and offering an agent solution.
- [Security and privacy](docs/security-and-privacy.md): what is sent where, and what to review.
- [Changelog](CHANGELOG.md)

## License

Proprietary beta software. See [LICENSE](LICENSE).

---

<p align="center">© 2026 Kinitro Consulting · <a href="https://kinitro.ai">kinitro.ai</a> · <a href="mailto:support@kinitro.ai">support@kinitro.ai</a></p>
