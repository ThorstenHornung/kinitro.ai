import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, kst, stateOf } from './world'
import { keylessOpen, reopenAskText } from '../hooks/register'

// 0.27.15 (item 4.2.1-5333): a cloud seat (CLAUDE_CODE_REMOTE=true: the device sign-in path) whose tool source is the account connector
// (mcp__kinitro_ai__, OAuth on /mcp) reopens its seat after a container restart by itself: the session record keeps the domain and the seat,
// the host state (key, seat atom) is gone. A restart = a fresh module with empty host state, the same session id and the same files on disk.
const P = 'mcp__kinitro_ai__'
const SID = 'RS1'
const SEAT = 'c1c10000-0000-4000-8000-0000000000c1'     // the seat this session works as
const OTHER = '07e40000-0000-4000-8000-0000000000e4'    // another seat of methos (the seat setting file names it in R2)
const DEF = 'def00000-0000-4000-8000-0000000000de'      // methos' default seat
const RETIRED = 'dead0000-0000-4000-8000-0000000000ad'  // a retired seat: open-domain answers agent_not_allowed
const NAMES: Record<string, string> = { [SEAT]: 'Cloud Development C1', [OTHER]: 'Other', [DEF]: 'Default' }
const VERBS = ['current-seat', 'list-domains', 'open-domain', 'get-node', 'get-briefing', 'list-nodes', 'list-agents', 'mirror-messaging', 'load-node-content', 'read-chat-tail', 'list-ui-comments', 'open-page', 'search-memory', 'find-nodes']
const CLOUD = { CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_ENTRYPOINT: 'remote_desktop' }
const AUTO = { options: { signInPath: 'auto' }, timeoutMs: 20000 }
const SEP = String.fromCharCode(10, 10)
const REC = `/u/.kinitro-ai/sessions/${SID}.json`
const CACHE = stateOf('/w/b', `.kinitro-ai-briefing.${SID}.json`)
const REAUTH_WHERE = 'claude.ai: Settings > Connectors > kinitro_ai > Connect; Claude Code: /mcp, choose kinitro_ai, Authenticate'
const REAUTH_ASK = `kinitro.ai refused open-domain without a session key: the kinitro.ai connector of this session is not authorised. Tell the user once, in this sentence: "Re-authorise the kinitro.ai connector (${REAUTH_WHERE}), then tell me." Do not ask for an email address, a password or a code.`
const REAUTH_FIX = `Re-authorise the kinitro.ai connector: claude.ai Settings > Connectors > kinitro_ai > Connect (Claude Code: /mcp, choose kinitro_ai, Authenticate), then run /kinitro refresh.`
const REOPEN_ASK = `kinitro.ai: this session holds no session key yet. Call \`${P}open-domain\` with {"domain": "dom-methos", "agent": "${SEAT}"} first; the kinitro plugin keeps the key. Only if kinitro.ai refuses that call, the kinitro.ai connector needs to be re-authorised: tell the user so once (${REAUTH_WHERE}). Never ask for a password or a code.`
const REOPEN_ASK_ANY = `kinitro.ai: this session holds no session key yet. Call \`${P}open-domain\` with {"domain": "<the domain id the user names>"} first; the kinitro plugin keeps the key. Only if kinitro.ai refuses that call, the kinitro.ai connector needs to be re-authorised: tell the user so once (${REAUTH_WHERE}). Never ask for a password or a code.`
const REOPEN_PROBLEM = 'This session holds no session key yet; the plugin opens its seat in methos again with open-domain, without a sign-in.'
const REOPEN_FIX = `Run /kinitro refresh: the plugin calls open-domain for this session's seat. Only if kinitro.ai refuses it, re-authorise the kinitro.ai connector (${REAUTH_WHERE}).`

