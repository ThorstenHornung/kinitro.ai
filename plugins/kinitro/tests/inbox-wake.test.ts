import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst } from './world'
import { wakeText, isOwnSeatMessage, classifyInboxMessage, receiptMessageId, wakeHealthOf, armWakeTimer, BACKLOG_MS } from '../hooks/register'

// Item 4.2.1-4945 (PO 26.11.2026): a message that arrives in the agent's kinitro.ai chat while the Claude Code session is idle starts
// a turn of its own: after the background inbox fetch, the plugin submits one prompt with every new message. Not while a turn runs,
// never in an inert session; a message is given to the agent once.
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const MSG = { at: new Date().toISOString(), from: 'Manager', text: 'please look at item 4855' }
const mk = (on: any, inbox: Array<Record<string, unknown>>, always = false) => {
  const prompts: any[] = []
  on('turn.complete', async () => ({ text: '' }))
  const sub: { mode: 'ok' | 'pending' | 'reject'; calls: number; release?: () => void } = { mode: 'ok', calls: 0 }   // 0.27.16: how the host answers the wake submit
  on('prompt.submit', async (_$: any, e: any) => { if (e.origin?.kind === 'plugin') { sub.calls++; if (sub.mode === 'pending') await new Promise<void>((r) => { sub.release = r }); else if (sub.mode === 'reject') { sub.mode = 'ok'; throw new Error('host refused the prompt') } } prompts.push(e); return { text: e.text } })
  const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'S9' })
  const gate = { open: true, served: false }   // open=false holds the messages back until the test opens it
  w.verbs = {
    'mirror-messaging': (args) => {
      if (args.action !== 'fetch') return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }
      const messages = (gate.served && !always) || !gate.open ? [] : inbox
      if (gate.open) gate.served = true
      return { result: JSON.stringify({ status: 'ok', messages, nextCursor: 'c1' }) }
    },
  }
  return { w, prompts, gate, sub }
}
const start = async ($: any) => {
  await $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' }).catch(() => undefined)
  await probe($, 'reload')
}
const wakes = (prompts: any[]) => prompts.filter((p) => p.origin?.kind === 'plugin')

