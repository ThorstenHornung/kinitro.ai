import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, stateOf } from './world'

// 0.27.23 (bug #6166): the seat the agent's own open-domain approved is kept at once (host state and session record), even when the briefing load that follows
// fails or stops; a re-bind after the 24 h key expiry sends that seat; with no known seat it sends nothing and says so (never a bare open-domain, never seat_unavailable).
const P = 'mcp__kinitro_ai__'
const SID = 'RB1'
const SEAT = 'c1c10000-0000-4000-8000-0000000000c1'     // the seat the agent opens
const OTHER = '07e40000-0000-4000-8000-0000000000e4'    // a second seat the agent moves to
const VERBS = ['current-seat', 'list-domains', 'open-domain', 'get-node', 'get-briefing', 'list-nodes', 'list-agents', 'mirror-messaging', 'load-node-content', 'read-chat-tail', 'list-ui-comments', 'open-page', 'search-memory', 'find-nodes']
const CLOUD = { CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_ENTRYPOINT: 'remote_desktop' }
const AUTO = { options: { signInPath: 'auto' }, timeoutMs: 20000 }
const REC = `/u/.kinitro-ai/sessions/${SID}.json`

type Srv = { minted: string[]; opened: Array<{ domain: unknown; agent: unknown; keyed: boolean }>; briefingFails: boolean; noAgentNode: boolean; openNoSeat: boolean; noDomainId: boolean; working: Record<string, string> }
const newSrv = (x: Partial<Srv> = {}): Srv => ({ minted: [], opened: [], briefingFails: false, noAgentNode: false, openNoSeat: false, noDomainId: false, working: {}, ...x })
const ok = (v: unknown) => ({ result: JSON.stringify(v) })
const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })
// the fake server: the connection's default seat is gone, so an open-domain WITHOUT an agent answers seat_unavailable (the live failure of #6166)
function server(s: Srv): Record<string, (a: Record<string, unknown>) => unknown> {
  const keyed = (a: Record<string, unknown>) => typeof a.domainRef === 'string' && s.minted.includes(a.domainRef)
  const gate = (a: Record<string, unknown>, v: unknown) => (keyed(a) ? ok(v) : refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key: call open-domain.' }))
  const node = (a: Record<string, unknown>) => (s.noAgentNode ? {} : { agentNode: { id: s.working[String(a.domainRef)], name: 'Cloud Development C1' } })
  const verbs: Record<string, (a: Record<string, unknown>) => unknown> = {
    'list-domains': () => ok({ domains: [{ id: 'dom-methos', slug: 'methos', approved: true, defaultAgentNodeId: 'def00000-0000-4000-8000-0000000000de' }] }),
    'current-seat': (a) => (a.domainRef === undefined ? ok({ approved: [{ slug: 'methos', name: 'MethOS' }] }) : gate(a, { domain: s.noDomainId ? { name: 'MethOS' } : { id: 'dom-methos', name: 'MethOS' }, ...node(a), approved: [{ slug: 'methos', name: 'MethOS' }] })),
    'open-domain': (a) => {
      s.opened.push({ domain: a.domain, agent: a.agent, keyed: keyed(a) })
      if (keyed(a)) { s.working[String(a.domainRef)] = String(a.agent); return ok({ status: 'moved', domain: s.noDomainId ? { name: 'MethOS' } : { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: a.agent, name: 'Other seat' } }) }
      if (!a.agent) return refuse({ status: 'error', code: 'seat_unavailable', message: "The connection's default agent node is not available." })
      const k = `kss_rb${s.minted.length + 1}X`; s.minted.push(k); s.working[k] = String(a.agent)
      return ok({ status: 'approved', domain: s.noDomainId ? { name: 'MethOS' } : { id: 'dom-methos', name: 'MethOS' }, ...(s.noAgentNode || s.openNoSeat ? {} : { agentNode: { id: a.agent, name: 'Cloud Development C1' } }), sessionKey: k })
    },
    'get-node': (a) => gate(a, { name: `name-${a.nodeId}` }),
    'get-briefing': (a) => (s.briefingFails ? refuse({ status: 'error', code: 'briefing_unavailable', message: 'The briefing is not available.' }) : gate(a, { status: 'ok', instructions: [{ type: 'instruction-persona', source: 'node', text: 'PERSONA' }] })),
  }
  for (const v of VERBS) if (!verbs[v]) verbs[v] = (a) => gate(a, { status: 'ok' })
  return verbs
}
// a record from before the fix: it names the domain and the environment but no agent (the bug: nothing ever wrote the seat)
const record = () => JSON.stringify({ sessionId: SID, home: '/w/b', domain: 'methos', startedAt: '2026-12-15T12:40:35Z', domainId: 'dom-methos', env: 'PROD' })
const mk = (on: any, s: Srv) => {
  on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
  on('turn.complete', async () => ({ text: '' }))
  return makeWorld(on, { files: new Map([[REC, record()]]), cwd: '/w/b', root: '/w/b', sid: SID, env: CLOUD, tools: VERBS.map((v) => P + v), verbs: server(s) as any })
}
const start = ($: any) => $.session.start({ isInteractive: false, surface: 'terminal', cwd: '/w/b' } as any).catch(() => undefined)
const agentOpens = ($: any) => $.tool.call({ tool: `${P}open-domain`, domain: 'dom-methos', agent: SEAT })
const call = ($: any): Promise<any> => $.tool.call({ tool: `${P}list-nodes` })
const statusOf = async ($: any) => JSON.parse(await probe($, 'status'))
const logOf = (w: { files: Map<string, string> }) => String(w.files.get(stateOf('/w/b', `kinitro-ai.${SID}.log`)) ?? '')

describe('the seat is kept on a re-bind (bug #6166)', () => {
  test('RB1: open-domain approves with an agent, then the briefing load stops: the seat is still saved (record and state)', AUTO, async ($, on) => {
    const s = newSrv({ briefingFails: true })
    const w = mk(on, s)
    await start($)
    const r = await agentOpens($)
    expect(r?.isError).toBeFalsy()
    expect(logOf(w)).toContain('briefing FAILED')   // the load did stop, as in the report
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(SEAT)
    expect([...w.files.values()].some((v) => /kss_/.test(v))).toBe(false)   // never a key in a file
  })

  test('RB1c: a held key and a seat move by the agent (no bind inside the call): the moved answer saves the new seat at once, before the next prompt', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(SEAT)
    await $.tool.call({ tool: `${P}open-domain`, domain: 'dom-methos', agent: OTHER })   // the plugin sends the held key: the server answers moved
    expect(s.opened.at(-1)).toEqual({ domain: 'dom-methos', agent: OTHER, keyed: true })
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(OTHER)   // no prompt came yet: only the answer of open-domain was seen
  })

  test('RB2: the key expires (24 h), a call re-binds: open-domain carries the saved agent, the seat is not refused, the call answers ok', AUTO, async ($, on) => {
    const s = newSrv({ briefingFails: true })
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    s.minted.length = 0   // the session key expires
    const before = s.opened.length
    const r = await call($)
    expect(r?.isError).toBeFalsy()
    expect(s.opened.slice(before)).toEqual([{ domain: 'dom-methos', agent: SEAT, keyed: false }])   // exactly one re-open, with the saved agent
    const st = await statusOf($)
    expect(st.bindProblem).toBeNull()
    expect(JSON.stringify(st.problems)).not.toContain('could not start as its seat')
    expect(logOf(w)).toContain('re-bound: a new session in methos')
  })

  test('RB1b: the open-domain answer names no seat, current-seat does: the briefing load saves the seat before get-briefing stops it', AUTO, async ($, on) => {
    const s = newSrv({ briefingFails: true, openNoSeat: true })
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    expect(logOf(w)).toContain('briefing FAILED')
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(SEAT)
  })

  test('RB3: a re-bind with no known seat sends no open-domain at all, says so, and does not call it seat_unavailable', AUTO, async ($, on) => {
    const s = newSrv({ briefingFails: true, noAgentNode: true })   // the answers name no seat: none is ever known
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    s.minted.length = 0
    const before = s.opened.length
    const r = await call($)
    expect(r?.isError).toBe(true)
    expect(s.opened.length).toBe(before)   // no bare open-domain
    const st = await statusOf($)
    expect(st.bindProblem).toBeNull()
    const text = JSON.stringify(st.problems)
    expect(text).toContain('knows no seat this session worked as in methos')
    expect(text).not.toContain('could not start as its seat')
    expect(logOf(w)).toContain('re-bind not sent: no seat was known for methos')
  })

  test('RB4: the seat problem text says whether an agent id was sent (a first open with no seat sends none)', AUTO, async ($, on) => {
    const s = newSrv()
    mk(on, s)
    await start($)
    await $.prompt.submit({ text: 'task finished', origin: { kind: 'task-notification' } } as any)   // the plugin opens the recorded domain; the record names no seat
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: undefined, keyed: false }])
    const st = await statusOf($)
    expect(st.bindProblem).toBe('seat_unavailable')
    expect(JSON.stringify(st.problems)).toContain('the open-domain call carried no agent id')
  })

  test('RB5: the key expires, `probe reload`, no seat known: the briefing load sends no open-domain and says so (0.27.24)', AUTO, async ($, on) => {
    const s = newSrv({ briefingFails: true, noAgentNode: true })
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    s.minted.length = 0   // the session key expires
    const before = s.opened.length
    await probe($, 'reload')
    expect(s.opened.length).toBe(before)   // no bare open-domain from the load either
    const st = await statusOf($)
    expect(st.bindProblem).toBeNull()
    const text = JSON.stringify(st.problems)
    expect(text).toContain('knows no seat this session worked as in methos')
    expect(text).not.toContain('could not start as its seat')
    expect(logOf(w)).toContain('load not sent: no seat was known for methos')
  })

  test('RB6: a moved answer with no domain id saves no seat (never filed under a guessed domain) (0.27.24)', AUTO, async ($, on) => {
    const s = newSrv()
    const w = mk(on, s)
    await start($)
    await agentOpens($)
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(SEAT)
    s.noDomainId = true
    await $.tool.call({ tool: `${P}open-domain`, domain: 'dom-methos', agent: OTHER })   // moved, the answer names the seat but no domain id
    expect(s.opened.at(-1)).toEqual({ domain: 'dom-methos', agent: OTHER, keyed: true })
    expect(JSON.parse(w.files.get(REC)!).agent).toBe(SEAT)   // unchanged: nothing was filed
  })
})
