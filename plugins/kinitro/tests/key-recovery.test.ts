import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, kst } from './world'
import { bindProblemOf, isSeatGone } from '../hooks/register'

// 0.27.12 (item 4.2.1-5090): a lost session key is recovered as the SAME seat; a refused seat is a plain problem with its fix and never the
// default seat; seat_unavailable counts as a lost key; a session whose briefing is loaded renews a lost key at the next prompt or at status.
// Fixture: the seat-choice server (tracks the agent per key) with UUID seat ids (the seat setting file accepts only a UUID).
const B = 'mcp__plugin_kinitro_kinitro_ai__'
const COACH = 'c0ac0000-0000-4000-8000-000000000001'      // the default seat of beta
const ANALYST = 'a7a10000-0000-4000-8000-000000000002'
const RETIRED = 'dead0000-0000-4000-8000-000000000003'    // not listed by list-agents; refused as agent_not_allowed
const SEATS = [{ id: COACH, name: 'Coach' }, { id: ANALYST, name: 'Analyst' }]
const SEAT_PROBLEM = 'This session could not start as its seat in beta: kinitro.ai does not accept that agent node there (retired, removed or not a member). The open-domain call carried that agent id.'
const SEAT_FIX = 'Tell me which seat to work as (/kinitro <domain> <seat>), or put the right agent node id in ~/.kinitro-ai/agent and run /kinitro refresh.'
const KEY_LOST = (why: string) => `The session key was lost and could not be renewed (${why}).`

type Srv = {
  minted: string[]; n: number; working: Record<string, { domain: string; agent: string }>
  opened: Array<string | undefined>; retired: Set<string>; seatGone: Set<string>; failOpen: number; refuseOpen: number
  openArgs: Array<Record<string, unknown>>; misplaced: number; refuseCode?: string   // 0.27.25 (#6166): every open-domain's arguments; calls the server refused for a key outside domainRef; the code a refused open-domain answers
}
const ok = (v: unknown) => ({ result: JSON.stringify(v) })
const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })
const seatName = (id: string) => SEATS.find((s) => s.id === id)?.name ?? 'Default'

