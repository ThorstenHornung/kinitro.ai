import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf } from './world'
import { wakeText, isOwnSeatMessage } from '../hooks/register'

// Item 4.2.1-4945 (PO 26.11.2026): a message that arrives in the agent's kinitro.ai chat while the Claude Code session is idle starts
// a turn of its own: after the background inbox fetch, the plugin submits one prompt with every new message. Not while a turn runs,
// never in an inert session; a message is given to the agent once.
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const MSG = { at: new Date().toISOString(), from: 'Manager', text: 'please look at item 4855' }
const mk = (on: any, inbox: Array<Record<string, unknown>>, always = false) => {
  const prompts: any[] = []
  on('turn.complete', async () => ({ text: '' }))
  on('prompt.submit', async (_$: any, e: any) => { prompts.push(e); return { text: e.text } })
  const w = makeWorld(on, { files: new Map([['/w/b/.kinitro-ai-domain', 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'S9' })
  const gate = { open: true, served: false }   // open=false holds the messages back until the test opens it
  w.verbs = {
    'mirror-messaging': (args) => {
      if (args.action !== 'fetch') return { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }
      const messages = (gate.served && !always) || !gate.open ? [] : inbox
      if (gate.open) gate.served = true
      return { result: JSON.stringify({ status: 'ok', messages, nextCursor: 'c1' }) }
    },
  }
  return { w, prompts, gate }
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

  test('W11: an empty inbox file without cursor: the first fetch passes a cursor at the bind time minus the grace, not none', async ($, on) => {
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
    expect(ticksToMs(calls[0]!)).toBe(boundAt - 30000)
    expect(calls[1] ?? calls[0]).toBeDefined()
  })
})

// 0.27.9 (PO 01.12.2026, item 4.2.1-5068): only messages of OTHER seats and of people wake the session; the turns of another session
// bound to the same seat (mirrored into the same chat) are skipped, so two sessions on one seat no longer wake each other.
describe('own-seat filter (item 4.2.1-5068)', () => {
  const seatLog = (w: any) => String(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '')
  const OWN = 'name-agent-beta'   // the seat name the test world gives the bound seat (the status line shows it)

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
    const { w, prompts } = mk(on, [{ ...MSG, from: OWN, text: 'echo of my own turn' }, { ...MSG, from: 'Manager', text: 'please look at item 4855' }])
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
    const { prompts } = mk(on, [{ ...MSG, from: OWN, text: 'echo one' }, { ...MSG, from: OWN.toUpperCase(), text: 'echo two' }], true)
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