type Srv = { minted: string[]; opened: Array<{ domain: unknown; agent: unknown; keyed: boolean }>; refuseOpen: boolean; failOpen: number; working: Record<string, string> }
const newSrv = (x: Partial<Srv> = {}): Srv => ({ minted: [], opened: [], refuseOpen: false, failOpen: 0, working: {}, ...x })
const ok = (v: unknown) => ({ result: JSON.stringify(v) })
const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })
function server(s: Srv): Record<string, (a: Record<string, unknown>) => unknown> {
  const keyed = (a: Record<string, unknown>) => typeof a.domainRef === 'string' && s.minted.includes(a.domainRef)
  const gate = (a: Record<string, unknown>, v: unknown) => (keyed(a) ? ok(v) : refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key: call open-domain.' }))
  const seat = (a: Record<string, unknown>) => s.working[String(a.domainRef)]
  const verbs: Record<string, (a: Record<string, unknown>) => unknown> = {
    'list-domains': () => ok({ domains: [{ id: 'dom-methos', slug: 'methos', approved: true, defaultAgentNodeId: DEF }] }),
    'current-seat': (a) => (a.domainRef === undefined ? ok({ approved: [{ slug: 'methos', name: 'MethOS' }] }) : gate(a, { domain: { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: seat(a), name: NAMES[seat(a)!] }, approved: [{ slug: 'methos', name: 'MethOS' }] })),
    'open-domain': (a) => {
      s.opened.push({ domain: a.domain, agent: a.agent, keyed: keyed(a) })
      if (s.failOpen > 0) { s.failOpen--; return { result: 'fetch failed', isError: true } }   // a transport failure: no server answer
      if (s.refuseOpen && !keyed(a)) return refuse({ status: 'error', code: 'session_key_required', message: "Call sign-in with the person's email first." })   // the email-code device server's answer
      if (a.agent === RETIRED) return refuse({ status: 'error', code: 'agent_not_allowed', message: 'This agent node does not belong to that domain.' })
      const agent = String(a.agent ?? DEF)
      if (keyed(a)) { s.working[String(a.domainRef)] = agent; return ok({ status: 'moved', domain: { id: 'dom-methos' }, agentNode: { id: agent, name: NAMES[agent] } }) }
      const k = `kss_rs${s.minted.length + 1}X`; s.minted.push(k); s.working[k] = agent
      return ok({ status: 'approved', domain: { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: agent, name: NAMES[agent] }, sessionKey: k })
    },
    'get-node': (a) => gate(a, { name: NAMES[String(a.nodeId)] ?? `name-${a.nodeId}` }),
    'get-briefing': (a) => gate(a, { status: 'ok', instructions: [{ type: 'instruction-persona', source: 'node', text: 'PERSONA' }] }),
  }
  for (const v of VERBS) if (!verbs[v]) verbs[v] = (a) => gate(a, { status: 'ok' })
  return verbs
}
const record = (x: Record<string, unknown> = {}) => JSON.stringify({ sessionId: SID, home: '/w/b', domain: 'methos', startedAt: '2026-12-05T12:40:35Z', agent: SEAT, domainId: 'dom-methos', env: 'PROD', ...x })
const mk = (on: any, s: Srv, files: [string, string][] = [[REC, record()]], tools: string[] = VERBS.map((v) => P + v)) => {
  const ctx: string[] = []
  on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
  on('turn.complete', async () => ({ text: '' }))
  const w = makeWorld(on, { files: new Map(files), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools, verbs: server(s) as any })
  return Object.assign(w, { ctx })
}
const start = ($: any) => $.session.start({ isInteractive: false, surface: 'terminal', cwd: '/w/b' } as any).catch(() => undefined)
const notice = ($: any) => $.prompt.submit({ text: 'task finished', origin: { kind: 'task-notification' } } as any)   // the first turn after a restart is started by no person
const call = ($: any): Promise<any> => $.tool.call({ tool: `${P}list-nodes` })
const statusOf = async ($: any) => JSON.parse(await probe($, 'status'))
const keyFiles = (w: { files: Map<string, string> }) => [...w.files.entries()].filter(([, v]) => /kss_/.test(v)).map(([k]) => k)

describe('seat self-reconnect after a restart (item 4.2.1-5333)', () => {
  test('S1: the record keeps the domain and the seat (agent node id) where the seat is bound; never a key', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s, [[REC, record({ agent: undefined, domainId: undefined, env: undefined })]])
    await start($)
    await probe($, 'set-domain', { domain: 'methos', seat: SEAT })
    let rec = JSON.parse(w.files.get(REC)!)
    expect([rec.domain, rec.agent, rec.domainId, rec.env]).toEqual(['methos', SEAT, 'dom-methos', 'PROD'])
    await probe($, 'set-domain', { domain: 'methos', seat: OTHER })   // a seat switch moves the record with it
    rec = JSON.parse(w.files.get(REC)!)
    expect(rec.agent).toBe(OTHER)
    expect(keyFiles(w)).toEqual([])
  })

  test('S2 (regression, criteria 1, 3, 5): after a restart the first turn reopens the recorded seat before the turn; no person is asked; the next verb answers ok', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s, [[REC, record()], ['/u/.kinitro-ai/agent', OTHER]])   // the seat setting file names another seat: the record wins
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])   // exactly one open-domain(domain, agent), before the turn
    expect(w.ctx[0]).not.toContain('email address')
    expect(w.ctx[0]).not.toContain('holds no session key')
    const st = await statusOf($)
    expect([st.keyHeld, st.signedIn, st.seat, st.problems]).toEqual([true, 'yes', 'Cloud Development C1', []])
    const r = await call($)
    expect(r?.isError).toBeFalsy()
    expect(w.sent.filter((x) => x.verb === 'list-nodes').pop()!.args.domainRef).toBe(s.minted[0])
    expect(String(w.files.get(stateOf('/w/b', `kinitro-ai.${SID}.log`)))).toContain('reopened methos as the seat Cloud Development C1, without a person (no session key was held)')
    expect(keyFiles(w)).toEqual([])
  })

  test('S3: with no turn at all the start timer reopens the seat once the connector is listed, so the inbox wake runs', AUTO, async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const s = newSrv()
    const w = mk(on, s, [[REC, record()]], [])   // the connector is not listed yet at the start
    await start($)
    await clock.advance(3_100)
    expect(s.opened).toEqual([])
    w.tools = VERBS.map((v) => P + v)
    await clock.advance(3_100)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])
    expect((await statusOf($)).keyHeld).toBe(true)
    await clock.advance(61_000)
    expect(w.sent.some((x) => x.verb === 'mirror-messaging' && x.args.action === 'fetch' && x.args.domainRef === s.minted[0])).toBe(true)
  })

  test('S4 (criterion 4, refused; DR-5333-1): a refused open-domain gives the connector re-authorisation in the hint and in problems[].fix, once, never the email-code sign-in, and no second open', AUTO, async ($, on) => {
    const s = newSrv({ refuseOpen: true })
    const w = mk(on, s)
    await start($)
    await notice($)
    expect(s.opened).toHaveLength(1)
    expect(w.ctx[0]).toContain(REAUTH_ASK)
    expect(w.ctx[0]).not.toContain('holds no session key')
    expect(w.ctx[0]).not.toContain('sign-in", "email"')   // the email-code sign-in is not offered
    const st = await statusOf($)
    expect(st.problems).toContainEqual({ problem: 'You are not signed in to kinitro.ai.', fix: REAUTH_FIX })
    expect(JSON.stringify(st.problems)).not.toContain('email code')
    await notice($); await call($); await call($); await notice($)
    expect(s.opened).toHaveLength(1)                       // no loop
    expect(w.ctx.slice(1).join(SEP)).not.toContain('Re-authorise the kinitro.ai connector')   // once
  })

  test('S5 (criterion 4, not refused; DR-5333-1): no key yet and no refusal names open-domain first and the connector re-authorisation only on a refusal, never an email, in the hint and in problems[].fix', AUTO, async ($, on) => {
    const s = newSrv()
    const verbs = server(s)
    verbs['current-seat'] = () => ok({ approved: [{ slug: 'methos', name: 'MethOS' }, { slug: 'verum', name: 'Verum' }] })   // two domains: the session must name its domain first
    const ctx: string[] = []
    on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
    on('clock.sleep', async () => ({ value: undefined }))   // the first-turn wait sleeps 1 s before it sees the missing domain
    makeWorld(on, { files: new Map(), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools: VERBS.map((v) => P + v), verbs: verbs as any })
    await start($)
    await notice($)
    expect(ctx[0]).toContain('this session is connected but works in no domain yet')   // 0.27.21 (item 4.2.1-5317): the one connect block replaces the reopen hint when no domain is known
    expect(ctx[0]).not.toContain('holds no session key')
    expect(ctx[0]).not.toContain(REAUTH_ASK)
    expect(ctx[0]).not.toMatch(/email/i)   // the not-refused hint does not mention an email at all
    const st = await statusOf($)
    expect(st.problems.map((x: any) => x.fix)).not.toContain(REAUTH_FIX)
    expect(JSON.stringify(st.problems)).not.toMatch(/email/i)
    expect(JSON.stringify(st.problems)).not.toContain('not signed in')
    await notice($)
    expect(ctx[1]).not.toContain('holds no session key')   // 0.27.21: the connect block stays until a domain is chosen; the reopen hint is not given
    s.refuseOpen = true
    await ($ as any).tool.call({ tool: `${P}open-domain`, domain: 'dom-methos' })   // the model follows the hint; kinitro.ai refuses
    await notice($)
    expect(ctx[2]).toContain(REAUTH_ASK)
    expect(ctx[2]).not.toMatch(/sign-in", "email"/)
  })

  test('S4b (review H1): after a refusal an explicit refresh opens once more, holds the key and names neither a sign-in command nor an email', AUTO, async ($, on) => {
    const s = newSrv({ refuseOpen: true })
    const w = mk(on, s)
    await start($)
    await notice($)
    expect(s.opened).toHaveLength(1)
    expect(w.ctx[0]).not.toContain('Run /kinitro sign-in')   // the marker says to re-authorise, not to sign in by email code
    await notice($)                                          // the next load attempt must not turn the marker into "not signed in (Run /kinitro sign-in)"
    expect(w.ctx[1]).not.toContain('Run /kinitro sign-in')
    expect(JSON.stringify(await statusOf($))).not.toContain('Run /kinitro sign-in')
    s.refuseOpen = false                                       // the person re-authorised the connector
    const r = await probe($, 'refresh')
    expect(s.opened).toHaveLength(2)                           // exactly one more keyless open
    expect(s.opened[1]).toEqual({ domain: 'dom-methos', agent: SEAT, keyed: false })
    const st = await statusOf($)
    expect([st.keyHeld, st.signedIn, st.problems]).toEqual([true, 'yes', []])
    await notice($)
    const after = [r, JSON.stringify(st), ...w.ctx.slice(2)].join(SEP)
    expect(after).not.toMatch(/email/i)
    expect(after).not.toContain('Run /kinitro sign-in')
    expect(s.opened).toHaveLength(2)
  })

  test('S4d (review H1): after a refusal an explicit set-domain opens once more and holds the key', AUTO, async ($, on) => {
    const s = newSrv({ refuseOpen: true })
    mk(on, s)
    await start($)
    await notice($)
    expect(s.opened).toHaveLength(1)
    s.refuseOpen = false
    await probe($, 'set-domain', { domain: 'methos' })
    expect(s.opened).toHaveLength(2)
    expect((await statusOf($)).keyHeld).toBe(true)
  })

  test('S4c (review H1): a refused refresh is one open, not a loop, and the status fix names the connector', AUTO, async ($, on) => {
    const s = newSrv({ refuseOpen: true })
    mk(on, s)
    await start($)
    await notice($)
    await probe($, 'refresh'); await probe($, 'refresh')
    expect(s.opened).toHaveLength(3)                           // one per explicit refresh, none by itself
    expect((await statusOf($)).problems).toContainEqual({ problem: 'You are not signed in to kinitro.ai.', fix: REAUTH_FIX })
  })

  test('S7c (review M1): set-domain in a record of the other environment drops its seat and domain id even when the open then fails', AUTO, async ($, on) => {
    const s = newSrv({ refuseOpen: true })
    const w = mk(on, s, [[REC, record({ env: 'TEST', domainId: 'dom-methos-test' })]])
    await start($)
    await probe($, 'set-domain', { domain: 'methos' })
    const rec = JSON.parse(w.files.get(REC)!)
    expect([rec.agent, rec.domainId, rec.env]).toEqual([undefined, undefined, undefined])
  })

  test('S12 (review L2): a refused list-domains is no refusal of open-domain: the source is not marked, the reopen problem stays', AUTO, async ($, on) => {
    const s = newSrv()
    const verbs = server(s)
    verbs['list-domains'] = () => refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key: call open-domain.' })
    const w = makeWorld(on, { files: new Map([[REC, record()]]), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools: VERBS.map((v) => P + v), verbs: verbs as any })
    on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
    on('clock.sleep', async () => ({ value: undefined }))
    await start($)
    await notice($)
    expect(s.opened).toEqual([])                               // list-domains failed, open-domain was never called
    expect(w.sent.some((x) => x.verb === 'list-domains')).toBe(true)
    const st = await statusOf($)
    expect(JSON.stringify(st.problems)).not.toContain('not signed in')   // not marked refused: the reopen problem stays, no re-authorisation
  })

  test('S13 (review L1): an explicit seat choice wins over the recorded seat: the first open already names the chosen seat', AUTO, async ($, on) => {
    const s = newSrv()
    mk(on, s, [[REC, record()]])
    await start($)
    await probe($, 'set-domain', { domain: 'methos', seat: OTHER })
    expect(s.opened.filter((o) => !o.keyed)).toEqual([{ domain: 'dom-methos', agent: OTHER, keyed: false }])   // never the recorded seat first
  })

  test('S5b: the connector is not listed yet at the first turn: no email is asked; once it is listed the next verb reopens the seat and answers ok', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s, [[REC, record()]], [])
    await start($)
    await notice($)
    expect(w.ctx[0]).not.toContain('email address')
    expect(s.opened).toEqual([])
    w.tools = VERBS.map((v) => P + v)
    const r = await call($)   // the next verb reopens the seat itself (tool path) and answers ok
    expect(r?.isError).toBeFalsy()
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])
    expect((await statusOf($)).keyHeld).toBe(true)
  })

  test('S5c pure: the reopen hint, exact', () => {
    expect(reopenAskText(P, 'dom-methos', SEAT)).toBe(REOPEN_ASK)
    expect(reopenAskText(P)).toBe(REOPEN_ASK_ANY)
  })

  test('S6: a record written before 0.27.15 (no seat) takes the seat from this session\'s own briefing cache; control: a cache of another domain is not used', AUTO, async ($, on) => {
    const s = newSrv()
    mk(on, s, [[REC, record({ agent: undefined, domainId: undefined, env: undefined })], [CACHE, JSON.stringify({ raw: '## Persona\nP', code: 'x', loadedAt: '2026-12-07T00:00:00Z', domainRef: 'methos', agentNodeId: SEAT, domainId: 'dom-methos' })]])
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])
  })
  test('S6 control: the cache of another domain names no seat', AUTO, async ($, on) => {
    const s = newSrv()
    mk(on, s, [[REC, record({ agent: undefined, domainId: undefined, env: undefined })], [CACHE, JSON.stringify({ raw: '## Persona\nP', code: 'x', loadedAt: '2026-12-07T00:00:00Z', domainRef: 'verum', agentNodeId: SEAT })]])
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: undefined, keyed: false }])
  })

  test('S7: a seat recorded in the other environment is not sent', AUTO, async ($, on) => {
    const s = newSrv()
    mk(on, s, [[REC, record({ env: 'TEST' })]])
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: undefined, keyed: false }])
  })
  test('S7b (review M1): a record of the other environment gives neither its domain id nor this session\'s cache seat: one open on the domain that exists here, no agent', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s, [[REC, record({ env: 'TEST', domainId: 'dom-methos-test' })], [CACHE, JSON.stringify({ raw: '## Persona\nP', code: 'x', loadedAt: '2026-12-07T00:00:00Z', domainRef: 'methos', agentNodeId: SEAT, domainId: 'dom-methos' })]])
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: undefined, keyed: false }])   // the id of the other environment would throw "not in list-domains any more"
    const rec = JSON.parse(w.files.get(REC)!)
    expect([rec.env, rec.domainId]).toEqual(['PROD', 'dom-methos'])   // the record now describes this environment
  })

  test('S9: the record keeps the chosen domain id: two domains called methos are no question after a restart', AUTO, async ($, on) => {
    const s = newSrv()
    const verbs = server(s)
    verbs['list-domains'] = () => ok({ domains: [{ id: 'dom-methos-old', slug: 'methos', approved: true, defaultAgentNodeId: DEF }, { id: 'dom-methos', slug: 'methos', approved: true, defaultAgentNodeId: DEF }] })
    const ctx: string[] = []
    on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
    makeWorld(on, { files: new Map([[REC, record()]]), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools: VERBS.map((v) => P + v), verbs: verbs as any })
    await start($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])
  })

  test('S10: a new domain drops the seat recorded for the old one', AUTO, async ($, on) => {
    const s = newSrv()
    const verbs = server(s)
    verbs['list-domains'] = () => ok({ domains: [{ id: 'dom-methos', slug: 'methos', approved: true, defaultAgentNodeId: DEF }, { id: 'dom-verum', slug: 'verum', approved: true, defaultAgentNodeId: DEF }] })
    const w = makeWorld(on, { files: new Map([[REC, record()]]), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools: VERBS.map((v) => P + v), verbs: verbs as any })
    on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
    await start($)
    await probe($, 'set-domain', { domain: 'verum' })
    expect(s.opened[0]).toEqual({ domain: 'dom-verum', agent: undefined, keyed: false })
    expect(JSON.parse(w.files.get(REC)!).domain).toBe('verum')
  })

  test('S11: a recorded seat kinitro.ai refuses (retired) is the 5090 seat problem: no reopen hint, no email, one open', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s, [[REC, record({ agent: RETIRED })]])
    on('clock.sleep', async () => ({ value: undefined }))   // the first-turn wait sleeps 1 s before it sees the refused seat
    await start($)
    await notice($)
    await notice($)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: RETIRED, keyed: false }])
    expect(w.ctx[0]).toContain('This session could not start as its seat in methos')
    expect(w.ctx.join(SEP)).not.toContain('holds no session key')
    expect(w.ctx.join(SEP)).not.toContain('email address')
  })

  test('S8 pure: every kinitro.ai connector opens without a key except the email-code device server', () => {
    for (const p of ['mcp__kinitro_ai__', 'mcp__claude_ai_kinitro__', 'mcp__claude_ai_Kinitro__', 'mcp__kinitro_ai_test__', 'mcp__Kinitro__']) expect(keylessOpen(p)).toBe(true)
    for (const p of ['mcp__kinitro_device__', 'mcp__kinitro_ai_device__', 'mcp__kinitro_ai_device_test__']) expect(keylessOpen(p)).toBe(false)
  })
})

