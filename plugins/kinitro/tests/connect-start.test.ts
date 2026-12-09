import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, stateOf } from './world'
import { chooseSignInPath, keylessOpen, resolveKinitroTools } from '../hooks/register'
import * as R from '../hooks/register'   // the new exports (connectAsk, connectWaitAsk, chooseAnswerFor) are read through R, so the file loads on the base too

// 0.27.21 (item 4.2.1-5317): a Claude Code cloud session (CLAUDE_CODE_REMOTE=true: the connector path) starts with the right instruction. Connector not authorised:
// one plain log-on line. Authorised and no domain known: ONE block (name the domain, or one titled link), the request waits for the choice, and the session is bound
// at once (domain, seat, briefing, marker) when the choice is made, with no "say done" round trip: an agent that ended its turn is told by ONE prompt of the plugin.
// Everything new is for a keyless adopted connector (D1); CS11 and CS12 prove the terminal-OAuth and the Cowork paths unchanged.
const P = 'mcp__kinitro_ai__'
const SID = 'CS1'
const SEAT = 'a55e0000-0000-4000-8000-0000000000a5'
const DEF = 'def00000-0000-4000-8000-0000000000de'
const URL = 'https://methos.kinitro.ai/p/selector?x=' + 'q'.repeat(500)
const VERBS = ['current-seat', 'list-domains', 'open-domain', 'get-node', 'get-briefing', 'list-nodes', 'list-agents', 'mirror-messaging', 'load-node-content', 'read-chat-tail', 'list-ui-comments', 'open-page', 'search-memory', 'find-nodes']
const CLOUD = { CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_ENTRYPOINT: 'remote_desktop' }
const AUTO = { options: { signInPath: 'auto' }, timeoutMs: 30000 }
const SEP = String.fromCharCode(10, 10)
const LOGON = 'Connect kinitro.ai first: claude.ai, Settings > Connectors > kinitro_ai > Connect (Claude Code: /mcp, choose kinitro_ai, Authenticate), then send me any message.'
const ok = (v: unknown) => ({ result: JSON.stringify(v) })
const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })

