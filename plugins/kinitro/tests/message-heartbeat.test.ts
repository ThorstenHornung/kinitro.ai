import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst } from './world'
import { HEARTBEAT_MS, LOST_LINE, addDeliveredIds, heartbeatDueAt, isStaleWake, wakeNonceOf, wakeTag } from '../hooks/register'

// 0.27.17 (PO 08.12.2026, message heartbeat): "the plugin re-triggers every 15 minutes for messages not picked up, for all external agents".
// A message counts as picked up only when a turn started for it in this session (the woken turn's prompt hook sees the wake's nonce, or the next
// turn.complete after the submit resolved, or the context block of a typed prompt). Until then each heartbeat hands it again. Messages that waited
// when the seat was bound are delivered (up to 24 h old). A lost seat is re-opened by the plugin; if that fails, ONE line goes into the context.
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const now0 = Date.now()
const iso = (msAgo: number) => new Date(now0 - msAgo).toISOString()
const row = (id: string, text: string, msAgo = 0, extra: Record<string, unknown> = {}) => ({ cursor: `${638000000000000000 + Number.parseInt(id.slice(-4), 16)}|${id}`, at: iso(msAgo), kind: 'user', sender: 'Manager', from: 'Manager', text, ...extra })
const ID1 = '11111111-1111-4111-8111-000000000001', ID2 = '11111111-1111-4111-8111-000000000002', ID3 = '11111111-1111-4111-8111-000000000003', ID4 = '11111111-1111-4111-8111-000000000004'
const SEAT = 'agent-beta'   // the seat id the test world gives domain beta (lower case: the plugin keys its stores by it)
const DELIVERED = '/u/.kinitro-ai/delivered.json'
const SEP = String.fromCharCode(10, 10)

type Srv = { rows: Array<Record<string, unknown>>; valid?: string; n: number; refuseOpen: boolean; opened: number; fetches: number }
const mk = (on: any, srv: Srv, files: [string, string][] = []) => {
  const prompts: any[] = [], ctx: string[] = []
  on('turn.complete', async () => ({ text: '' }))
  on('prompt.submit', async (_$: any, e: any) => { prompts.push(e); if (e.origin?.kind === 'composer') ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
  const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], ...files]), cwd: '/w/b', root: '/w/b', sid: 'HB1' })
  const out = (v: unknown) => ({ result: JSON.stringify(v) })
  const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })
  w.verbs = {
    'mirror-messaging': (a) => {
      if (srv.valid !== undefined && a.domainRef !== srv.valid) return refuse({ status: 'error', code: 'session_key_required', message: 'This call needs a session key. Call open-domain.' })
      if (a.action !== 'fetch') return out({ status: 'ok', rowIds: ['r1'] })
      srv.fetches++
      return out({ status: 'ok', messages: srv.rows, nextCursor: null })
    },
  }
  return { w, prompts, ctx }
}
// a server with session keys: open-domain mints a key; `valid` is the one key it accepts on mirror-messaging
const keyed = (w: any, srv: Srv) => {
  w.verbs['open-domain'] = () => {
    srv.opened++
    if (srv.refuseOpen) return { result: JSON.stringify({ status: 'error', code: 'grant_unavailable', message: 'x' }), isError: true }
    const k = `kss_hb${++srv.n}X`
    srv.valid = k
    return { result: JSON.stringify({ status: 'approved', domain: { id: 'dom-beta', name: 'beta' }, agentNode: { id: SEAT, name: 'Beta Seat' }, sessionKey: k }) }
  }
}
const newSrv = (rows: Array<Record<string, unknown>> = []): Srv => ({ rows, n: 0, refuseOpen: false, opened: 0, fetches: 0 })
const start = async ($: any) => {
  await $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' }).catch(() => undefined)
  await probe($, 'reload')
}
const wakes = (prompts: any[]) => prompts.filter((p) => p.origin?.kind === 'plugin')
const logOf = (w: any) => String(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '')
const deliveredOf = (w: any) => JSON.parse(String(w.files.get(DELIVERED) ?? '{}'))[SEAT] ?? []
const typed = ($: any, text = 'hello') => $.prompt.submit({ text, origin: { kind: 'composer' } } as any)
const tick = async (clock: any, n = 1) => { for (let i = 0; i < n; i++) await clock.advance(60_000) }