describe('inbox wake (item 4.2.1-4945)', () => {
  test('W1: a new chat message wakes an idle session with one prompt that carries it', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts } = mk(on, [MSG, { ...MSG, text: 'and 4856 too' }])
    await start($)
    await clock.advance(61_000)
    const w = wakes(prompts)
    expect(w).toHaveLength(1)
    expect(w[0].text).toContain('please look at item 4855')
    expect(w[0].text).toContain('and 4856 too')
    expect(w[0].text).toContain('(2)')
    await $.turn.complete({ ...done, turnId: 'w1', answer: 'looked' } as any)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)   // given once: no second wake for the same messages
  })

  test('W34 (H1 a): a wake submit that stays pending behind a running turn is never submitted again; it resolves without a duplicate wake', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts, sub } = mk(on, [MSG])
    sub.mode = 'pending'
    await start($)
    await clock.advance(61_000)
    expect(sub.calls).toBe(1)
    for (let i = 0; i < 5; i++) await clock.advance(60_000)   // 5 more simulated minutes pending
    expect(sub.calls).toBe(1)
    sub.mode = 'ok'; sub.release!()
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(sub.calls).toBe(1)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('W35 (H1 b): a rejected wake submit un-tells the messages and the next tick wakes once', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts, sub } = mk(on, [MSG])
    sub.mode = 'reject'
    await start($)
    await clock.advance(61_000)
    expect(sub.calls).toBe(1)
    expect(wakes(prompts)).toHaveLength(0)
    await clock.advance(61_000)
    expect(sub.calls).toBe(2)
    expect(wakes(prompts)).toHaveLength(1)
    await clock.advance(61_000)
    expect(sub.calls).toBe(2)
  })

  test('W36 (H1 c): a submit pending past 15 minutes is released, its messages are told again, the log and status say so', { timeoutMs: 30000 }, async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, prompts, sub } = mk(on, [MSG])
    sub.mode = 'pending'
    await start($)
    await clock.advance(61_000)
    for (let i = 0; i < 13; i++) await clock.advance(60_000)
    expect(sub.calls).toBe(1)   // not yet 15 minutes
    const logOf = () => String(w.files.get(kst('/w/b/kinitro-ai.S9.log')))
    for (let i = 0; i < 4 && !logOf().includes('wake submit hung'); i++) await clock.advance(60_000)   // past the ceiling: released at once, no new submit in that tick
    sub.mode = 'ok'
    expect(logOf()).toContain('wake submit hung 15 min')
    expect(JSON.stringify(JSON.parse(await probe($, 'status')).problems)).toContain('hung for 15 minutes')
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)   // the next tick wakes again
  })

  test('W2: a message that arrives during a running turn is queued at once as its own prompt (0.27.2), given once', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts, gate } = mk(on, [MSG])
    gate.open = false   // the message arrives only after the typed prompt has started its turn
    await start($)
    await $.prompt.submit({ text: 'working on something', origin: { kind: 'composer' } } as any)
    gate.open = true
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('please look at item 4855')
    await $.turn.complete({ ...done, turnId: 't1', answer: 'done' } as any)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('W3: the wake text names the count, the sender and the time', async () => {
    const t = wakeText([MSG as any])
    expect(t).toContain('(1)')
    expect(t).toContain(`${MSG.at.slice(0, 16).replace('T', ' ')} (Manager) please look at item 4855`)
  })

  // 0.27.5: the wake hands over only what arrived after the current seat was bound; an old backlog never starts a turn
  const OLD = [1, 2, 3].map((i) => ({ at: `2026-11-2${3 + (i % 2)}T1${i}:00:00Z`, from: 'Manager', text: `old chat ${i}` }))
  const logOf = (w: any) => String(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '')
  const skipLines = (w: any) => logOf(w).split('\n').filter((l) => l.includes('old message(s) skipped'))

  test('W4: a rebind to another seat with a backlog of old messages gives no wake and one log line', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, prompts } = mk(on, OLD, true)   // the server serves the backlog on every fetch, cursor or not
    await start($)
    await probe($, 'set-domain', { domain: 'alpha' })
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
    expect(skipLines(w)).toHaveLength(1)
    expect(skipLines(w)[0]).toContain('inbox wake: 3 old message(s) skipped')
  })

  test('W5: a new message after the rebind wakes once, the old ones stay out', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const msgs: Array<Record<string, unknown>> = [...OLD]
    const { prompts } = mk(on, msgs, true)
    await start($)
    await probe($, 'set-domain', { domain: 'alpha' })
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
    msgs.push({ ...MSG, text: 'fresh after the rebind' })
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('fresh after the rebind')
    expect(wakes(prompts)[0].text).not.toContain('old chat')
    expect(wakes(prompts)[0].text).toContain('(1)')
    await $.turn.complete({ ...done, turnId: 'w5', answer: 'ok' } as any)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('W6: 25 new messages give one wake that lists 20 and names 25', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const many = Array.from({ length: 25 }, (_, i) => ({ ...MSG, text: `batch m${String(i + 1).padStart(2, '0')}` }))
    const { prompts } = mk(on, many)
    await start($)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    const t = wakes(prompts)[0].text as string
    expect(t).toContain('(25)')
    expect(t).toContain('read-chat-tail')
    expect(t.match(/batch m\d\d/g)).toHaveLength(20)
    expect(t).toContain('batch m25')
    expect(t).not.toContain('batch m05')
  })

  test('W7: rebind A to B to A with a server that keeps serving the backlog: old messages never come back, nothing is told twice', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts } = mk(on, OLD, true)
    await start($)
    for (const d of ['beta', 'alpha', 'beta', 'alpha', 'beta']) {
      if (d !== 'beta' || prompts.length) await probe($, 'set-domain', { domain: d })
      await clock.advance(61_000)
      await $.turn.complete({ ...done, turnId: `w7${d}`, answer: 'ok' } as any)
    }
    expect(wakes(prompts)).toHaveLength(0)
  })

  test('W8: the context block of a typed prompt after a rebind skips the old messages and caps at 20', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const many = Array.from({ length: 25 }, (_, i) => ({ ...MSG, text: `batch m${String(i + 1).padStart(2, '0')}` }))
    const { prompts } = mk(on, [...OLD, ...many], true)
    await start($)
    await probe($, 'set-domain', { domain: 'alpha' })
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    const typed = prompts.filter((p) => p.origin?.kind !== 'plugin').pop()
    const ctx = (typed?.context ?? []).join('\n')
    expect(ctx).not.toContain('old chat')
    expect(ctx).toContain('(25)')
    expect(String(ctx).match(/batch m\d\d/g)).toHaveLength(20)
    void clock
  })

  test('W9: an inbox file from an older version (no seat, old untold messages, a cursor) in a session started days ago is not handed over', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const msgs: Array<Record<string, unknown>> = [...OLD]
    const { w, prompts } = mk(on, msgs, true)
    w.files.set('/u/.kinitro-ai/sessions/S9.json', JSON.stringify({ sessionId: 'S9', home: '/w/b', domain: 'beta', startedAt: '2026-11-22T09:00:00Z' }))
    w.files.set(sf('/w/b/.kinitro-ai-inbox.json', w.sid), JSON.stringify({ cursor: 'c0', messages: OLD.map((m) => ({ ...m })) }))   // written by 0.27.4: no seat, nothing told
    await start($)
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    const typed = prompts.filter((p) => p.origin?.kind !== 'plugin').pop()
    expect((typed?.context ?? []).join(' ')).not.toContain('old chat')
    msgs.push({ ...MSG, text: 'fresh after the upgrade' })
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('fresh after the upgrade')
    expect(wakes(prompts)[0].text).not.toContain('old chat')
  })

  // 0.27.8: the live server answers nextCursor null on every fetch (also with messages), each message carries its own cursor, and a fetch
  // without cursor starts from now. The plugin keeps the last message's cursor and starts at the bind time.
  const ticksToMs = (c: string) => Number(BigInt(c.split('|')[0]!) / 10000n - 62135596800000n)
  test('W10: nextCursor null with messages that carry cursors: the next fetch passes the last message cursor, nothing is woken twice', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const t0 = Date.now() + 1000
    const served = [
      { ...MSG, at: new Date(t0).toISOString(), text: 'first', cursor: '639312970811503490|a0f58292-0000-0000-0000-000000000001' },
      { ...MSG, at: new Date(t0 + 1).toISOString(), text: 'second', cursor: '639312970811503500|a0f58292-0000-0000-0000-000000000002' },
    ]
    const calls: Array<string | undefined> = []
    const { w, prompts } = mk(on, [])
    w.verbs = {
      'mirror-messaging': (args) => {
        if (args.action !== 'fetch') return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }
        calls.push(args.cursor as string | undefined)
        const i = served.findIndex((m) => m.cursor === args.cursor)
        const messages = args.cursor ? served.slice(i + 1) : []
        return { result: JSON.stringify({ status: 'ok', messages: i < 0 && args.cursor ? served : messages, nextCursor: null }) }
      },
    }
    await start($)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('(2)')
    await $.turn.complete({ ...done, turnId: 'w10', answer: 'ok' } as any)
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(calls[1]).toBe(served[1]!.cursor)
    expect(calls[2]).toBe(served[1]!.cursor)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('W11 (changed in 0.27.17): an empty inbox file without cursor: the first fetch passes a cursor at the bind time minus the backlog window (24 h), not none', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const calls: Array<string | undefined> = []
    const { w } = mk(on, [])
    w.verbs = {
      'mirror-messaging': (args) => {
        if (args.action !== 'fetch') return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }
        calls.push(args.cursor as string | undefined)
        return { result: JSON.stringify({ status: 'ok', messages: [], nextCursor: null }) }
      },
    }
    w.files.set(sf('/w/b/.kinitro-ai-inbox.json', w.sid), JSON.stringify({ messages: [] }))
    await start($)
    await clock.advance(61_000)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0]).toMatch(/^d+|00000000-0000-0000-0000-000000000000$/)
    const boundAt = Date.parse(JSON.parse(String(w.files.get(sf('/w/b/.kinitro-ai-inbox.json', w.sid)))).boundAt)
    expect(Number.isFinite(boundAt)).toBe(true)
    expect(ticksToMs(calls[0]!)).toBe(boundAt - BACKLOG_MS)
    expect(calls[1] ?? calls[0]).toBeDefined()
  })
})