type Srv = { minted: string[]; working: Record<string, string>; chosen: boolean; pendingFor: number; requests: string[]; opened: Array<{ domain: unknown; agent: unknown }>; chooseCalls: number; mintedFor: Set<string>; gate?: Promise<void>; base: number; park: Array<() => void>; slow?: boolean; holdRequests?: Promise<void>; leak?: boolean }
const newSrv = (x: Partial<Srv> = {}): Srv => ({ minted: [], working: {}, chosen: false, pendingFor: 0, requests: [], opened: [], chooseCalls: 0, mintedFor: new Set(), base: Date.now(), park: [], ...x })
function server(s: Srv): Record<string, (a: Record<string, unknown>) => unknown> {
  const keyed = (a: Record<string, unknown>) => typeof a.domainRef === 'string' && s.minted.includes(a.domainRef)
  const gate = (a: Record<string, unknown>, v: unknown) => (keyed(a) ? ok(v) : refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key: call open-domain.' }))
  const mint = (agent: string, request?: string) => {
    if (request && s.mintedFor.has(request)) return ok({ status: 'approved', domain: { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: agent, name: 'Seat A' }, message: 'This request already opened its session.' })
    if (request) s.mintedFor.add(request)
    const k = `kss_cs${s.minted.length + 1}X`; s.minted.push(k); s.working[k] = agent
    return ok({ status: 'approved', domain: { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: agent, name: 'Seat A' }, sessionKey: k })
  }
  const verbs: Record<string, (a: Record<string, unknown>) => unknown> = {
    'list-domains': () => ok({ domains: [{ id: 'dom-kinitro', slug: 'kinitro', approved: true, defaultAgentNodeId: DEF }, { id: 'dom-methos', slug: 'methos', approved: true, defaultAgentNodeId: DEF }] }),
    'current-seat': (a) => (a.domainRef === undefined ? ok({ seat: null, approved: [{ slug: 'kinitro', name: 'Kinitro' }, { slug: 'methos', name: 'MethOS' }] }) : gate(a, { domain: { id: 'dom-methos', name: 'MethOS' }, agentNode: { id: s.working[String(a.domainRef)], name: 'Seat A' }, approved: [{ slug: 'kinitro', name: 'Kinitro' }, { slug: 'methos', name: 'MethOS' }] })),
    'open-domain': (a) => {
      if (typeof a.request === 'string') {
        s.requests.push(a.request)
        const answer = () => (s.chosen || s.pendingFor-- <= 0 ? mint(SEAT, a.request as string) : ok({ status: 'pending', message: 'The person has not decided yet. Call open-domain with the same request again.' }))
        if (s.slow) return new Promise((res) => s.park.push(() => res(answer())))   // the server waits its time: the test releases the call when the mock clock has moved that far
        if (s.holdRequests) return s.holdRequests.then(answer)
        return answer()
      }
      if (a.domain === undefined) { s.chooseCalls++; return ok({ status: 'choose', request: 'req-1', chooseLinkText: 'Choose a domain', chooseLink: `[Choose a domain](${URL})`, chooseUrl: URL, expiresAt: new Date(s.base + 15 * 60000).toISOString(), message: 'Show chooseLink to the person as it is.' + (s.leak ? ' kss_LEAKLEAKLEAKLEAKLEAK' : '') }) }
      s.opened.push({ domain: a.domain, agent: a.agent })
      if (keyed(a)) { s.working[String(a.domainRef)] = String(a.agent ?? DEF); return ok({ status: 'moved', domain: { id: 'dom-methos' }, agentNode: { id: String(a.agent ?? DEF), name: 'Seat A' } }) }
      return mint(String(a.agent ?? DEF))
    },
    'get-node': (a) => gate(a, { name: a.nodeId === 'dom-methos' ? 'MethOS' : a.nodeId === SEAT ? 'Seat A' : `n-${a.nodeId}` }),
    'get-briefing': (a) => { const r = gate(a, { status: 'ok', instructions: [{ type: 'instruction-persona', source: 'node', text: 'PERSONA' }] }); return s.gate ? s.gate.then(() => r) : r },
  }
  for (const v of VERBS) if (!verbs[v]) verbs[v] = (a) => gate(a, { status: 'ok' })
  return verbs
}
type Opts = { tools?: string[]; env?: Record<string, string>; files?: [string, string][] }
const mk = (on: any, s: Srv, o: Opts = {}) => {
  const clk = mock.clock(on, { now: s.base })
  const clock = { elapsed: 0, advance: async (ms: number) => { clock.elapsed += ms; await clk.advance(ms) } }   // the mock clock, with the time that has passed
  const ctx: string[] = []
  const prompts: any[] = []   // the prompts the PLUGIN submitted (the wake path), never the typed ones
  const sub = { calls: 0, reject: false }
  on('prompt.submit', async (_$: any, e: any) => {
    if (e.origin?.kind === 'plugin') { sub.calls++; if (sub.reject) { sub.reject = false; throw new Error('host refused the prompt') } prompts.push(e); return { text: e.text } }
    ctx.push((e.context ?? []).join(SEP)); return { text: e.text }
  })
  on('turn.complete', async () => ({ text: '' }))
  const w = makeWorld(on, { files: new Map(o.files ?? []), cwd: '/w/b', root: '/w/b', sid: SID, env: o.env ?? CLOUD, tools: o.tools ?? VERBS.map((v) => P + v), verbs: server(s) as any })
  return Object.assign(w, { ctx, clock, prompts, sub })
}
const tick = () => new Promise((r) => setTimeout(r, 0))
/** Runs a promise while the mock clock moves on: every sleep and budget of the plugin passes. */
async function settle<T>(clock: any, p: Promise<T>, step = 1000, max = 200): Promise<T> {
  let done = false, out: any, err: any
  p.then((v) => { done = true; out = v }, (e) => { done = true; err = e })
  for (let i = 0; i < max && !done; i++) { await clock.advance(step); await new Promise((r) => setTimeout(r, 0)) }
  if (!done) throw new Error('did not settle')
  if (err) throw err
  return out
}
const start = ($: any) => $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' } as any).catch(() => undefined)
const person = ($: any, w: any, text = 'Please work on the item') => settle(w.clock, $.prompt.submit({ text, origin: { kind: 'composer' } } as any))
const call = (w: any, $: any, tool: string, args: Record<string, unknown> = {}, prefix = P): Promise<any> => settle(w.clock, $.tool.call({ tool: `${prefix}${tool}`, ...args }))
const status = async (w: any, $: any) => JSON.parse(await settle(w.clock, probe($, 'status')))
const body = (r: any) => JSON.parse(String(r.result ?? r.text))

const noEmailAsk = (t: string) => expect(t).not.toMatch(/e-?mail/i)   // the plain texts do not even name an email

describe('the connect instruction of a cloud session (item 4.2.1-5317)', () => {
  test('CS1 (A, C, D; acceptance 1): authorised connector, two domains, nothing known: ONE block, no email, no domain question, no second hint', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    const c = w.ctx[0]!
    noEmailAsk(c)
    expect(c).toContain('briefing MISSING (no domain chosen yet)')
    expect(c.split('this session is connected but works in no domain yet')).toHaveLength(2)   // exactly one block
    expect(c).toContain('"action": "set-domain"')                                              // C: a named domain and seat bind in one step
    expect(c).toContain(`${P}open-domain\` with no arguments`)                                 // D: nothing named: the link
    expect(c).toContain('Do not ask the user to confirm in the chat')                          // E
    expect(c).toContain(`${P}get-briefing`)                                                    // F: then the briefing
    expect(c).toContain('Kinitro = kinitro; MethOS = methos')
    expect(c).not.toContain('AskUserQuestion')
    expect(c).not.toContain('holds no session key')
    expect(c).not.toContain("set this session's domain with")
    expect(w.calls.filter((x) => x.startsWith('open-domain'))).toEqual([])                     // the plugin opened nothing by itself
  })

  test('CS2 (C; acceptance 1): a named domain and seat bind in ONE probe call: domain, seat, briefing, marker; the block is gone at the next prompt', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w, 'Work in methos as seat A')
    const r = JSON.parse(await settle(w.clock, probe($, 'set-domain', { domain: 'methos', seat: SEAT })))
    expect(r).toMatchObject({ bound: true, domain: 'MethOS', seat: 'Seat A' })
    expect(s.opened).toEqual([{ domain: 'dom-methos', agent: SEAT }])
    const st = await status(w, $)
    expect([st.signedIn, st.domain, st.seat, st.problems]).toEqual(['yes', 'MethOS', 'Seat A', []])
    await person($, w, 'next')
    expect(w.ctx[1]).toContain('MethOS · Seat A')           // the marker names the domain and the seat
    expect(w.ctx[1]).not.toContain('works in no domain yet')
    expect(w.ctx[1]).toContain('PERSONA')                   // the start package follows once
  })

  test('CS2b (F, symptom 5): a bind that takes longer than 8 s over the proxy is waited for in a second window, not answered "still binding"', AUTO, async ($, on) => {
    let release!: () => void
    const s = newSrv({ gate: new Promise<void>((res) => { release = res }) }); const w = mk(on, s)
    await start($)
    await person($, w)
    const p = probe($, 'set-domain', { domain: 'methos', seat: SEAT })
    let out: string | undefined
    p.then((v) => { out = v })
    for (let i = 0; i < 9; i++) { await w.clock.advance(1000); await new Promise((r) => setTimeout(r, 0)) }   // past the first window (8 s): get-briefing is still held
    expect(out).toBeUndefined()
    release()
    await settle(w.clock, p)
    expect(JSON.parse(out!)).toMatchObject({ bound: true, domain: 'MethOS', seat: 'Seat A' })
  })

  test('CS3 (D; acceptance 1): open-domain without a domain answers ONE titled link on its own, the time it works, and keeps the plain address for the surface that shows no links', AUTO, async ($, on) => {
    const s = newSrv({ leak: true }); const w = mk(on, s)   // the server's message carries a key-shaped string: the answer is scrubbed like every answer
    await start($)
    await person($, w)
    const a = body(await call(w, $, 'open-domain'))
    expect(a.chooseLink).toBe(`**[Choose your kinitro.ai domain and seat](${URL})**`)
    expect(a.chooseLinkText).toBe('Choose your kinitro.ai domain and seat')
    expect(a.chooseUrl).toBe(URL)
    expect(a.sayToUser).toBe('Choose your domain and seat on that page; the link works for 15 more minutes.')
    expect(a.request).toBe('req-1')
    expect(JSON.stringify(a)).not.toContain('[Choose a domain]')
    expect(JSON.stringify(a)).not.toContain('kss_')
  })

  test('CS4 (E; acceptance 3): the agent\'s open-domain {request} waits for the choice although the transport answers pending at once: it returns approved, bound, after one call', AUTO, async ($, on) => {
    const s = newSrv({ pendingFor: 3 }); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    const a = body(await call(w, $, 'open-domain', { request: 'req-1' }))
    expect(a.status).toBe('approved')
    expect(s.requests).toHaveLength(4)                                  // pending three times, then the choice
    const st = await status(w, $)                                       // no "say done": the session is bound
    expect([st.signedIn, st.domain, st.seat, st.problems]).toEqual(['yes', 'MethOS', 'Seat A', []])
    expect(st.briefingLoadedAt).not.toBeNull()                          // the briefing is loaded, not only named
    expect(w.ctx.join(SEP)).not.toContain('kss_')
  })

  test('CS4b (E, review 5b): a transport that cuts every wait at once: the call is asked again only while one more full server wait fits, so the whole call stays within 45 s', AUTO, async ($, on) => {
    const s = newSrv({ pendingFor: 1_000_000 }); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    const t0 = w.clock.elapsed
    const a = body(await call(w, $, 'open-domain', { request: 'req-1' }))
    expect(a.status).toBe('pending')                                    // the agent sees pending and may ask again
    expect(w.clock.elapsed - t0).toBeLessThanOrEqual(45_000)
    expect(s.requests.length).toBeGreaterThan(15)
    expect(s.requests.length).toBeLessThanOrEqual(22)
  })

  test('CS4c (E, review 5b): a server that waits its 25 s per request call: ONE call, answered at 25 s, never asked again: the whole call is within 45 s', AUTO, async ($, on) => {
    const s = newSrv({ pendingFor: 1_000_000, slow: true }); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    const t0 = w.clock.elapsed
    let out: any, doneAt = 0
    const p = $.tool.call({ tool: `${P}open-domain`, request: 'req-1' } as any)
    p.then((r: any) => { out = r; doneAt = w.clock.elapsed })
    for (let i = 0; i < 25; i++) { await w.clock.advance(1000); await tick() }   // the server holds the call for its 25 s
    s.park.splice(0).forEach((f) => f())                                         // ... and answers pending
    for (let i = 0; i < 60 && out === undefined; i++) { await w.clock.advance(1000); await tick() }
    expect(out).toBeDefined()
    expect(body(out).status).toBe('pending')
    expect(doneAt - t0).toBeLessThanOrEqual(45_000)
    expect(s.requests).toHaveLength(1)
  })

  test('CS4d (E, review 5b): a pending that took 10 s is the server\'s own answer, not a cut wait: it is not asked again', AUTO, async ($, on) => {
    const s = newSrv({ pendingFor: 1_000_000, slow: true }); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    let out: any
    const p = $.tool.call({ tool: `${P}open-domain`, request: 'req-1' } as any)
    p.then((r: any) => { out = r })
    for (let i = 0; i < 10; i++) { await w.clock.advance(1000); await tick() }
    s.park.splice(0).forEach((f) => f())
    for (let i = 0; i < 40 && out === undefined; i++) { await w.clock.advance(1000); await tick() }
    expect(out).toBeDefined()
    expect(s.requests).toHaveLength(1)
  })

  test('CS5 (E; acceptance 3, review line 1): the agent ended its turn after the link; the user chooses; the plugin binds the session and submits ONE prompt of its own, no message from the person', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')                                     // the agent shows the link and ends its turn
    expect((await status(w, $)).signedIn).toBe('no')
    expect(w.prompts).toHaveLength(0)
    s.chosen = true                                                      // the user chose on the page
    for (let i = 0; i < 3; i++) { await w.clock.advance(61_000); await tick() }   // the 60 s wake rounds
    expect(w.prompts).toHaveLength(1)                                   // exactly one plugin-submitted prompt
    expect(w.prompts[0].text).toContain('kinitro.ai: the user chose MethOS · Seat A; this session is bound.')
    expect(w.prompts[0].text).toContain(`${P}get-briefing\` with {"moment": "start"} once and tell the user in one line: the domain, the seat and that the session has started.`)
    expect(w.prompts[0].text).toMatch(/\n\n\[kinitro wake [0-9a-z]{4,16}\]$/)   // the wake path's nonce
    const st = await status(w, $)
    expect([st.signedIn, st.domain, st.seat, st.problems]).toEqual(['yes', 'MethOS', 'Seat A', []])
    expect(st.briefingLoadedAt).not.toBeNull()
    expect(w.ctx).toHaveLength(1)                                       // the only typed prompt is the first one: the person said nothing since
    await $.turn.complete({ reason: 'answer', durationMs: 1, isAborted: false, turnId: 'c5', answer: 'MethOS, Seat A, started.' } as any)   // the woken turn ends
    for (let i = 0; i < 3; i++) { await w.clock.advance(61_000); await tick() }
    expect(w.prompts).toHaveLength(1)                                   // given once
  })

  test('CS5a (E): the agent\'s own request call returned approved: the plugin submits no prompt (no second turn)', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    s.chosen = true
    expect(body(await call(w, $, 'open-domain', { request: 'req-1' })).status).toBe('approved')
    for (let i = 0; i < 3; i++) { await w.clock.advance(61_000); await tick() }
    expect(w.prompts).toHaveLength(0)
    const st = await status(w, $)
    expect([st.signedIn, st.domain, st.seat]).toEqual(['yes', 'MethOS', 'Seat A'])
  })

  test('CS5d (E): while the agent\'s own request call is waiting the plugin asks nothing beside it, and the call returning approved leaves no prompt', AUTO, async ($, on) => {
    let release!: () => void
    const s = newSrv({ holdRequests: new Promise<void>((res) => { release = res }) }); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    s.chosen = true
    let out: any
    const p = $.tool.call({ tool: `${P}open-domain`, request: 'req-1' } as any)   // the agent waits; the server holds the call
    p.then((r: any) => { out = r })
    for (let i = 0; i < 2; i++) { await w.clock.advance(61_000); await tick() }   // two wake rounds fire meanwhile
    expect(s.requests).toHaveLength(1)                                           // the plugin did not ask beside the agent
    release()
    for (let i = 0; i < 10 && out === undefined; i++) { await w.clock.advance(1000); await tick() }
    expect(body(out).status).toBe('approved')
    for (let i = 0; i < 3; i++) { await w.clock.advance(61_000); await tick() }
    expect(w.prompts).toHaveLength(0)                                           // no second turn
  })

  test('CS5e (E): a host that refuses the plugin\'s prompt once gets it once more at the next round, then never again', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    s.chosen = true
    w.sub.reject = true
    for (let i = 0; i < 5; i++) { await w.clock.advance(61_000); await tick() }
    expect(w.sub.calls).toBe(2)                                                  // refused, then accepted
    expect(w.prompts).toHaveLength(1)
  })

  test('CS13 (E): a new session id (as after /clear) clears a pending chosen wake: the "this session is bound" prompt is not submitted in the new session', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    s.chosen = true
    w.sub.reject = true                                                          // the host refuses the plugin's prompt: the chosen wake stays pending for one more try
    await w.clock.advance(61_000); await tick()
    expect(w.sub.calls).toBe(1)                                                  // the poll bound the session and the first submit was refused
    expect(w.prompts).toHaveLength(0)
    w.sid = 'sid-after-clear'                                                    // /clear: the same plugin, a new session id
    for (let i = 0; i < 4; i++) { await w.clock.advance(61_000); await tick() }
    expect(w.sub.calls).toBe(1)                                                  // no retry in the new session
    expect(w.prompts).toHaveLength(0)
  })

  test('CS5b (E): while the link is open the next prompt carries the short wait block (request, minutes left), not a second link', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    await call(w, $, 'open-domain')
    await person($, w, 'hello?')
    const c = w.ctx[1]!
    expect(c).toContain('Do not open a second link')
    expect(c).toContain(`{"request": "req-1"}`)
    expect(c).toContain('15 more minutes')
    expect(c).not.toContain('works in no domain yet')
    noEmailAsk(c)
  })

  test('CS6a (F; acceptance 3): the agent\'s own open-domain with domain and seat binds the plugin before the call returns (briefing loaded, seat, record), not at the next prompt', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s)
    await start($)
    await person($, w)
    w.calls.length = 0
    const a = body(await call(w, $, 'open-domain', { domain: 'dom-methos', agent: SEAT }))
    expect(a.status).toBe('approved')
    expect(JSON.stringify(a)).not.toContain('kss_')
    expect(w.calls.some((x) => x.startsWith('get-briefing@kss_cs1X'))).toBe(true)   // loaded inside the call, before any probe or prompt
    const rec = JSON.parse(w.files.get('/u/.kinitro-ai/sessions/CS1.json')!)
    expect([rec.domain, rec.agent]).toEqual(['methos', SEAT])
  })

  test('CS6b (F, symptom 5): a bind slower than the tool budget is waited for by the next probe call: status never says briefing MISSING / domain NOT SET after a successful open-domain', AUTO, async ($, on) => {
    let release!: () => void
    const s = newSrv({ gate: new Promise<void>((res) => { release = res }) }); const w = mk(on, s)
    await start($)
    await person($, w)
    const call1 = call(w, $, 'open-domain', { domain: 'dom-methos', agent: SEAT })
    for (let i = 0; i < 9; i++) { await w.clock.advance(1000); await new Promise((r) => setTimeout(r, 0)) }   // the hook's budget (8 s) passes with get-briefing held
    await call1
    const stp = probe($, 'status')
    await w.clock.advance(3000); await new Promise((r) => setTimeout(r, 0))   // the probe waits for the bind that is under way ...
    release()                                                                  // ... which ends 3 s into that wait
    const st = JSON.parse(await settle(w.clock, stp))
    expect([st.signedIn, st.domain, st.seat, st.problems]).toEqual(['yes', 'MethOS', 'Seat A', []])
    expect(st.briefingLoadedAt).not.toBeNull()
  })

  test('CS7 (B; acceptance 2): the connector lists only its authentication tools: ONE log-on line, once, no email, and no call that fails in a loop', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { tools: [P + 'authenticate', P + 'complete_authentication'] })
    await start($)
    await person($, w)
    const c = w.ctx[0]!
    expect(c).toContain(`Tell the user once, in this one line: "${LOGON}"`)
    expect(c).toContain('briefing MISSING (the kinitro.ai connector is not connected)')
    expect(c).not.toContain('(undefined)')
    noEmailAsk(c)
    expect(c).not.toContain('email-code')
    expect(w.calls).toEqual([])                                          // nothing was called on a connector that is not connected
    await person($, w, 'again')
    expect(w.ctx[1]).not.toContain(LOGON)                                // once
    expect(w.ctx[1]).toContain('briefing MISSING (the kinitro.ai connector is not connected)')
    const st = await status(w, $)
    expect(st.problems).toHaveLength(1)
    expect(st.problems[0].fix).toContain('Settings > Connectors > kinitro_ai > Connect')
    expect(JSON.stringify(st.problems)).not.toMatch(/email/i)
    const sd = JSON.parse(await settle(w.clock, probe($, 'set-domain', { domain: 'methos' })))
    expect(sd.bound).toBe(false)
    expect(sd.sayToUser).toBe(LOGON)
  })

  test('CS8 (B): a connector that is not listed yet is waited for (6 s) at the first prompt; a late listing means no log-on line, an absent one means the line', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { tools: [] })
    await start($)
    const p = $.prompt.submit({ text: 'go', origin: { kind: 'composer' } } as any)
    let done = false
    p.then(() => { done = true })
    await w.clock.advance(2000); await new Promise((r) => setTimeout(r, 0))
    expect(done).toBe(false)                                             // still waiting for the connector
    w.tools = VERBS.map((v) => P + v)                                    // it connects after 2 s
    await settle(w.clock, p)
    expect(w.ctx[0]).not.toContain(LOGON)
    expect(w.ctx[0]).toContain('works in no domain yet')                 // authorised after all: the connect block
  })

  test('CS8b (B): never listed: after the 6 s the line comes once; when the connector connects later the next prompt gives the connect block and no line', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { tools: [] })
    await start($)
    await person($, w)
    expect(w.ctx[0]).toContain(LOGON)
    w.tools = VERBS.map((v) => P + v)
    await person($, w, 'connected')
    expect(w.ctx[1]).not.toContain(LOGON)
    expect(w.ctx[1]).toContain('works in no domain yet')
  })

  test('CS9 (A, acceptance 4 counter-test): the detection rules as pure functions: the cloud path is the connector path, a connector opens without a key, an authenticate-only connector is not adopted, the texts name no email', async () => {
    expect(chooseSignInPath('auto', { CLAUDE_CODE_REMOTE: 'true' }).path).toBe('connector')
    expect(keylessOpen('mcp__kinitro_ai__')).toBe(true)
    expect(keylessOpen('mcp__kinitro_device__')).toBe(false)
    expect(resolveKinitroTools([`${P}authenticate`, `${P}complete_authentication`], 'connector', 'PROD', true)).toBeUndefined()
    expect(resolveKinitroTools([`${P}authenticate`, `${P}current-seat`, `${P}open-domain`], 'connector', 'PROD', true)).toEqual({ prefix: P, source: 'connector-adopted' })
    noEmailAsk((R as any).connectAsk(P, [{ name: 'MethOS', slug: 'methos' }]))
    noEmailAsk((R as any).connectWaitAsk(P, 'req-1', 1))
    expect((R as any).chooseAnswerFor('{"status":"approved"}', 0)).toBeUndefined()
    expect((R as any).chooseAnswerFor('not json', 0)).toBeUndefined()
    expect((R as any).chosenWakeText(P, 'MethOS', 'Seat A')).toBe('kinitro.ai: the user chose MethOS · Seat A; this session is bound. Call `mcp__kinitro_ai__get-briefing` with {"moment": "start"} once and tell the user in one line: the domain, the seat and that the session has started.')
    noEmailAsk((R as any).chosenWakeText(P, 'MethOS', 'Seat A'))
  })

  test('CS10 (C, folder default): a new cloud session whose folder last worked in methos opens it by itself: no block, bound at the first prompt (source: readDomainFile, the folder default)', AUTO, async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { files: [[stateOf('/w/b', '.kinitro-ai-domain'), 'methos\n']] })
    await start($)
    await person($, w)
    expect(w.ctx[0]).not.toContain('works in no domain yet')
    expect(w.ctx[0]).toContain('MethOS')
    expect(s.opened.map((o) => o.domain)).toEqual(['dom-methos'])             // the plugin made the one open-domain call
    const st = await status(w, $)
    expect([st.signedIn, st.domain]).toEqual(['yes', 'MethOS'])
  })

  // the paths that are NOT the keyless adopted connector keep their behaviour (D1): the server's own answer, no hold, the bind at the next prompt
  const unchanged = async ($: any, w: any, s: Srv, prefix: string) => {
    const a = body(await call(w, $, 'open-domain', {}, prefix))
    expect(a.chooseLink).toBe(`[Choose a domain](${URL})`)                    // the server's answer, untouched
    expect(a.sayToUser).toBeUndefined()
    s.pendingFor = 1_000_000
    expect(body(await call(w, $, 'open-domain', { request: 'req-1' }, prefix)).status).toBe('pending')
    expect(s.requests).toHaveLength(1)                                         // no hold: one ask
    w.calls.length = 0
    expect(body(await call(w, $, 'open-domain', { domain: 'dom-methos', agent: SEAT }, prefix)).status).toBe('approved')
    expect(w.calls.filter((x: string) => x.startsWith('get-briefing'))).toEqual([])   // no bind inside the agent's call: it follows at the next prompt, as before
  }
  const BUNDLED = 'mcp__plugin_kinitro_kinitro_ai__'
  test('CS11 (D1, review 5a): the terminal path with the plugin\'s own OAuth server is unchanged: no titled link, no hold, no bind inside the agent\'s call', async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { env: {}, tools: VERBS.map((v) => BUNDLED + v) })
    await unchanged($, w, s, BUNDLED)   // no session.start: the start timer would bind a session that holds a key; the lazy start has none
  })
  test('CS12 (D1, review 5a): the Cowork adopted connector is unchanged: no titled link, no hold, no bind inside the agent\'s call', async ($, on) => {
    const s = newSrv(); const w = mk(on, s, { env: { CLAUDE_CODE_ENTRYPOINT: 'remote_cowork', CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS: '1' } })
    await unchanged($, w, s, P)
  })
})