// 0.27.16 (D8, R18; PO 08.12.2026): after a module or container restart the plugin binds exactly the seat the session record names, on every sign-in path (here the plain
// one: own server tools, no CLAUDE_CODE_REMOTE); a recorded seat that cannot be restored is a visible stop, never a silent bind to the setting file's or the default seat.
describe('the recorded seat is restored after a restart, on every path (0.27.16)', () => {
  const mkPlain = (on: any, s: Srv, rec: string, extra: [string, string][] = []) => {
    const ctx: string[] = []
    on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
    on('turn.complete', async () => ({ text: '' }))
    const files: [string, string][] = [[REC, rec], [kst('/w/b/.kinitro-ai-domain'), 'methos\n'], ['/u/.kinitro-ai/agent', OTHER], ...extra]   // the seat setting file names another seat
    const w = makeWorld(on, { files: new Map(files), cwd: '/w/b', root: '/w/b', sid: SID, verbs: server(s) as any })
    return Object.assign(w, { ctx })
  }
  const startT = ($: any) => $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' } as any).catch(() => undefined)
  const fetches = (w: any) => w.sent.filter((x: any) => x.verb === 'mirror-messaging' && x.args.action === 'fetch').length

  test('R18-1: a restart with the recorded seat C1 and a setting file naming another seat binds C1', async ($, on) => {
    const s = newSrv()
    mock.clock(on, { now: Date.now() })
    mkPlain(on, s, record())
    await startT($)
    await probe($, 'reload')
    expect(s.opened.length).toBeGreaterThanOrEqual(1)
    expect(s.opened.every((o) => o.agent === SEAT)).toBe(true)   // never OTHER, never the default seat
    const st = await statusOf($)
    expect([st.keyHeld, st.seat]).toEqual([true, 'Cloud Development C1'])
  })

  test('R18-3 (M2): a record written before 0.27.15 (no seat) takes the seat from the briefing cache of this session on the plain path too, before the setting file', async ($, on) => {
    const s = newSrv()
    mock.clock(on, { now: Date.now() })
    mkPlain(on, s, record({ agent: undefined, domainId: undefined, env: undefined }), [[CACHE, JSON.stringify({ raw: '## Persona\nP', code: 'x', loadedAt: '2026-12-07T00:00:00Z', domainRef: 'methos', agentNodeId: SEAT, domainId: 'dom-methos' })]])
    await startT($)
    await probe($, 'reload')
    expect(s.opened.length).toBeGreaterThanOrEqual(1)
    expect(s.opened.every((o) => o.agent === SEAT)).toBe(true)
  })

  test('R18-2: the recorded seat is gone: one refused open, a visible problem, no other seat is bound, nothing is fetched', async ($, on) => {
    const s = newSrv()
    const w = mkPlain(on, s, record({ agent: RETIRED }))
    const clock = mock.clock(on, { now: Date.now() })
    await startT($)
    await probe($, 'reload')
    await probe($, 'reload')
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    await clock.advance(121_000)
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: RETIRED, keyed: false }])   // the setting file's seat and the default seat are never tried
    expect(s.minted).toEqual([])
    const st = await statusOf($)
    expect(st.keyHeld).toBe(false)
    expect(JSON.stringify(st.problems)).toContain('could not start as its seat')
    expect(fetches(w)).toBe(0)
  })
})