// 0.27.9 (PO 01.12.2026, item 4.2.1-5068): only messages of OTHER seats and of people wake the session; the turns of another session
// bound to the same seat (mirrored into the same chat) are skipped, so two sessions on one seat no longer wake each other.
describe('own-seat filter (item 4.2.1-5068)', () => {
  const seatLog = (w: any) => String(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '')
  const OWN = 'name-agent-beta'   // the seat name the test world gives the bound seat (the status line shows it)
  const OWNROW = '00000000-0000-0000-0000-00000000000'   // own-seat rows in the true payload shape: cursor, at, kind, sender, text, truncated (no from)

  test('W9: isOwnSeatMessage matches the sender node id first, else the seat name, case-insensitive', async () => {
    expect(isOwnSeatMessage({ from: 'Architect' }, ['agent-beta'], 'Architect')).toBe(true)
    expect(isOwnSeatMessage({ from: 'architect ' }, [undefined], 'Architect')).toBe(true)
    expect(isOwnSeatMessage({ from: 'Manager' }, ['agent-beta'], 'Architect')).toBe(false)
    expect(isOwnSeatMessage({ from: 'Thorsten' }, ['agent-beta'], 'Architect')).toBe(false)
    expect(isOwnSeatMessage({ from: 'Architect', agentNodeId: 'agent-other' }, ['agent-beta'], 'Architect')).toBe(false)   // the id wins over the name
    expect(isOwnSeatMessage({ from: 'Voice', senderAgentNodeId: 'AGENT-BETA' }, ['agent-beta'], 'Architect')).toBe(true)
    expect(isOwnSeatMessage({ from: 'Architect' }, [], undefined)).toBe(false)   // no own seat known: nothing is skipped
    expect(isOwnSeatMessage({}, ['agent-beta'], 'Architect')).toBe(false)
  })

  test('W10: a message of the own seat does not wake; a message of another seat in the same fetch does', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, prompts } = mk(on, [{ cursor: `639000000000000001|${OWNROW}1`, at: MSG.at, kind: 'agent', sender: OWN, text: 'echo of my own turn', truncated: false }, { ...MSG, from: 'Manager', text: 'please look at item 4855' }])
    await start($)
    await clock.advance(61_000)
    const ws = wakes(prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('please look at item 4855')
    expect(ws[0].text).not.toContain('echo of my own turn')
    expect(ws[0].text).toContain('(1)')
    expect(seatLog(w)).toContain("1 message(s) of this session's own seat skipped")
  })

  test('W11: only own-seat messages give no wake at all, also on later fetches', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { prompts } = mk(on, [{ cursor: `639000000000000001|${OWNROW}2`, at: MSG.at, kind: 'agent', sender: OWN, text: 'echo one', truncated: false }, { cursor: `639000000000000002|${OWNROW}3`, at: MSG.at, kind: 'final', sender: OWN.toUpperCase(), text: 'echo two', truncated: false }], true)
    await start($)
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
  })
})

