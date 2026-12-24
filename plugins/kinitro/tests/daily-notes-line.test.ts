import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst } from './world'
import { dailyStampOf, dateLineOf, localDateOf } from '../hooks/register'

// 0.27.26 (item #6313): ONE line after the marker of every prompt: "Today: <yyyy-mm-dd> (<weekday>, local time) · Domain Watch updated: <stamp> (<n> days ago)".
// From 0.27.28 the document is "Domain Watch", else "Daily Notes"; the line names the one found.
// TC-6313-01 DateLine, 02 CacheHit, 03 NewDayReads, 04 ReadFailureDateOnly (error and time-out), 05 NotFound, 06 StaleStampLookedAtAgain, 07 NoStampLine, 08 NoKeyInLineOrLog,
// 09 ExactName, 10 SubAgentNoLine, 11 DomainWatchFirst, 12 OneReadPerTurn, 13 StampForms, 14 OldCacheEntry.
const NOW = new Date(2026, 11, 18, 9, 30).getTime()   // local time of the machine: the plugin's dates are local dates
const DAY = 86400000
const KEY = 'kss_' + 'C'.repeat(43)
const stampOf = (ms: number, hhmm = '08:15') => `${localDateOf(ms)} ${hhmm}`

// the world: list-nodes answers the children of the domain, load-node-content the md body of the document; `daily` is changed by a test
type Doc = { id: string; name: string; isArchived?: boolean }
type Daily = { children?: Doc[]; page2?: Doc[]; body?: string; bodies?: Record<string, string>; listError?: boolean; listHang?: boolean }
const mk = (on: any, daily: Daily) => {
  const ctx: string[][] = []
  const turns = { n: 0 }
  const clock = mock.clock(on, { now: NOW })
  on('session.turns', async () => ({ value: turns.n }))
  on('prompt.submit', async (_$: any, e: any) => { ctx.push([...(e.context ?? [])]); return { text: e.text } })
  const w = makeWorld(on, {
    files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'D1',
    verbs: {
      'list-nodes': (a: any) => {
        if (daily.listHang) { setTimeout(() => { void clock.advance(3000) }, 0); return new Promise(() => {}) }
        if (daily.listError) return { result: JSON.stringify({ status: 'error', error: 'domain_forbidden', message: `no access ${KEY}` }), isError: true }
        const nodes = (a.cursor ? daily.page2 : daily.children) ?? []
        const more = !a.cursor && !!daily.page2
        return { result: JSON.stringify({ status: 'ok', count: nodes.length, hasMore: more, ...(more ? { nextCursor: 'c2' } : {}), nodes }) }
      },
      'load-node-content': (a: any) => {
        if (!String(a.node ?? '').startsWith('doc-')) return { result: JSON.stringify({ status: 'not_found' }) }
        return { result: JSON.stringify({ status: 'ok', contentTypeCode: a.contentTypeCode, body: daily.bodies?.[String(a.node)] ?? daily.body ?? '' }) }
      },
    },
  })
  return { w, ctx, turns, clock }
}
const submit = async ($: any, turns: { n: number }, text = 'p') => { await $.prompt.submit({ text, origin: { kind: 'composer' } } as any); turns.n++ }
const reads = (w: { sent: Array<{ verb: string; args: Record<string, unknown> }> }) => ({ list: w.sent.filter((s) => s.verb === 'list-nodes').length, load: w.sent.filter((s) => s.verb === 'load-node-content' && String(s.args.node ?? '').startsWith('doc-')).length })
const lineOf = (c: string[]) => (c[0] ?? '').split('\n').filter((l) => l.startsWith('Today: '))
const DOC = [{ id: 'doc-daily', name: 'Daily Notes' }]
const WATCH = [{ id: 'doc-watch', name: 'Domain Watch' }]
const cacheOf = (w: any) => [...w.files.entries()].filter(([k]: [string, string]) => k.includes('.kinitro-ai-daily.')).map(([, v]: [string, string]) => JSON.parse(v))[0]