describe('message heartbeat (0.27.17, 0.27.18)', () => {
  test('HB1 (0.27.18) no double turn: a heartbeat during a woken turn longer than 15 minutes does not wake the message again; the completion of the turn delivers it', { timeoutMs: 60000 }, async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'please review item 5139')])
    const { w, prompts } = mk(on, srv)
    await start($)
    await tick(clock)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('please review item 5139')
    expect(wakeNonceOf(wakes(prompts)[0].text)).toBeDefined()
    // the submit resolved and the woken turn runs for 40 minutes (no prompt hook for the plugin's own prompt, no turn.complete yet): two heartbeats pass, no second wake
    await tick(clock, 40)
    expect(wakes(prompts)).toHaveLength(1)
    expect(logOf(w)).not.toContain('woken earlier without a turn are handed again')
    expect(deliveredOf(w)).toHaveLength(0)
    // the woken turn completes: delivered, recorded by id, and no heartbeat hands it again
    await $.turn.complete({ ...done, turnId: 'hb1', answer: 'reviewed' } as any)
    expect(deliveredOf(w)).toEqual([ID1])
    await tick(clock, 35)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('HB1d restart: a wake resolved 10 minutes before the restart is not handed again before 15 minutes have passed since its resolution, then once per heartbeat', { timeoutMs: 60000 }, async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const inbox = { seat: SEAT, boundAt: iso(3_600_000), cursor: '638000000000000001|' + ID1, messages: [{ at: iso(1_500_000), from: 'Manager', text: 'nobody picks me up', id: ID1, told: true, wake: 'oldwake2', wokenAt: now0 - 10 * 60000 }] }
    const { prompts } = mk(on, newSrv([]), [[sf('/w/b/.kinitro-ai-inbox.json', 'HB1'), JSON.stringify(inbox)]])
    await start($)
    await tick(clock)       // the first heartbeat: resolved 11 minutes ago
    expect(wakes(prompts)).toHaveLength(0)
    await tick(clock, 15)   // the next heartbeat (minute 16): 26 minutes
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('Repeat 1')
  })

  test('HB1e (0.27.18) the wake step checks the persisted delivered ids: a message in the inbox that another session of the seat delivered is not woken', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const inbox = { seat: SEAT, boundAt: iso(3_600_000), cursor: '638000000000000002|' + ID2, messages: [{ at: iso(120_000), from: 'Manager', text: 'taken by the other session', id: ID1 }, { at: iso(60_000), from: 'Manager', text: 'still open', id: ID2 }] }
    const { w, prompts } = mk(on, newSrv([]), [[sf('/w/b/.kinitro-ai-inbox.json', 'HB1'), JSON.stringify(inbox)], [DELIVERED, JSON.stringify({ [SEAT]: [ID1] })]])
    await start($)
    await tick(clock)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('still open')
    expect(wakes(prompts)[0].text).not.toContain('taken by the other session')
    expect(logOf(w)).toContain('inbox wake: 1 message(s) already delivered to a turn are not woken again')
  })

  test('HB1b the woken turn\'s own prompt (the nonce in its text) confirms the wake; the next heartbeat hands nothing again', { timeoutMs: 60000 }, async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'one message')])
    const { w, prompts } = mk(on, srv)
    await start($)
    await tick(clock)
    const nonce = wakeNonceOf(wakes(prompts)[0].text)!
    await $.prompt.submit({ text: `New messages ...${wakeTag(nonce)}`, origin: { kind: 'task-notification' } } as any)   // the host runs the woken prompt through the hooks
    expect(deliveredOf(w)).toEqual([ID1])
    await tick(clock, 32)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('HB1c restart: a message woken before a restart whose turn never started is handed again by the first heartbeat of the new module', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const inbox = { seat: SEAT, boundAt: iso(3_600_000), cursor: '638000000000000001|' + ID1, messages: [{ at: iso(1_500_000), from: 'Manager', text: 'woken before the restart', id: ID1, told: true, wake: 'oldwake1', wokenAt: now0 - 20 * 60000 }] }
    const srv = newSrv([])
    const { prompts } = mk(on, srv, [[sf('/w/b/.kinitro-ai-inbox.json', 'HB1'), JSON.stringify(inbox)]])
    await start($)
    await tick(clock)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('woken before the restart')
    expect(wakes(prompts)[0].text).toContain('Repeat 1')
  })

  test('HB2 backlog at bind: a message that waited 2 h when the session bound is delivered; one older than 24 h and one the seat already answered are not', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([
      row(ID4, 'two days old', 48 * 3_600_000),
      row(ID3, 'answered before this session', 3 * 3_600_000),
      row('22222222-2222-4222-8222-000000000009', 'the seat answers', 2.5 * 3_600_000, { kind: 'final', sender: 'Beta Seat', from: 'Beta Seat' }),
      row(ID2, 'waiting since two hours', 2 * 3_600_000),
    ])
    const { w, prompts } = mk(on, srv)
    await start($)
    await tick(clock)
    expect(wakes(prompts)).toHaveLength(1)
    const t = wakes(prompts)[0].text as string
    expect(t).toContain('waiting since two hours')
    expect(t).toContain('(1)')
    expect(t).not.toContain('two days old')
    expect(t).not.toContain('answered before this session')
    expect(logOf(w)).toContain('inbox: 2 backlog message(s) already answered by the seat skipped')   // the 2-day-old one is followed by the answer too
  })

  test('HB3 no duplicate turn: a message delivered once (the store survives a restart and is shared by the seat\'s sessions) never starts a second turn; the store is bounded', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'delivered in an earlier session', 600_000), row(ID2, 'new one', 60_000)])
    const { w, prompts } = mk(on, srv, [[DELIVERED, JSON.stringify({ [SEAT]: [ID1] })]])
    await start($)
    await tick(clock)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('new one')
    expect(wakes(prompts)[0].text).not.toContain('delivered in an earlier session')
    await $.turn.complete({ ...done, turnId: 'hb3', answer: 'ok' } as any)
    expect(deliveredOf(w)).toEqual([ID1, ID2])
    await tick(clock, 40)   // the server keeps serving both: heartbeats and fetches never wake again
    expect(wakes(prompts)).toHaveLength(1)
    // bounded: 500 ids per seat, 20 seats
    let all: Record<string, string[]> = {}
    for (let s = 0; s < 25; s++) all = addDeliveredIds(all, `seat-${s}`, [`id-${s}`])
    for (let i = 0; i < 600; i++) all = addDeliveredIds(all, 'seat-24', [`x-${i}`])
    expect(Object.keys(all)).toHaveLength(20)
    expect(all['seat-24']).toHaveLength(500)
    expect(all['seat-24']![499]).toBe('x-599')
  })

  test('HB3b a typed prompt that receives the messages as context delivers them: no wake follows for them', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'read in the typed turn', 30_000)])
    const { w, prompts, ctx } = mk(on, srv)
    await start($)
    await typed($)
    expect(ctx[ctx.length - 1]).toContain('read in the typed turn')
    expect(deliveredOf(w)).toEqual([ID1])
    await tick(clock, 20)
    expect(wakes(prompts)).toHaveLength(0)
  })

  test('HB4 session_key_required: the plugin re-opens the seat by itself, retries once, and the message arrives', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'after the key was lost', 30_000)])
    const { w, prompts } = mk(on, srv)
    keyed(w, srv)
    await start($)
    const opened = srv.opened
    expect(opened).toBeGreaterThan(0)
    srv.valid = 'kss_revoked'   // the server forgot this session's key
    await tick(clock)
    expect(srv.opened).toBe(opened + 1)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('after the key was lost')
    expect(logOf(w)).not.toContain('connection to the seat is lost')
  })

  test('HB5 the seat cannot be re-opened: ONE line in the context, at most once per heartbeat; gone when the seat is back', { timeoutMs: 60000 }, async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([])
    const { w, ctx } = mk(on, srv)
    keyed(w, srv)
    await start($)
    srv.valid = 'kss_revoked'; srv.refuseOpen = true
    await tick(clock)
    expect(logOf(w)).toContain('heartbeat: the connection to the seat is lost')
    await typed($)
    await typed($, 'and again')
    const lines = () => ctx.join(SEP).split(LOST_LINE).length - 1
    expect(ctx[ctx.length - 2]).toContain(LOST_LINE)
    expect(lines()).toBe(1)
    await tick(clock, 5)
    await typed($, 'still within the same heartbeat')
    expect(lines()).toBe(1)
    await tick(clock, 11)   // the next heartbeat: still lost, said once more
    await typed($, 'next heartbeat')
    expect(lines()).toBe(2)
    expect(JSON.parse(await probe($, 'status')).heartbeat.connectionLostSince).not.toBeNull()
    srv.refuseOpen = false   // the server accepts the seat again: the next heartbeat re-opens it and the line stops
    await tick(clock, 16)
    await typed($, 'after recovery')
    expect(lines()).toBe(2)
    expect(logOf(w)).toContain('heartbeat: the connection to the seat is back')
  })

  test('HB6 mirror off: no heartbeat fetch and no wake', async ($, on) => {
    const clock = mock.clock(on, { now: now0 })
    const srv = newSrv([row(ID1, 'should not arrive while off', 30_000)])
    const { prompts } = mk(on, srv)
    await start($)
    await probe($, 'mirror', { value: 'off' })
    const before = srv.fetches
    await tick(clock, 16)
    expect(srv.fetches).toBe(before)
    expect(wakes(prompts)).toHaveLength(0)
  })

  test('HB7 the pure rules: heartbeat due every 15 min or when marked; a stale wake is one 15 min old, not done, not pending', () => {
    expect(heartbeatDueAt(1000, undefined, false)).toBe(true)
    expect(heartbeatDueAt(HEARTBEAT_MS - 1, 0, false)).toBe(false)
    expect(heartbeatDueAt(HEARTBEAT_MS, 0, false)).toBe(true)
    expect(heartbeatDueAt(5, 0, true)).toBe(true)
    const m = { told: true, wake: 'abcd', wokenAt: 0 }
    expect(isStaleWake(m, HEARTBEAT_MS)).toBe(true)
    expect(isStaleWake(m, HEARTBEAT_MS - 1)).toBe(false)
    expect(isStaleWake({ ...m, done: true }, HEARTBEAT_MS)).toBe(false)
    expect(isStaleWake(m, HEARTBEAT_MS, 'abcd')).toBe(false)
    expect(isStaleWake(m, HEARTBEAT_MS * 4, undefined, new Set(['abcd']))).toBe(false)   // 0.27.18: resolved in this module: its turn may be running
    expect(isStaleWake(m, HEARTBEAT_MS, undefined, new Set(['other']))).toBe(true)
  })
})