// 0.27.10 (PO 01.12.2026, item 4.2.1-5068): the bind time of a fresh inbox file is now, never the start of the session. A session started days
// ago (resumed, reloaded, or one whose per-session inbox file is new) no longer takes the whole old backlog as new messages.
describe('no backlog after a reload (item 4.2.1-5068)', () => {
  const OLD2 = [1, 2, 3].map((i) => ({ at: `2026-10-20T1${i}:00:00Z`, from: 'Manager', text: `october chat ${i}` }))
  const startedLongAgo = (w: any) => w.files.set('/u/.kinitro-ai/sessions/S9.json', JSON.stringify({ sessionId: 'S9', home: '/w/b', domain: 'beta', startedAt: '2026-10-20T09:00:00Z' }))

  test('W12: a session started weeks ago with a new, empty inbox file and a server that serves an old backlog: no wake, no context block; a newer message wakes once', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const msgs: Array<Record<string, unknown>> = [...OLD2]
    const { w, prompts } = mk(on, msgs, true)
    startedLongAgo(w)
    await start($)
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    const typed = prompts.filter((p) => p.origin?.kind !== 'plugin').pop()
    expect((typed?.context ?? []).join(' ')).not.toContain('october chat')
    msgs.push({ ...MSG, text: 'fresh after the bind' })
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('fresh after the bind')
    expect(wakes(prompts)[0].text).not.toContain('october chat')
    await $.turn.complete({ ...done, turnId: 'w12', answer: 'ok' } as any)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
  })

  test('W13: after /reload-plugins in that session the backlog stays out and a newer message still wakes once', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const msgs: Array<Record<string, unknown>> = [...OLD2]
    const { w, prompts } = mk(on, msgs, true)
    startedLongAgo(w)
    await start($)
    await clock.advance(61_000)
    await probe($, 'reload')
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(0)
    msgs.push({ ...MSG, text: 'fresh after the reload' })
    await clock.advance(61_000)
    expect(wakes(prompts)).toHaveLength(1)
    expect(wakes(prompts)[0].text).toContain('fresh after the reload')
    expect(wakes(prompts)[0].text).not.toContain('october chat')
  })
})