describe('date line with the domain notes stamp (0.27.26, 0.27.28)', () => {
  test('TC-6313-01 DateLine, only the old name "Daily Notes": one line right after the marker with the local date, the weekday, the stamp and its age; the stamp is read from the document under the domain node', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: [{ id: 'doc-other', name: 'Notes' }, ...DOC], body: `Updated: ${stampOf(NOW - 3 * DAY, '07:45')} by Architect\n\n## Today\n- x` })
    await probe($, 'reload')
    await submit($, turns)
    const c = ctx[0]!
    expect(c[0]!.split('\n')[0]).toMatch(/^\[kinitro 0\.27\.29\] /)   // the marker stays the first line
    expect(c[0]!.split('\n')[1]).toBe(`Today: 2026-12-18 (Friday, local time) · Daily Notes updated: ${stampOf(NOW - 3 * DAY, '07:45')} (3 days ago)`)
    expect(lineOf(c).length).toBe(1)
    const list = w.sent.find((s) => s.verb === 'list-nodes')!
    expect(list.args.parent).toBe('dom-beta')   // the bound domain node
    expect(list.args.nodeTypeName).toBe('Document')
    expect(w.sent.find((s) => s.verb === 'load-node-content' && s.args.node === 'doc-daily')!.args.contentTypeCode).toBe('md')
  })

  test('TC-6313-02 CacheHit: a later prompt on the same day reads nothing; the cache holds the domain, the read date and the stamp', async ($, on) => {
    const { w, ctx, turns, clock } = mk(on, { children: WATCH, body: `Updated: ${stampOf(NOW)} by Architect` })
    await probe($, 'reload')
    await submit($, turns)
    expect(reads(w)).toEqual({ list: 1, load: 1 })
    await clock.advance(60 * 60 * 1000)   // 10:30, the same day
    await submit($, turns); await submit($, turns)
    expect(reads(w)).toEqual({ list: 1, load: 1 })   // no platform read at the later prompts
    expect(lineOf(ctx[2]!)[0]).toBe(`Today: 2026-12-18 (Friday, local time) · Domain Watch updated: ${stampOf(NOW)} (0 days ago)`)
    expect(cacheOf(w)['dom-beta']).toMatchObject({ domainId: 'dom-beta', readOn: '2026-12-18', found: true, doc: 'Domain Watch', stamp: stampOf(NOW) })
  })

  test('TC-6313-03 NewDayReads: the first prompt of a new calendar day reads again, shows the new date and the new age', { timeoutMs: 120000 }, async ($, on) => {
    const daily: Daily = { children: WATCH, body: `Updated: ${stampOf(NOW)} by Architect` }
    const { w, ctx, turns, clock } = mk(on, daily)
    await probe($, 'reload')
    await probe($, 'mirror', { value: 'off' })   // a day of mock time fires the timer rounds 1,440 times; with the mirror off they are cheap (as seat-memory K7)
    await submit($, turns)
    await clock.advance(DAY)   // 2026-12-19 09:30
    await submit($, turns)
    expect(reads(w)).toEqual({ list: 2, load: 2 })
    expect(lineOf(ctx[1]!)[0]).toBe(`Today: 2026-12-19 (Saturday, local time) · Domain Watch updated: ${stampOf(NOW)} (1 days ago)`)
    await submit($, turns)
    expect(reads(w)).toEqual({ list: 2, load: 2 })   // the stamp is from yesterday: looked at again only after DAILY_REREAD_MS (TC-6313-06)
  })

  test('TC-6313-04 ReadFailureDateOnly: an error answer and a time-out print the date only, the prompt goes through, the failure is not retried at the next prompt', async ($, on) => {
    const daily: Daily = { children: DOC, body: '', listError: true }
    const { w, ctx, turns, clock } = mk(on, daily)
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time)'])
    expect(ctx.length).toBe(1)
    await submit($, turns)
    expect(lineOf(ctx[1]!)).toEqual(['Today: 2026-12-18 (Friday, local time)'])
    expect(reads(w).list).toBe(1)   // one failed read, none at the next prompt
    // a time-out: 6 minutes later the read is tried again and hangs; the prompt still goes through with the date only
    daily.listError = false; daily.listHang = true
    await clock.advance(6 * 60 * 1000)
    await submit($, turns)
    expect(reads(w).list).toBe(2)
    expect(lineOf(ctx[2]!)).toEqual(['Today: 2026-12-18 (Friday, local time)'])
    // and once the server answers again the stamp shows
    daily.listHang = false; daily.body = `Updated: ${stampOf(NOW)} by Architect`
    await clock.advance(6 * 60 * 1000)
    await submit($, turns)
    expect(lineOf(ctx[3]!)[0]).toContain('Daily Notes updated: ')
  })

  test('TC-6313-05 NotFound: no document named "Domain Watch" or "Daily Notes" (an archived one does not count) says so, and the answer is cached for the day', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: [{ id: 'doc-old', name: 'Daily Notes', isArchived: true }, { id: 'doc-x', name: 'Daily Notes 2026' }, { id: 'doc-gone', name: 'Domain Watch', isArchived: true }] })
    await probe($, 'reload')
    await submit($, turns); await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain notes: not found'])
    expect(lineOf(ctx[1]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain notes: not found'])
    expect(reads(w)).toEqual({ list: 1, load: 0 })
    expect(cacheOf(w)['dom-beta']).toMatchObject({ found: false })
  })

  test('TC-6313-06 StaleStampLookedAtAgain: a stamp that is not from today is looked at again after 15 minutes, so an update made today shows within the day; never twice in one prompt', async ($, on) => {
    const daily: Daily = { children: DOC, body: `Updated: ${stampOf(NOW - 2 * DAY)} by Architect` }
    const { w, ctx, turns, clock } = mk(on, daily)
    await probe($, 'reload')
    await submit($, turns)
    await clock.advance(5 * 60 * 1000); await submit($, turns)
    expect(reads(w)).toEqual({ list: 1, load: 1 })   // within 15 minutes: the cache
    expect(lineOf(ctx[1]!)[0]).toContain('(2 days ago)')
    daily.body = `Updated: ${stampOf(NOW + 20 * 60 * 1000, '09:50')} by Architect`   // the agent ran the procedure
    await clock.advance(11 * 60 * 1000); await submit($, turns)
    expect(reads(w)).toEqual({ list: 2, load: 2 })
    expect(lineOf(ctx[2]!)[0]).toBe(`Today: 2026-12-18 (Friday, local time) · Daily Notes updated: 2026-12-18 09:50 (0 days ago)`)
    await submit($, turns)
    expect(reads(w)).toEqual({ list: 2, load: 2 })   // a stamp from today stays cached
  })

  test('TC-6313-07 NoStampLine: a document with no line that starts with "Updated:", or whose first such line has no date and time, says "<name>: no stamp"', async ($, on) => {
    const { ctx, turns } = mk(on, { children: WATCH, body: '# Domain Watch\nLast Updated: 2026-12-17 08:00 by Architect\nUpdated: yesterday by Architect\nUpdated: 2026-12-17 08:00 by Architect' })
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain Watch: no stamp'])
  })

  test('TC-6313-08 NoKeyInLineOrLog: a failure message that carries a session key reaches neither the line, the cache nor the log', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: DOC, listError: true })
    await probe($, 'reload')
    await submit($, turns)
    const all = [...w.files.values()].join('\n') + ctx.flat().join('\n')
    expect(all).not.toContain(KEY)
    expect(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '').toContain('domain notes read failed')
  })

  test('TC-6313-09 ExactName: "daily notes", "Daily notes" and " Daily Notes" are not the document; the match is exact and case-sensitive', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: [{ id: 'doc-a', name: 'daily notes' }, { id: 'doc-b', name: 'Daily notes' }, { id: 'doc-c', name: ' Daily Notes ' }], body: `Updated: ${stampOf(NOW)} by Architect` })
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain notes: not found'])
    expect(reads(w)).toEqual({ list: 1, load: 0 })
  })

  test('TC-6313-10 SubAgentNoLine: a prompt with agentId set gets no "Today:" line and reads nothing; the main prompt still does', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: DOC, body: `Updated: ${stampOf(NOW)} by Architect` })
    await probe($, 'reload')
    await $.prompt.submit({ text: 'sub', agentId: 'sub-1', origin: { kind: 'composer' } } as any)
    expect(ctx[0]!.join('\n')).not.toContain('Today: ')
    expect(reads(w)).toEqual({ list: 0, load: 0 })
    await submit($, turns)
    expect(lineOf(ctx[1]!).length).toBe(1)
  })

  test('TC-6313-11 DomainWatchFirst: with both names "Domain Watch" is read and named, in either order of the listing and when it comes on a later page', async ($, on) => {
    const daily: Daily = { children: [...DOC, ...WATCH], bodies: { 'doc-daily': `Updated: ${stampOf(NOW - 9 * DAY)} by Old`, 'doc-watch': `Updated: ${stampOf(NOW, '02:20')} by Architect (In flight only)` } }
    const { w, ctx, turns } = mk(on, daily)
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain Watch updated: 2026-12-18 02:20 (0 days ago)'])
    expect(reads(w)).toEqual({ list: 1, load: 1 })
    expect(w.sent.some((s) => s.verb === 'load-node-content' && s.args.node === 'doc-daily')).toBe(false)
  })

  test('TC-6313-11b DomainWatchOnLaterPage: "Daily Notes" on the first page does not end the listing while there is a next page', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: DOC, page2: WATCH, bodies: { 'doc-daily': `Updated: ${stampOf(NOW - 9 * DAY)} by Old`, 'doc-watch': `Updated: ${stampOf(NOW)} by Architect` } })
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)[0]).toContain('Domain Watch updated: 2026-12-18 08:15')
    expect(reads(w)).toEqual({ list: 2, load: 1 })   // one listing of two pages, one document
  })

  test('TC-6313-12 OneReadPerTurn: every prompt makes at most one listing and one document load, also when a stale stamp is looked at again', { timeoutMs: 120000 }, async ($, on) => {
    const { w, ctx, turns, clock } = mk(on, { children: [...DOC, ...WATCH], body: `Updated: ${stampOf(NOW - 2 * DAY)} by Architect` })
    await probe($, 'reload')
    let before = reads(w)
    const perTurn: Array<{ list: number; load: number }> = []
    for (const wait of [0, 60 * 1000, 16 * 60 * 1000, 60 * 1000]) {
      await clock.advance(wait)
      await submit($, turns)
      const after = reads(w)
      perTurn.push({ list: after.list - before.list, load: after.load - before.load })
      before = after
    }
    expect(perTurn).toEqual([{ list: 1, load: 1 }, { list: 0, load: 0 }, { list: 1, load: 1 }, { list: 0, load: 0 }])
    expect(lineOf(ctx[3]!)[0]).toContain('Domain Watch updated: ')
  })

  test('TC-6313-13 StampForms: the stamp line may carry a note after the agent, be bold, and follow a heading', async ($, on) => {
    const { ctx, turns } = mk(on, { children: WATCH, body: '# Domain Watch\n\n**Updated:** 2026-12-17 02:20 by Architect (In flight only)\n' })
    await probe($, 'reload')
    await submit($, turns)
    expect(lineOf(ctx[0]!)).toEqual(['Today: 2026-12-18 (Friday, local time) · Domain Watch updated: 2026-12-17 02:20 (1 days ago)'])
    for (const body of [
      'Updated: 2026-12-23 02:20 by Architect (In flight only)',
      '**Updated: 2026-12-23 02:20 by Architect (In flight only)**',
      '**Updated**: 2026-12-23 02:20 by **Architect**',
      '__Updated: 2026-12-23 02:20 by Architect__',
      '# Domain Watch\r\n\r\nUpdated: 2026-12-23 02:20 by Architect\r\nUpdated: 2026-01-01 00:00 by Old',
    ]) expect(dailyStampOf(body)).toBe('2026-12-23 02:20')
  })

  test('TC-6313-14 OldCacheEntry: an entry without the document name (written by 0.27.27) is read again, not printed', async ($, on) => {
    const { w, ctx, turns } = mk(on, { children: WATCH, body: `Updated: ${stampOf(NOW)} by Architect` })
    await probe($, 'reload')
    await submit($, turns)
    const key = [...w.files.keys()].find((k: string) => k.includes('.kinitro-ai-daily.'))!
    w.files.set(key, JSON.stringify({ 'dom-beta': { domainId: 'dom-beta', readOn: '2026-12-18', readAt: NOW, found: true, stamp: stampOf(NOW) } }))
    await submit($, turns)
    expect(reads(w)).toEqual({ list: 2, load: 2 })
    expect(lineOf(ctx[1]!)[0]).toContain('Domain Watch updated: ')
  })

  test('pure parts: the stamp is the first line that starts with "Updated:", and the line has its shapes', () => {
    expect(dailyStampOf('\uFEFF\n\nUpdated: 2026-12-17 08:00 by Architect\nrest')).toBe('2026-12-17 08:00')
    expect(dailyStampOf('Updated: 2026-12-17 by Architect')).toBeUndefined()
    expect(dailyStampOf('x\nUpdated: 2026-12-17 08:00 by A')).toBe('2026-12-17 08:00')
    expect(dailyStampOf('nothing here')).toBeUndefined()
    expect(dateLineOf(NOW)).toBe('Today: 2026-12-18 (Friday, local time)')
    expect(dateLineOf(NOW, { state: 'none' })).toBe('Today: 2026-12-18 (Friday, local time) · Domain notes: not found')
    expect(dateLineOf(NOW, { state: 'ok', doc: 'Domain Watch', stamp: '2026-12-31 23:59' })).toBe('Today: 2026-12-18 (Friday, local time) · Domain Watch updated: 2026-12-31 23:59 (0 days ago)')
  })
})
