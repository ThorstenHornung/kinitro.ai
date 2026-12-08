# Diagnostic: what a triggered cloud session sees of kinitro (2026-12-08)

Scheduled task, fresh cloud session, no human present. Read-only towards kinitro, except the one requested diagnostic message.

## 1. Session
- utc: 2026-12-08T12:16:48Z
- working directory: /home/claude
- CLAUDE_CODE_ENTRYPOINT: remote_cowork_trigger
- cpus: 2
- memory total: 7.8Gi
- disk free: 59G of 252G

## 2. Context at start
- line beginning "[kinitro" present: yes
- the line: `[kinitro 0.27.16] briefing MISSING (this connection serves 2 domains (thorsten, methos); set this session's domain with mcp__kinitro__probe action "set-domain", domain "<slug>") · context ? %`
- text "briefing MISSING": yes
- text "no briefing yet": no (no kinitro-cloud marker, although the kinitro-cloud plugin is installed)
- kinitro briefing present at start: no
- hook also instructed: ask the user for the domain with AskUserQuestion (not possible unattended; AskUserQuestion is not among this session's tools)

## 3. Tools
- mcp__kinitro__probe exists: yes (deferred at start, loads through tool search)
- mcp__kinitro_ai__* tools exist: yes, 133 (connector was "still connecting" at the first prompt; available after one tool search)
- tool search "kinitro": returned mcp__kinitro__probe plus mcp__kinitro_ai__* schemas (49 loaded, 84 more listed as deferred)
- tool search "select:mcp__kinitro__probe": ok, schema returned
- other kinitro tool prefixes (kinitro_ai_device, kinitro_ai_device_test): none
- kinitro skills listed: kinitro:kinitro, kinitro:kinitro-attached, kinitro-cloud:kinitro

## 4. Plugin files
- ~/.claude/plugins folders: data, store, synced
- synced plugins (name version): kinitro 0.27.16; kinitro-cloud 0.27.4; legal 1.3.0; cowork-plugin-management 0.2.2
- plugin data folder: kinitro-cloud-synced
- ~/.kinitro-ai exists: yes; names in it: sessions

## 5. mcp__kinitro__probe
- status.version: 0.27.16
- status.surface: Cowork
- status.environment: Prod
- status.connection: account connector, prefix mcp__kinitro_ai__ (adopted)
- status.signedIn: no (reported "no" although the connector calls in step 6 succeeded as the signed-in person)
- status.keyHeld: false
- status.domain: none; seat: none
- status.mirror: on; last sent: never; last error: none
- status.inboxWake: off (not woken on this surface)
- status.briefingLoadedAt: never
- status.updateAvailable: none; duplicates: 0
- problem 1: "You are not signed in to kinitro.ai." fix: connect the kinitro.ai connector of the kinitro plugin on claude.ai (Plugins > kinitro > Connectors > kinitro_ai > Connect; sign in with own OAuth client, client ID claude)
- problem 2: "No domain is chosen for this session." fix: "Tell me which domain to work in and I will choose it."
- band note: "Refresh failed: no kinitro.ai tools are visible in this session" (taken before the connector finished connecting)
- choices: 2 domains offered: Thorsten (thorsten), MethOS (methos); current: none; lastInFolder: none

## 6. mcp__kinitro_ai__*
- list-domains without session key: ok; 33 domains in 4 tenants; approved for this connection: 2 (MethOS, Thorsten); active tenant: Kinitro Consulting
- current-seat without session key: ok; person resolved; seat: null; connection client: claude; note "The kinitro plugin holds this session and passes it on every kinitro.ai call; never pass domainRef yourself."
- open-domain with domain ". > Kinitro > Projects > MethOS": error: domain_not_allowed ("You cannot move to this domain for this person.")
- open-domain retried once with the MethOS domain id: status approved; asked for link or approval: no; session key returned: no (the plugin holds the session); startBriefing included: yes (truncated at 8000 characters, domain readme text empty)
- seat bound: Cloud Development A1 (not the default seat Architect)
- current-seat after binding: ok; domain MethOS; other live sessions on that seat: 4
- help({}): status ok

## 7. Outbound network
- https://methos.kinitro.ai/ : 302
- https://methos.kinitro.ai/mcp : 405

## 8. Environment variable names (names only)
- KINITRO*: none; METHOS*: none (METHOS_SEAT_ROLE is not set)
- MCP: DOCUMENTS_MCP_SCRATCH_ROOT, MCP_CONNECTION_NONBLOCKING, MCP_TOOL_TIMEOUT, USE_SHTTP_MCP, CLAUDE_CODE_CHROME_LATE_MCP_SERVER, CLAUDE_CODE_DISABLE_BUILTIN_ANTMCP, CLAUDE_CODE_ENABLE_REFRESH_MCP_TOOLS, CLAUDE_CODE_MCP_ALWAYS_LOAD_JOIN_BEFORE_INPUT, CLAUDE_CODE_MCP_NO_REDIAL_AFTER_POLICY_REFUSAL, CLAUDE_CODE_SKIP_MCP_DEBUG_LOG_FILES, CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS, CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS_EXCEPT, CLAUDE_CODE_SYNC_PLUGINS_MCP_TIMEOUT_MS
- ANTHROPIC: ANTHROPIC_BASE_URL
- CLAUDE (93 names in all across the four patterns), selection: CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_REMOTE, CLAUDE_CODE_REMOTE_ENVIRONMENT_TYPE, CLAUDE_CODE_REMOTE_SESSION_ID, CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_SESSION_ATTENDED, CLAUDE_CODE_SESSION_OWNER, CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_CONTAINER_ID, CLAUDE_CODE_VERSION, CLAUDE_CODE_SYNC_PLUGINS, CLAUDE_CODE_SYNC_SKILLS, CLAUDE_CODE_REQUIRED_PLUGINS_HOLD, CLAUDE_CODE_ACCOUNT_UUID, CLAUDE_CODE_ORGANIZATION_UUID, CLAUDE_CODE_USER_EMAIL, CLAUDE_CODE_MESSAGING_SOCKET, CLAUDE_CODE_MESSAGING_TOKEN, CLAUDE_SESSION_INGRESS_TOKEN_FILE, CLAUDE_PROJECT_UUID, CLAUDE_PROJECT_TOOL, CLAUDE_EFFORT, CLAUDE_PID, CLAUDE_ADDITIONAL_DIRECTORIES, CCR_PRELOAD_CLAUDE

## 9. Repositories
- /home/claude/kinitro.ai: aa0f735
- /home/claude/kinitro-workspace: 00649cb
- /home/claude/novatect: 190e8ce5
- git ls-remote --heads https://github.com/ThorstenHornung/kinitro.ai: ok (13 branches, main included)

## Findings for the connection decision
- A triggered session gets the kinitro plugin marker and both tool sets, but starts unbound with no briefing; the start hook asks for a human choice that an unattended run cannot give.
- The account connector is signed in and can open an approved domain by id with no link and no approval; the breadcrumb form was refused.
- The session was bound to Cloud Development A1, not to a seat it named; a triggered run should pass the agent node explicitly.
- The probe's "signedIn: no" and its band note were stale relative to the connector, which connected after the first prompt.