// 0.27.11 (item 4.2.1-5202): a message of ANOTHER session on this seat (written with send-agent-message or sent from a page) wakes the session;
// the mirrored turns of that session (answers) and this session's own sends do not. The fetch carries cursor, at, kind, sender, text only.
describe('sibling sessions of one seat (item 4.2.1-5202)', () => {
  const OWN = 'name-agent-beta'
  const G = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
  const FRAME = (t: string) => `[AGENT-NACHRICHT von '${OWN}' (seat 11111111-2222-3333-4444-555555555555)] Eine andere Agentin schreibt Dir. Deine Antwort in diesem Kapitel erreicht sie nicht von selbst: antworte ihr mit send-agent-message({seat:'11111111-2222-3333-4444-555555555555', body:'...'}), dann kommt die Antwort im Chat ihres Sitzes an.\n\n${t}`
  const ticks = (ms: number) => ((BigInt(Math.floor(ms)) + 62135596800000n) * 10000n).toString()
  // a fake chapter: rows with the fetch payload fields; append mirrors an answer as the server does (kind agent, sender = the seat), fetch skips the rows of the asking session
  const chapterWorld = (on: any) => {
    const rows: any[] = []
    let n = 0
    const push = (r: Record<string, unknown>) => { n++; rows.push({ at: new Date().toISOString(), cursor: `${ticks(Date.now() + n)}|${G(n)}`, ...r }); return G(n) }
    const { w, prompts } = mk(on, [])
    w.verbs = {
      'mirror-messaging': (args) => {
        if (args.action === 'append') { if (args.answer) push({ kind: 'agent', sender: OWN, text: args.answer, _sid: args.sessionId }); return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) } }
        const after = args.cursor ? BigInt(String(args.cursor).split('|')[0]!) : 0n
        const messages = rows.filter((r) => r._sid !== args.sessionId && BigInt(String(r.cursor).split('|')[0]!) > after).map(({ _sid, ...m }) => m)
        return { result: JSON.stringify({ status: 'ok', messages, nextCursor: null }) }
      },
      'send-agent-message': (args) => ({ result: JSON.stringify({ status: 'ok', messageId: push({ kind: 'user', sender: OWN, text: FRAME(String(args.body)) }), delivered: 'stored' }) }),
    }
    return { w, prompts, push, rows }
  }
  const sibling = (text: string) => ({ kind: 'user', sender: OWN, text: FRAME(text) })
  const idle = async (clock: any, $: any, prompts: any[], minutes: number, seen = { n: 0 }) => {
    for (let i = 0; i < minutes; i++) {
      await clock.advance(61_000)
      const ws = wakes(prompts)
      if (ws.length > seen.n) { seen.n = ws.length; await $.turn.complete({ ...done, turnId: `idle${ws.length}`, answer: `answer ${ws.length}` } as any) }
    }
  }

  test('W14: a message another session of this seat wrote with send-agent-message wakes the idle session, named as the own seat', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    c.push(sibling('voice session: please look at 5202'))
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('voice session: please look at 5202')
    expect(ws[0].text).toContain(`(${OWN} (your own seat, another session))`)   // the line of the message names where it came from
    expect(ws[0].text).toContain('do not answer it with send-agent-message')   // and the note says what to do with it
  })

  test('W15: the mirrored turns of a sibling session (answers, kinds agent and final, sender = the seat) do not wake', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    c.push({ kind: 'agent', sender: OWN, text: 'sibling answer one', _sid: 'voice-1' })
    c.push({ kind: 'final', sender: OWN, text: 'sibling answer two', _sid: 'voice-1' })
    c.push({ kind: 'agent', sender: null, text: 'a prompt another agent sent to the sibling', _sid: 'voice-1' })
    await clock.advance(61_000)
    await clock.advance(61_000)
    expect(wakes(c.prompts)).toHaveLength(0)
  })

  test('W16: a message of a person (a page Send) wakes; it is not marked as the own seat', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    c.push({ kind: 'user', sender: 'Thorsten', text: 'from the User Collaboration page' })
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('(Thorsten) from the User Collaboration page')
    expect(ws[0].text).not.toContain('your own seat, another session')
  })

  test('W17: this session own send-agent-message (the receipt messageId) comes back through the fetch and does not wake; a sibling message in the same fetch does', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    await ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__send-agent-message', seat: OWN, body: 'my own hand-over' })
    expect(c.rows.map((r) => r.text).join('|')).toContain('my own hand-over')
    c.push(sibling('the voice session answers'))
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('the voice session answers')
    expect(ws[0].text).not.toContain('my own hand-over')
  })

  test('W18: two sessions on one seat, each answering what it is woken for: one wake, then silence (the echo of item 5068 does not return)', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    c.push(sibling('voice session: check 5202'))
    const seen = { n: 0 }
    await idle(clock, $, c.prompts, 2, seen)           // wake 1, this session answers: its answer is mirrored (kind agent, sender = the seat)
    c.push({ kind: 'agent', sender: OWN, text: 'voice session answers its own turn', _sid: 'voice-1' })   // the sibling answers: mirrored the same way
    await idle(clock, $, c.prompts, 10, seen)
    expect(wakes(c.prompts)).toHaveLength(1)
    expect(c.rows.filter((r) => r._sid === 'S9')).toHaveLength(1)   // this session did answer once
  })

  test('W19: a sibling that keeps sending agent messages wakes this session at most 3 times in 10 minutes; the held ones come with the next prompt', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    const seen = { n: 0 }
    for (let i = 1; i <= 6; i++) { c.push(sibling(`ping ${i}`)); await idle(clock, $, c.prompts, 1, seen) }
    expect(wakes(c.prompts)).toHaveLength(3)
    await $.prompt.submit({ text: 'what is waiting?', origin: { kind: 'composer' } } as any)
    const typed = c.prompts.filter((p) => p.origin?.kind !== 'plugin').pop()
    const ctx = (typed?.context ?? []).join('\n')
    expect(ctx).toContain('ping 4')
    expect(ctx).toContain('ping 6')
    expect(ctx).not.toContain('ping 1\n')
  })

  test('W20: classifyInboxMessage on the payload shapes', async () => {
    const ids = ['agent-beta'], sends = new Set([G(5)])
    const v = (m: any, sid = 'S9') => classifyInboxMessage(m, ids, 'Architect', sid, sends)
    expect(v({ kind: 'user', sender: 'Architect', text: 't', cursor: `1|${G(1)}` })).toBe('sibling')
    expect(v({ kind: 'user', sender: 'Architect', text: 't', cursor: `1|${G(5)}` })).toBe('drop')              // own send
    expect(v({ kind: 'user', sender: 'Architect', text: 't', cursor: `1|${G(5).toUpperCase()}` })).toBe('drop') // case-insensitive
    expect(v({ kind: 'user', sender: 'Old seat name', text: 't', cursor: `1|${G(5)}` })).toBe('drop')            // own send, also when the sender name does not match the seat
    expect(v({ kind: 'agent', sender: 'Architect', text: 't' })).toBe('drop')
    expect(v({ kind: 'final', sender: 'Architect', text: 't' })).toBe('drop')
    expect(v({ kind: 'agent', sender: null, text: 't' })).toBe('drop')                                           // a mirrored agent prompt of a sibling
    expect(v({ kind: 'user', sender: 'Thorsten', text: 't' })).toBe('wake')
    expect(v({ kind: 'user', sender: 'Manager', text: 't' })).toBe('wake')
    expect(v({ kind: 'notice', sender: null, text: 't' })).toBe('wake')
    expect(v({ from: 'Architect', text: 't' })).toBe('drop')                                                     // no kind (older shape): the 0.27.9 rule
    expect(v({ from: 'Manager', text: 't' })).toBe('wake')
    expect(v({ kind: 'user', sender: 'Thorsten', sessionId: 'S9' })).toBe('drop')                                // own mirrored turn, if a server names the session
    expect(v({ kind: 'user', sender: 'Architect', text: 't' })).toBe('sibling')                                  // no cursor: no row id, never taken for an own send
    expect(v({ kind: 'user', sender: 'architect', text: 't', cursor: `1|${G(1)}` })).toBe('sibling')             // the seat name is matched case-insensitively
    // the receipt's messageId, before item 5093 (chapterId and chapterName) and after it (redacted: no chapter), and on an error answer that kept the row
    expect(receiptMessageId(JSON.stringify({ status: 'ok', deliveredTo: { chapterId: G(9), chapterName: 'c' }, messageId: G(5).toUpperCase(), jobId: null }))).toBe(G(5))
    expect(receiptMessageId(JSON.stringify({ status: 'ok', deliveredTo: { chapterResolution: 'outside-session' }, messageId: G(6), delivered: 'stored' }))).toBe(G(6))
    expect(receiptMessageId(JSON.stringify({ status: 'error', code: 'quota_exceeded', messageId: G(7) }))).toBe(G(7))
    expect(receiptMessageId(JSON.stringify({ status: 'error', code: 'agent_send_forbidden' }))).toBeUndefined()
  })

  test('W21: a fetch that runs while this session own send is in flight (row committed, receipt not yet noted) does not wake for it, nor does a later one', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    const send = c.w.verbs!['send-agent-message']!
    let committed: () => void = () => undefined, release: () => void = () => undefined
    const stored = new Promise<void>((r) => { committed = r }), held = new Promise<void>((r) => { release = r })
    c.w.verbs!['send-agent-message'] = async (args) => { const out = send(args); committed(); await held; return out }   // the server stores the row, the receipt comes later
    await start($)
    const call = ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__send-agent-message', seat: OWN, body: 'my own hand-over' })
    await stored
    await clock.advance(61_000)          // the poll fetches the own row before the receipt is noted
    const inboxNow = JSON.parse(String(c.w.files.get(sf('/w/b/.kinitro-ai-inbox.json', c.w.sid))))
    expect(inboxNow.messages.filter((m: any) => String(m.text).includes('my own hand-over') && !m.told)).toHaveLength(1)   // the race did happen: the row is in, untold
    expect(wakes(c.prompts)).toHaveLength(0)
    release()
    await call
    await clock.advance(61_000)          // the receipt is noted now: the stored row is told without a wake
    expect(wakes(c.prompts)).toHaveLength(0)
    c.push(sibling('the voice session writes'))
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('the voice session writes')
    expect(ws[0].text).not.toContain('my own hand-over')
  })

  test('W22: a send that throws releases the in-flight hold in finally; a later sibling message wakes', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    c.w.verbs!['send-agent-message'] = async () => { throw new Error('network down') }
    await start($)
    await ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__send-agent-message', seat: OWN, body: 'x' }).catch(() => undefined)
    c.push(sibling('after the failed send'))
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('after the failed send')
  })

  test('W23: a refusal without messageId releases the in-flight hold; a later sibling message wakes', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    c.w.verbs!['send-agent-message'] = () => ({ result: JSON.stringify({ status: 'error', code: 'agent_send_forbidden' }) })
    await start($)
    await ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__send-agent-message', seat: OWN, body: 'x' })
    c.push(sibling('after the refusal'))
    await clock.advance(61_000)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(1)
    expect(ws[0].text).toContain('after the refusal')
  })

  test('W24: cap delivery path 2: a held sibling message wakes once the oldest of 3 wakes is 10 minutes old', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const c = chapterWorld(on)
    await start($)
    const seen = { n: 0 }
    for (let i = 1; i <= 4; i++) { c.push(sibling(`ping ${i}`)); await idle(clock, $, c.prompts, 1, seen) }
    expect(wakes(c.prompts)).toHaveLength(3)
    await idle(clock, $, c.prompts, 9, seen)
    const ws = wakes(c.prompts)
    expect(ws).toHaveLength(4)
    expect(ws[3].text).toContain('ping 4')
  })
})