function server(srv: Srv): Record<string, (a: Record<string, unknown>) => unknown> {
  const keyed = (a: Record<string, unknown>) => typeof a.domainRef === 'string' && srv.minted.includes(a.domainRef)
  const gate = (a: Record<string, unknown>, v: unknown) => {
    if (keyed(a)) {
      if (srv.seatGone.has(String(a.domainRef))) return refuse({ status: 'error', code: 'seat_unavailable', message: 'The agent node of this connection no longer exists. Disconnect and connect again to pick a new one.' })
      return ok(v)
    }
    if (typeof a.domainRef === 'string' && a.domainRef.startsWith('kss_')) return refuse({ status: 'error', code: 'domain_ref_unknown', message: 'This session key is not valid on this connection. Call open-domain without domainRef.' })
    return refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key. Call open-domain.' })
  }
  const dom = (a: Record<string, unknown>) => String(srv.working[String(a.domainRef)]?.domain)
  const defaultAgent = (d: string) => (d === 'beta' ? COACH : `seat-${d}-default`)
  const approved = ['alpha', 'beta', 'gamma'].map((d) => ({ slug: d, name: d.toUpperCase() }))
  const verbs: Record<string, (a: Record<string, unknown>) => unknown> = {
    'list-domains': () => ok({ domains: ['alpha', 'beta', 'gamma'].map((d) => ({ id: `dom-${d}`, slug: d, approved: true, defaultAgentNodeId: defaultAgent(d) })) }),
    'current-seat': (a) => {
      if (a.domainRef === undefined) return ok({ approved })
      return gate(a, { domain: { id: `dom-${srv.working[String(a.domainRef)]?.domain}`, name: String(srv.working[String(a.domainRef)]?.domain).toUpperCase() }, agentNode: { id: srv.working[String(a.domainRef)]?.agent, name: seatName(String(srv.working[String(a.domainRef)]?.agent)) }, approved })
    },
    'list-agents': (a) => gate(a, { status: 'ok', agents: dom(a) === 'beta' ? SEATS.map((s) => ({ agent: s.name.toLowerCase(), displayName: s.name, seatId: s.id, anchorDomain: 'beta', hasActiveSession: false })) : [{ agent: 'default', displayName: 'Default', seatId: defaultAgent(dom(a)) }], count: 2 }),
    'open-domain': (a) => {
      srv.opened.push(a.agent as string | undefined)
      srv.openArgs.push(a)
      if (srv.failOpen > 0) { srv.failOpen--; return { result: 'fetch failed', isError: true } }   // a transport failure: no JSON answer, the plugin sees only the text
      if (srv.refuseOpen > 0) { srv.refuseOpen--; return refuse({ status: 'error', code: srv.refuseCode ?? 'grant_unavailable', message: 'x' }) }
      const d = String(a.domain ?? '').replace(/^dom-/, '')
      const agent = String(a.agent ?? defaultAgent(d))
      if (a.agent !== undefined && srv.retired.has(String(a.agent))) return refuse({ status: 'error', code: 'agent_not_allowed', message: 'This agent node does not belong to that domain.' })
      if (keyed(a)) { srv.working[String(a.domainRef)] = { domain: d, agent }; return ok({ status: 'moved', domain: { id: `dom-${d}` }, agentNode: { id: agent, name: seatName(agent) } }) }
      const k = `kss_rec${++srv.n}X`
      srv.minted.push(k); srv.working[k] = { domain: d, agent }
      return ok({ status: 'approved', domain: { id: `dom-${d}`, name: d }, agentNode: { id: agent, name: seatName(agent) }, sessionKey: k })
    },
    'get-node': (a) => gate(a, { code: `code-${a.nodeId}`, name: SEATS.some((s) => s.id === a.nodeId) ? seatName(String(a.nodeId)) : `name-${a.nodeId}` }),
    'get-briefing': (a) => gate(a, { status: 'ok', text: a.moment === 'turn' ? 'TURN' : 'PERSONA' }),
  }
  // 0.27.25 (#6166): as the server does (McpCallHandler HoldsMisplacedKey): a session key in any argument but domainRef is refused before the verb runs
  const misplacedKey = (a: Record<string, unknown>) => Object.entries(a).some(([k, v]) => k !== 'domainRef' && typeof v === 'string' && v.startsWith('kss_'))
  for (const v of ['open-page', 'load-node-content', 'mirror-messaging', 'read-chat-tail', 'search-memory', 'find-nodes', 'list-ui-comments', 'list-nodes']) verbs[v] = (a) => gate(a, { status: 'ok' })
  return Object.fromEntries(Object.entries(verbs).map(([name, f]) => [name, (a: Record<string, unknown>) => {
    if (misplacedKey(a)) { srv.misplaced++; return refuse({ status: 'error', code: 'session_key_misplaced', message: 'A session key goes only in domainRef.' }) }
    return f(a)
  }]))
}
const newSrv = (x: Partial<Srv> = {}): Srv => ({ minted: [], n: 0, working: {}, opened: [], retired: new Set([RETIRED]), seatGone: new Set(), failOpen: 0, refuseOpen: 0, openArgs: [], misplaced: 0, ...x })
const SEP = String.fromCharCode(10, 10)
const mk = (on: any, srv: Srv, files: [string, string][] = [[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]) => {
  const ctx: string[] = []
  on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
  on('turn.complete', async () => ({ text: '' }))
  const w = makeWorld(on, { files: new Map(files), cwd: '/w/b', root: '/w/b', sid: 'KR1', verbs: server(srv) })
  return Object.assign(w, { ctx })
}
const json = (t: string) => JSON.parse(t)
const textOf = (r: any) => String(r?.text ?? r?.result ?? '')
const call = ($: any): Promise<any> => $.tool.call({ tool: `${B}list-nodes` })
const statusOf = async ($: any) => json(await probe($, 'status'))
const noKeyInFiles = (w: ReturnType<typeof makeWorld>) => [...w.files.entries()].filter(([, v]) => /kss_/.test(v)).map(([k]) => k)
const submit = ($: any, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' } } as any)
const bindAnalyst = async ($: any) => { await probe($, 'set-domain', { domain: 'beta', seat: 'Analyst' }) }

describe('key recovery keeps the seat (item 4.2.1-5090)', () => {
  test('K1: the tool path re-opens the seat the session held', async ($, on) => {
    const srv = newSrv(); mk(on, srv)
    await bindAnalyst($)
    expect((await statusOf($)).seat).toBe('Analyst')
    srv.minted.length = 0
    const r = await call($)
    expect(r?.isError).toBeFalsy()
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    const st = await statusOf($)
    expect(st.seat).toBe('Analyst')
    expect(st.keyRecovery.renewed).toBe(1)
  })

  test('K2: the direct route (probe comments) and the briefing load (refresh) keep the seat too', async ($, on) => {
    const srv = newSrv(); mk(on, srv)
    await bindAnalyst($)
    srv.minted.length = 0
    await probe($, 'comments')
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    srv.minted.length = 0   // a second loss: the refresh path opens through loadBriefing, not through rebindOnce
    const n = srv.opened.length
    const r = json(await probe($, 'refresh'))
    expect(r.status).toBe('ok')
    expect(srv.opened.length).toBeGreaterThan(n)
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
  })

  test('K3: after a reload the host atom gives the seat', async ($, on) => {
    const srv = newSrv(); mk(on, srv)
    on('state.get', (_$: any, e: any, next: any) => {
      if (e.key === 'seatBound') return { value: { value: { sid: 'KR1', slug: 'beta', id: ANALYST }, version: 1 } }
      if (e.key === 'sessionKey') return { value: { value: { sid: 'KR1', key: 'kss_stale' }, version: 1 } }
      return next(e)
    })
    const r = await call($)
    expect(r?.isError).toBeFalsy()
    expect(srv.opened).toEqual([ANALYST])
  })

  test('K4: seat_unavailable recovers in one call', async ($, on) => {
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    srv.seatGone.add(srv.minted[0]!)
    const n = srv.opened.length
    const r = await call($)
    expect(r?.isError).toBeFalsy()
    expect(srv.opened.length - n).toBe(1)
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    expect(w.sent[w.sent.length - 1]!.args.domainRef).toBe(srv.minted[srv.minted.length - 1])
    expect(srv.minted).toHaveLength(2)
  })

  test('K5: a retired seat on re-bind is a visible problem, never the default seat, and no retry', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    const bound = srv.opened.length
    srv.retired.add(ANALYST); srv.minted.length = 0
    const r = await call($)
    expect(r?.isError).toBe(true)
    expect(textOf(r)).toContain('could not start as its seat in beta')
    expect(textOf(r)).toContain('Tell me which seat')
    expect(textOf(r)).not.toContain('Disconnect')
    expect(srv.opened.slice(bound).every((a) => a === ANALYST)).toBe(true)
    const after = srv.opened.length
    await clock.advance(31_000)
    await call($)
    expect(srv.opened.length).toBe(after)
    const st = await statusOf($)
    const seatP = st.problems.filter((p: any) => p.problem === SEAT_PROBLEM)
    expect(seatP).toHaveLength(1)
    expect(seatP[0].fix).toBe(SEAT_FIX)
    expect(st.problems.some((p: any) => /not signed in/.test(p.problem))).toBe(false)
    expect(st.bindProblem).toBe('agent_not_allowed')
    expect(st.keyRecovery.failed).toBe(true)
    expect(st.details.join('\n')).toContain('band note: kinitro.ai could not bind beta as its seat.')
    expect(srv.opened.length).toBe(after)
    json(await probe($, 'set-domain', { domain: 'beta', seat: 'Coach' }))
    const st2 = await statusOf($)
    expect(st2.seat).toBe('Coach')
    expect(st2.bindProblem).toBeNull()
    expect(st2.details.join('\n')).toContain('band note: -')
    expect(w.sent.length).toBeGreaterThan(0)
  })

  test('K6: a retired seat setting at the first bind: one refused call, plain text once, no loop, and the fix works', async ($, on) => {
    const srv = newSrv()
    const w = mk(on, srv, [[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], ['/u/.kinitro-ai/agent', RETIRED]])
    await probe($, 'reload')
    await submit($, 'one'); await submit($, 'two'); await submit($, 'three')
    expect(srv.opened).toEqual([RETIRED])
    expect(w.ctx[0]).toContain('briefing MISSING (This session could not start as its seat in beta')
    expect(w.ctx[0]).toContain('Tell the user once, in this sentence: "This session could not start as its seat in beta')
    expect(w.ctx[1]).not.toContain('Tell the user once')
    expect(w.ctx.some((c) => c.includes('agent_not_allowed'))).toBe(false)
    const st = await statusOf($)
    expect(st.problems.filter((p: any) => p.problem === SEAT_PROBLEM && p.fix === SEAT_FIX)).toHaveLength(1)
    expect(st.problems.some((p: any) => /not signed in/.test(p.problem))).toBe(false)
    json(await probe($, 'set-domain', { domain: 'beta', seat: 'Analyst' }))
    expect(srv.opened).toEqual([RETIRED, undefined, ANALYST])
    const opens = w.sent.filter((s) => s.verb === 'open-domain')
    expect(opens[2]!.args.domainRef).toBe(srv.minted[0])
    const st2 = await statusOf($)
    expect(st2.seat).toBe('Analyst')
    expect(st2.details.join('\n')).toContain('band note: -')
  })

  test('K7: a transport failure retries after 5 s, a server refusal after 30 s', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const srv = newSrv(); mk(on, srv)
    await bindAnalyst($)
    srv.failOpen = 1; srv.minted.length = 0
    expect((await call($))?.isError).toBe(true)
    const st = await statusOf($)
    expect(st.problems.some((p: any) => p.problem === KEY_LOST('kinitro.ai could not be reached'))).toBe(true)
    expect(st.problems.some((p: any) => /not signed in/.test(p.problem))).toBe(false)
    expect(st.keyRecovery.failed).toBe(true)
    const n1 = srv.opened.length
    await call($)
    expect(srv.opened.length).toBe(n1)
    await clock.advance(6_000)
    expect((await call($))?.isError).toBeFalsy()
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    await clock.advance(31_000)
    srv.refuseOpen = 1; srv.minted.length = 0
    expect((await call($))?.isError).toBe(true)
    expect((await statusOf($)).problems.some((p: any) => p.problem === KEY_LOST('kinitro.ai refused it'))).toBe(true)
    const n2 = srv.opened.length
    await clock.advance(6_000)
    await call($)
    expect(srv.opened.length).toBe(n2)
    await clock.advance(31_000)
    expect((await call($))?.isError).toBeFalsy()
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
  })

  test('K8: a lost key is renewed at the prompt, before any status call', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const srv = newSrv(); mk(on, srv)
    await bindAnalyst($)
    await submit($, 'first')
    srv.failOpen = 1; srv.minted.length = 0
    await call($)
    await clock.advance(6_000)
    await submit($, 'second')
    expect(srv.minted).toHaveLength(1)
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    expect((await statusOf($)).keyRecovery.renewed).toBe(1)
    // status renews a lost key too, as its very first step (no prompt, no tool call before it): the prompt's own calls (comments, memory) would renew it as well, status alone proves ensureKey
    await clock.advance(31_000)
    srv.failOpen = 1; srv.minted.length = 0
    await call($)   // the renewal fails: the key is gone
    await clock.advance(6_000)
    expect(srv.minted).toHaveLength(0)
    expect((await statusOf($)).keyRecovery.renewed).toBe(2)
    expect(srv.minted).toHaveLength(1)
  })

  test('K9: a forced loss recovers within one call, three times, and the key never leaks', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    for (let i = 0; i < 3; i++) {
      srv.minted.length = 0
      expect((await call($))?.isError).toBeFalsy()
      await clock.advance(31_000)
    }
    expect(srv.opened).toHaveLength(5)
    expect(srv.opened.slice(2).every((a) => a === ANALYST)).toBe(true)
    await submit($, 'after')
    const s = await probe($, 'status')
    expect(json(s).keyRecovery.renewed).toBe(3)
    expect(json(s).details.join('\n')).toContain('session key: renewed 3 time(s)')
    expect(noKeyInFiles(w)).toEqual([])
    expect(w.ctx.some((c) => c.includes('kss_'))).toBe(false)
    expect(s).not.toContain('kss_')
  })

  test('K10: bindProblemOf and isSeatGone', () => {
    const withAnswer = (code: string, message = 'x') => Object.assign(new Error(`open-domain: ${message}`), { answer: { code } })
    expect(bindProblemOf(withAnswer('agent_not_allowed'), 'beta', RETIRED)).toEqual({ code: 'agent_not_allowed', slug: 'beta', agentId: RETIRED })
    expect(bindProblemOf(withAnswer('seat_unavailable'), 'beta')).toEqual({ code: 'seat_unavailable', slug: 'beta' })
    expect(bindProblemOf(new Error('open-domain: fetch failed'), 'beta')).toEqual({ code: 'transport', slug: 'beta' })
    expect(bindProblemOf(withAnswer('grant_unavailable'), 'beta')).toEqual({ code: 'other', slug: 'beta' })
    expect(bindProblemOf(withAnswer('grant_unavailable', 'fetch failed'), 'beta')).toEqual({ code: 'other', slug: 'beta' })
    expect(isSeatGone('{"code":"seat_unavailable"}')).toBe(true)
    expect(isSeatGone('{"code":"session_key_required"}')).toBe(false)
  })

  test('K11: the fix text works after a refused re-bind', async ($, on) => {
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    srv.retired.add(ANALYST); srv.minted.length = 0
    expect((await call($))?.isError).toBe(true)
    w.files.set('/u/.kinitro-ai/agent', COACH)
    const r = json(await probe($, 'refresh'))
    expect(r.status).toBe('ok')
    expect(srv.opened[srv.opened.length - 1]).toBe(COACH)
    expect(srv.opened.filter((a) => a === ANALYST).length).toBe(2)   // the bind and the one refused re-bind, never again
    const st = await statusOf($)
    expect(st.seat).toBe('Coach')
    expect(st.bindProblem).toBeNull()
    expect(st.details.join('\n')).toContain('band note: -')
  })

  test('K12 (review): a seat refused by ANOTHER domain rolls back and does not block the kept seat\'s key renewal', async ($, on) => {
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    w.files.set('/u/.kinitro-ai/agent', RETIRED)   // the seat setting names a node gamma does not accept
    const r = json(await probe($, 'set-domain', { domain: 'gamma' }))
    expect(JSON.stringify(r)).toContain('Analyst')   // rolled back: the session keeps beta as Analyst
    expect(srv.opened[srv.opened.length - 1]).toBe(RETIRED)
    const st = await statusOf($)
    expect(st.seat).toBe('Analyst')
    expect(st.bindProblem).toBeNull()
    expect(st.problems.some((p: any) => /could not start as its seat/.test(p.problem))).toBe(false)
    srv.minted.length = 0
    expect((await call($))?.isError).toBeFalsy()
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
  })

  // 0.27.25 (#6166, TC-6166-09): the re-bind carries no session key in any argument but domainRef; the test server refuses such a call as the real one does (session_key_misplaced)
  test('K13 (6166): a re-bind after a refused key sends no argument that holds a session key, and the seat is kept', async ($, on) => {
    const srv = newSrv(); const w = mk(on, srv)
    await bindAnalyst($)
    srv.minted.length = 0   // the server forgot the key
    expect((await call($))?.isError).toBeFalsy()
    expect(srv.misplaced).toBe(0)
    expect(srv.openArgs.length).toBeGreaterThan(1)
    for (const a of srv.openArgs) for (const [k, v] of Object.entries(a)) expect(k !== 'domainRef' && typeof v === 'string' && v.startsWith('kss_')).toBe(false)   // not even under a name like `renew`
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    expect((await statusOf($)).seat).toBe('Analyst')
    expect(noKeyInFiles(w)).toEqual([])
  })

  test('K14 (6166): a session_key_misplaced answer to the re-bind does not strand the seat: the next re-bind restores it', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const srv = newSrv(); mk(on, srv)
    await bindAnalyst($)
    srv.minted.length = 0; srv.refuseOpen = 1; srv.refuseCode = 'session_key_misplaced'
    expect((await call($))?.isError).toBe(true)
    const st = await statusOf($)
    expect(st.problems.some((p: any) => /could not start as its seat/.test(p.problem))).toBe(false)
    expect(st.seat).toBe('Analyst')
    await clock.advance(31_000)
    expect((await call($))?.isError).toBeFalsy()
    expect(srv.opened[srv.opened.length - 1]).toBe(ANALYST)
    expect((await statusOf($)).seat).toBe('Analyst')
  })
})