// Item 4.2.1-5287 (plugin 0.27.14): a stopped inbox wake must be visible. The heartbeat is the successful fetch of the 60-second TIMER; a typed
// prompt's fetch never counts. More than 3 minutes without one, or no timer at all past a 3-minute grace, is "inbox wake stopped".
describe('inbox wake health (item 4.2.1-5287)', () => {
  const ctxOf = (seen: string[]) => seen[seen.length - 1]!
  const mkH = (on: any, o: { surfaces?: string[] } = {}) => {
    const seen: string[] = []
    const gate = { fail: false, hang: false, promptWindow: false, hung: false, hangAppend: false, appendHung: false }
    on('session.surfaces', async () => ({ value: o.surfaces ?? [] }))
    on('session.turns', async () => ({ value: 1 }))
    on('turn.complete', async () => ({ text: '' }))
    on('prompt.submit', async (_$: any, e: any) => { if (e.origin?.kind === 'composer') seen.push((e.context ?? []).join('\n\n')); return { text: e.text } })
    const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'H5287' })
    w.verbs = {
      'mirror-messaging': (args) => {
        if (args.action !== 'fetch') {
          if (gate.hangAppend && !gate.appendHung) { gate.appendHung = true; return new Promise(() => {}) }   // 0.27.16 (F3): the first append never answers
          return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }
        }
        if (gate.hang && !gate.hung) { gate.hung = true; return new Promise(() => {}) }
        if (gate.fail && !gate.promptWindow) return { result: '{"status":"error"}', isError: true }
        return { result: JSON.stringify({ status: 'ok', messages: [], nextCursor: 'c1' }) }
      },
    }
    return { w, seen, gate }
  }
  const typed = async ($: any, gate?: { promptWindow: boolean }) => {
    if (gate) gate.promptWindow = true
    try { await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any) } finally { if (gate) gate.promptWindow = false }
  }
  const fetches = (w: any) => w.sent.filter((x: any) => x.verb === 'mirror-messaging' && x.args.action === 'fetch').length

  test('W25: the timer fetch fails for 4 minutes: marker, status details, inboxWake and problems say the inbox wake stopped; the next good timer fetch clears it', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { seen, gate } = mkH(on, { surfaces: ['terminal'] })
    gate.fail = true
    await start($)
    for (let i = 0; i < 4; i++) await clock.advance(61_000)
    await typed($)
    expect(ctxOf(seen).split('\n')[0]).toContain('inbox wake stopped (no fetch for 4 min)')
    const st = JSON.parse(await probe($, 'status'))
    expect(st.inboxWake.state).toBe('stopped')
    const pr = (st.problems as Array<{ problem: string; fix: string }>).filter((p) => p.problem.includes('inbox wake has stopped'))
    expect(pr).toHaveLength(1)
    expect(pr[0]!.fix).toContain('/reload-plugins')
    expect((st.details as string[]).some((l) => l.startsWith('inbox wake: STOPPED'))).toBe(true)
    gate.fail = false
    await clock.advance(61_000)
    await typed($)
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')
    expect(JSON.parse(await probe($, 'status')).inboxWake.state).toBe('ok')
  })

  test('W26 (changed in 0.27.16): a session without session.start (lazy start, e.g. after a module restart) arms the wake timer: 181 s later the marker is clean and the timer fetched', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, seen } = mkH(on, { surfaces: ['terminal'] })
    await typed($)
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')
    const n0 = fetches(w)
    await clock.advance(181_000)
    await typed($)
    expect(fetches(w)).toBeGreaterThanOrEqual(n0 + 3)   // the timer ticked on its own
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')
    expect(JSON.parse(await probe($, 'status')).inboxWake.state).toBe('ok')
  })

  test('W32 (F2): the wake timer is armed on a lazy start and exactly once: one timer fetch per 60 s, also after a later full start', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w } = mkH(on, { surfaces: ['terminal'] })
    await typed($)   // no session.start: the lazy start of a restarted module
    const n0 = fetches(w)
    await clock.advance(61_000)
    expect(fetches(w)).toBe(n0 + 1)
    for (let i = 0; i < 3; i++) await clock.advance(60_000)
    expect(fetches(w)).toBe(n0 + 4)   // one per minute, not two
    await start($)   // a session.start arriving later re-arms: still one timer
    const n1 = fetches(w)
    for (let i = 0; i < 3; i++) await clock.advance(60_000)
    expect(fetches(w) - n1).toBeLessThanOrEqual(3)
    expect(fetches(w) - n1).toBeGreaterThanOrEqual(2)
  })

  test('W37 (M1): two overlapping arm calls give one timer', async () => {
    let n = 0
    const fake: any = { clock: { every: () => { n++; return { cancel() {} } }, now: async () => Date.now() } }
    await Promise.all([armWakeTimer(fake, false), armWakeTimer(fake, false)])
    expect(n).toBe(1)
    await armWakeTimer(fake, true)   // a full start re-arms: the old one is cancelled, one new one
    expect(n).toBe(2)
  })

  test('W33 (F3): a mirror append that never answers is cut after 30 s: the flag is released and the next round sends the turn again', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, gate } = mkH(on, { surfaces: ['terminal'] })
    gate.hangAppend = true
    await start($)
    const appends = () => w.sent.filter((x: any) => x.verb === 'mirror-messaging' && x.args.action === 'append').length
    const turn = $.turn.complete({ reason: 'answer', durationMs: 1, isAborted: false, turnId: 'f3', answer: 'an answer' } as any)
    await clock.advance(31_000)
    await turn
    expect(appends()).toBe(1)
    await clock.advance(61_000)
    expect(appends()).toBeGreaterThanOrEqual(2)   // without the deadline `flushing` stays set and nothing is sent again
  })

  test('W27: wakeHealthOf: 180 s ok, 181 s stopped; timer without beat within grace ok, past it stopped; no timer within grace ok, past it stopped; inactive is off', async () => {
    const T0 = 1_000_000
    const base = { active: true, activatedAt: T0, timerAt: T0 }
    expect(wakeHealthOf({ ...base, now: T0 + 180_000, beatAt: T0 }).state).toBe('ok')
    expect(wakeHealthOf({ ...base, now: T0 + 181_000, beatAt: T0 }).state).toBe('stopped')
    expect(wakeHealthOf({ ...base, now: T0 + 181_000, beatAt: T0 }).text).toBe('no fetch for 3 min')
    expect(wakeHealthOf({ ...base, now: T0 + 180_000 }).state).toBe('ok')
    expect(wakeHealthOf({ ...base, now: T0 + 181_000 }).state).toBe('stopped')
    expect(wakeHealthOf({ ...base, now: T0 + 400_000, beatAt: T0 + 350_000 }).state).toBe('ok')
    const lazy = { active: true, activatedAt: T0 }
    expect(wakeHealthOf({ ...lazy, now: T0 + 180_000 }).state).toBe('ok')
    expect(wakeHealthOf({ ...lazy, now: T0 + 181_000 }).state).toBe('stopped')
    expect(wakeHealthOf({ ...lazy, now: T0 + 181_000 }).text).toBe('no timer in this session')
    expect(wakeHealthOf({ active: true, now: T0 }).state).toBe('stopped')   // fail closed: no activation time
    expect(wakeHealthOf({ active: false, offReason: 'not woken on this surface', now: T0 + 9_999_999 })).toEqual({ state: 'off', text: 'not woken on this surface' })
  })

  test('W28: a prompt-path fetch does not feed the heartbeat', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { seen, gate } = mkH(on, { surfaces: ['terminal'] })
    gate.fail = true   // the timer fetches fail; only a fetch inside a typed prompt is answered
    await start($)
    for (let i = 0; i < 4; i++) { await clock.advance(61_000); await typed($, gate) }
    expect(ctxOf(seen).split('\n')[0]).toContain('inbox wake stopped')
  })

  test('W29: a timer fetch that never answers is cut after 30 s and the next tick fetches again', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, gate } = mkH(on, { surfaces: ['terminal'] })
    gate.hang = true
    await start($)
    await clock.advance(61_000)
    expect(fetches(w)).toBe(1)
    await clock.advance(31_000)
    await clock.advance(61_000)
    expect(fetches(w)).toBeGreaterThanOrEqual(2)
  })
  test('W30 (N1): a session that turns the mirror back on after 4 minutes does not show a stopped wake: the timer was alive, only the guard skipped the fetch', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { seen } = mkH(on, { surfaces: ['terminal'] })
    await start($)
    await probe($, 'mirror', { value: 'off' })
    for (let i = 0; i < 4; i++) await clock.advance(61_000)
    await typed($)
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')   // N6: mirror off is `off`, not stopped
    expect(JSON.parse(await probe($, 'status')).inboxWake.state).toBe('off')
    await probe($, 'mirror', { value: 'on' })
    await typed($)
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')
    expect(JSON.parse(await probe($, 'status')).inboxWake.state).toBe('ok')
  })

  test('W31 (N2): after /clear (new session id, no session.start) the module timer still beats: no "no timer in this session"', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const { w, seen } = mkH(on, { surfaces: ['terminal'] })
    await start($)
    await clock.advance(61_000)
    w.sid = 'H5287-clear'
    await typed($)
    for (let i = 0; i < 4; i++) await clock.advance(61_000)
    await typed($)
    expect(ctxOf(seen)).not.toContain('inbox wake stopped')
  })
})
