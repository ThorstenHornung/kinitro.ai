import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst, stateOf } from './world'
import { cacheMatchesSeat, cleanOldSessionFiles, sessionFileName } from '../hooks/register'

// 0.27.8: all folder artifacts which describe one Claude session must use the
// same session id as the per-session domain file.  This is deliberately a
// table so adding an artifact cannot accidentally leave one shared.
test('two seats in one folder have separate session artifacts', () => {
  const files = ['.kinitro-ai-briefing.json', '.kinitro-ai-state.json', '.kinitro-ai-inbox.json', '.kinitro-ai-outbox.json', '.kinitro-ai-prompts.json', 'kinitro-ai.log']
  for (const file of files) {
    expect(sessionFileName(file, 'architect-A')).not.toBe(sessionFileName(file, 'hotfix-B'))
    expect(sessionFileName(file, 'architect-A')).toContain('architect-A')
    expect(sessionFileName(file, 'hotfix-B')).toContain('hotfix-B')
  }
})

test('a briefing cache for another seat is ignored', () => {
  expect(cacheMatchesSeat({ agentNodeId: 'seat-hotfix' } as any, 'seat-architect')).toBe(false)
  expect(cacheMatchesSeat({ agentNodeId: 'seat-architect' } as any, 'seat-architect')).toBe(true)
})

test('only the matching seat can migrate a shared briefing cache', () => {
  const legacy = { agentNodeId: 'seat-manager' } as any
  expect(cacheMatchesSeat(legacy, 'seat-architect')).toBe(false)
  expect(cacheMatchesSeat(legacy, 'seat-manager')).toBe(true)
})

// ---- behaviour through the hooks ---------------------------------------------------------------------------------------------
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const CACHE = kst('/w/b/.kinitro-ai-briefing.json')
// 0.27.25: the live load is down in these tests so that only a cache could serve; there is no prompt.context hook any more, so the first PROMPT is the step that looks at the disk cache once
// the seat can be asked. A load that merely fails makes a prompt wait 6 s for the connector; a load that waits for the person's approval does not (the prompt goes on at once), so the live
// load "is down" as an approval that stays pending.
const LIVE_DOWN = {
  'get-briefing': () => ({ result: JSON.stringify({ status: 'error', message: 'briefing unavailable' }), isError: true }),
  'open-domain': () => ({ result: JSON.stringify({ status: 'error', code: 'seat_approval_required', message: 'approve', request: 'REQ1HANDLE', to: { domain: 'Beta', agentNode: 'Seat' }, approvalUrl: 'https://kinitro.test/approve', approvalLinkText: 'Approve', approvalLink: '[Approve](https://kinitro.test/approve)', expiresAt: '2026-12-31T00:00:00Z' }), isError: true }),
}
const typed = (($: any, _w?: any) => $.prompt.submit({ text: 'typed', origin: { kind: 'composer' } } as any)) as ($: any, w?: any) => Promise<unknown>
const seatVerbs = (seat: string, extra: Record<string, (a: any) => unknown> = {}) => ({
  'list-domains': () => ({ result: JSON.stringify({ domains: [{ id: 'dom-beta', slug: 'beta', approved: true, defaultAgentNodeId: seat }] }) }),
  'current-seat': () => ({ result: JSON.stringify({ approved: [{ slug: 'beta', name: 'BETA' }], domain: { id: 'dom-beta' }, agentNode: { id: seat } }) }),
  ...extra,
})
const mk = (on: any, sid: string, seat: string, files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), extra: Record<string, (a: any) => unknown> = {}) => {
  on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
  on('turn.complete', async () => ({ text: '' }))
  on('tool.register', async () => ({ value: undefined }))
  const clock = mock.clock(on, { now: Date.parse('2026-11-30T12:00:00Z') })
  const w = makeWorld(on, { files, cwd: '/w/b', root: '/w/b', sid })
  w.verbs = seatVerbs(seat, extra)
  return Object.assign(w, { clock })
}
const STATE_DIR = stateOf('/w/b', '')
const folder = (w: any): string[] => [...w.files.keys()].filter((f: string) => (f.startsWith('/w/b/') || f.startsWith(STATE_DIR)) && !f.endsWith('-domain')).sort()   // the work tree and the folder's state place
const turn = async ($: any, id: string) => {
  await $.prompt.submit({ text: `typed ${id}`, origin: { kind: 'composer' } } as any)
  await $.turn.complete({ ...done, turnId: id, answer: `ans ${id}` } as any)
}

describe('two sessions in one folder (0.27.8)', () => {
  test('different seats write separate briefing, state and log files; neither overwrites the other', async ($, on) => {
    const w = mk(on, 'SA', 'seat-architect')
    await probe($, 'reload'); await turn($, 't1')
    const filesA = folder(w)
    w.sid = 'SB'; w.verbs = seatVerbs('seat-hotfix')
    await probe($, 'reload'); await turn($, 't2')
    for (const base of ['.kinitro-ai-briefing', '.kinitro-ai-state']) for (const sid of ['SA', 'SB']) expect(w.files.has(stateOf('/w/b', `${base}.${sid}.json`))).toBe(true)
    expect(w.files.has(kst('/w/b/kinitro-ai.SA.log'))).toBe(true)
    expect(w.files.has(kst('/w/b/kinitro-ai.SB.log'))).toBe(true)
    expect(folder(w).filter((f) => !/\.(SA|SB)\./.test(f))).toEqual([])   // no shared name is left in the folder: inbox, outbox and prompts files included
    expect(filesA.every((f) => f.includes('.SA.'))).toBe(true)
    expect(JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-briefing.SA.json'))!).agentNodeId).toBe('seat-architect')
    expect(JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-briefing.SB.json'))!).agentNodeId).toBe('seat-hotfix')
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).not.toContain('seat-hotfix')
    expect(w.files.get(kst('/w/b/kinitro-ai.SB.log'))).not.toContain('seat-architect')
  })

  test('the inbox of a session is written under its own name and never to the shared one', async ($, on) => {
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']])
    const msg = { at: '2026-11-30T10:00:00Z', from: 'person', text: 'hello seat', cursor: 'c1' }
    const w = mk(on, 'SA', 'seat-architect', files, { 'mirror-messaging': (a: any) => ({ result: JSON.stringify(a.action === 'fetch' ? { status: 'ok', messages: a.cursor ? [] : [msg], nextCursor: null } : { status: 'ok', rowIds: ['r1'] }) }) })
    await probe($, 'reload'); await turn($, 't1')
    expect(w.files.has(kst('/w/b/.kinitro-ai-inbox.json'))).toBe(false)
    expect(w.files.has(kst('/w/b/.kinitro-ai-outbox.json'))).toBe(false)
    expect(w.files.has(kst('/w/b/.kinitro-ai-prompts.json'))).toBe(false)
    expect(w.files.has(kst('/w/b/.kinitro-ai-inbox.SA.json'))).toBe(true)
  })

  test('a session never loads a cache whose agentNodeId differs from its seat', async ($, on) => {
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']])
    files.set(sf(CACHE, 'SA'), JSON.stringify({ texts: { start: { text: 'HOTFIX cache', at: '2026-11-30T00:00:00Z' } }, code: 'x', loadedAt: '2026-11-30T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-hotfix' }))
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($, w)
    expect(String((await probe($, 'status')))).not.toContain('HOTFIX cache')
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).toMatch(/briefing cache of seat seat-hotfix ignored, this session is seat seat-architect/)
  })

  test('control: the cache of the own seat is used', async ($, on) => {
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']])
    files.set(sf(CACHE, 'SA'), JSON.stringify({ texts: { start: { text: 'own cache', at: '2026-11-30T00:00:00Z' } }, code: 'x', loadedAt: '2026-11-30T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' }))
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($, w)
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log')) ?? '').not.toMatch(/briefing cache of seat .* ignored/)
  })

  test('the migration claims a matching legacy cache once', async ($, on) => {
    const own = JSON.stringify({ raw: '## Persona\nlegacy', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' })
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], [CACHE, own]])
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($, w)
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).toContain('briefing cache of seat seat-architect migrated from the shared file')   // claimed by this session
    expect(w.files.get(CACHE)).toBe('{}')            // emptied (the host has no delete): another session cannot claim it again
    w.sid = 'SB'; w.verbs = seatVerbs('seat-architect', LIVE_DOWN)
    await typed($, w)
    expect(w.files.get(kst('/w/b/kinitro-ai.SB.log')) ?? '').not.toContain('migrated')
  })

  test('the migration leaves a legacy cache of another seat alone', async ($, on) => {
    const foreign = JSON.stringify({ raw: '## Persona\nhotfix', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-hotfix' })
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], [CACHE, foreign]])
    const w = mk(on, 'SC', 'seat-architect', files, LIVE_DOWN)
    await typed($, w)
    expect(w.files.get(CACHE)).toBe(foreign)         // left alone for its own seat
    expect(w.files.get(kst('/w/b/kinitro-ai.SC.log'))).toContain('briefing cache of seat seat-hotfix ignored')
  })

  test('with no session id nothing of the session is written; it is written under the id once known', async ($, on) => {
    const w = mk(on, 'SA', 'seat-architect')
    w.sid = ''   // the host does not know the session id yet
    await probe($, 'reload'); await turn($, 't1')
    expect(folder(w)).toEqual([])                    // in particular no shared name (.kinitro-ai-briefing.json, kinitro-ai.log, ...)
    w.sid = 'SA'
    await probe($, 'reload'); await turn($, 't2')
    expect(folder(w).length).toBeGreaterThan(0)
    expect(folder(w).every((f) => f.includes('.SA.'))).toBe(true)
  })
})

// ---- review fixes (0.27.8) -----------------------------------------------------------------------------------------------------
const NEVER = () => new Promise<never>(() => {})
const outEntry = (sessionId: string, turnId: string, sent = false) => ({ sessionId, turnId, prompt: `p ${turnId}`, answer: `a ${turnId}`, eventTs: '2026-11-29T00:00:00Z', domainRef: 'beta', ...(sent ? { sent: true } : {}) })
const appendsOf = (w: any) => w.sent.filter((s: any) => s.verb === 'mirror-messaging' && s.args.action === 'append')

describe('review fixes (0.27.8)', () => {
  test('1. a current-seat that never answers does not stall the first prompt: the context renders without the cache after the deadline', { timeoutMs: 30000 }, async ($, on) => {
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']])
    files.set(sf(CACHE, 'SA'), JSON.stringify({ texts: { start: { text: 'own cache', at: '2026-11-30T00:00:00Z' } }, code: 'x', loadedAt: '2026-11-30T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' }))
    let asked = 0   // only the cache's own lookup never answers; the live load, which has no deadline of its own, is asked as usual afterwards
    const w = mk(on, 'SA', 'seat-architect', files, { ...LIVE_DOWN, 'current-seat': () => (asked++ === 0 ? NEVER() : seatVerbs('seat-architect')['current-seat']()) })
    let settled = false
    const pending = Promise.resolve(typed($, w)).then(() => { settled = true })
    for (let i = 0; i < 100 && !settled; i++) { await new Promise((r) => setTimeout(r, 20)); await w.clock.advance(5000) }   // past the deadline of the seat lookup
    await pending                 // returns: nothing waits on the connector
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).toMatch(/cache seat lookup skipped: timeout/)
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).not.toMatch(/briefing from cache/)
  })

  test('2a. cleanup never deletes the files of the current session, however old; it deletes other old files', async () => {
    const OLD = '2026-10-01T00:00:00Z'
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-outbox.OLD1.json'), JSON.stringify([outEntry('OLD1', 't', true)])]])
    const deleted: string[] = []
    const $: any = {
      session: { id: async () => 'CUR', root: async () => '/w/b', cwd: async () => '/w/b' }, env: { get: async () => '/u' },
      fs: {
        exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', write: async (p: string, t: string) => { files.set(p, t) },
        list: async () => [
          { path: kst('/w/b/.kinitro-ai-state.CUR.json'), mtime: OLD }, { path: kst('/w/b/.kinitro-ai-outbox.CUR.json'), mtime: OLD }, { path: kst('/w/b/.kinitro-ai-prompts.CUR.json'), mtime: OLD },
          { path: kst('/w/b/.kinitro-ai-inbox.CUR.json'), mtime: OLD }, { path: kst('/w/b/kinitro-ai.CUR.log'), mtime: OLD },
          { path: kst('/w/b/.kinitro-ai-state.OLD1.json'), mtime: OLD }, { path: kst('/w/b/.kinitro-ai-outbox.OLD1.json'), mtime: OLD },
        ],
        delete: async (p: string) => { deleted.push(p) },
      },
    }
    await cleanOldSessionFiles($)
    expect(deleted.sort()).toEqual([kst('/w/b/.kinitro-ai-outbox.OLD1.json'), kst('/w/b/.kinitro-ai-state.OLD1.json')])
  })

  test('2b. an old outbox that holds an unsent turn is kept; one with only sent turns goes', async () => {
    const OLD = '2026-10-01T00:00:00Z'
    const files = new Map<string, string>([
      [kst('/w/b/.kinitro-ai-outbox.U1.json'), JSON.stringify([outEntry('U1', 'a', true), outEntry('U1', 'b')])],
      [kst('/w/b/.kinitro-ai-outbox.S1.json'), JSON.stringify([outEntry('S1', 'a', true)])],
    ])
    const deleted: string[] = []
    const $: any = {
      session: { id: async () => 'CUR2', root: async () => '/w/b', cwd: async () => '/w/b' }, env: { get: async () => '/u' },
      fs: {
        exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', write: async (p: string, t: string) => { files.set(p, t) },
        list: async () => [{ path: kst('/w/b/.kinitro-ai-outbox.U1.json'), mtime: OLD }, { path: kst('/w/b/.kinitro-ai-outbox.S1.json'), mtime: OLD }],
        delete: async (p: string) => { deleted.push(p) },
      },
    }
    await cleanOldSessionFiles($)
    expect(deleted).toEqual([kst('/w/b/.kinitro-ai-outbox.S1.json')])
  })

  test('3. while the session id is unknown nothing is read from the shared names: the seeded shared outbox, state and cache stay unused and untouched', async ($, on) => {
    const sharedOut = JSON.stringify([outEntry('X', 'old1')])
    const sharedState = JSON.stringify({ mirror: 'off' })
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], [kst('/w/b/.kinitro-ai-outbox.json'), sharedOut], [kst('/w/b/.kinitro-ai-state.json'), sharedState],
      [CACHE, JSON.stringify({ raw: '## Persona\nshared', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' })]])
    const w = mk(on, '', 'seat-architect', files, { 'mirror-messaging': () => ({ result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }) })
    await probe($, 'reload'); await turn($, 't1')
    expect(appendsOf(w).some((s: any) => s.args.turnId === 'old1')).toBe(false)   // the shared outbox was not read and not flushed
    expect(w.files.get(kst('/w/b/.kinitro-ai-outbox.json'))).toBe(sharedOut)
    expect(w.files.get(kst('/w/b/.kinitro-ai-state.json'))).toBe(sharedState)
    expect(folder(w).filter((f) => !f.endsWith('.kinitro-ai-outbox.json') && !f.endsWith('.kinitro-ai-state.json') && !f.endsWith('-briefing.json'))).toEqual([])
  })

  test('4. the unsent turns of this session move from the shared outbox into its own, once; the turns of other sessions stay', async ($, on) => {
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'],
      [kst('/w/b/.kinitro-ai-outbox.json'), JSON.stringify([outEntry('SA', 't0', true), outEntry('SA', 't1'), outEntry('SB', 't9')])]])
    const w = mk(on, 'SA', 'seat-architect', files, { 'mirror-messaging': () => ({ result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) }) })
    await probe($, 'reload')
    const own = JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-outbox.SA.json'))!)
    expect(own.map((o: any) => o.turnId)).toEqual(['t1'])
    expect(JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-outbox.json'))!).map((o: any) => o.turnId)).toEqual(['t0', 't9'])
    await probe($, 'reload')   // once: nothing is moved or duplicated again
    expect(JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-outbox.SA.json'))!).filter((o: any) => o.turnId === 't1')).toHaveLength(1)
    expect(w.files.get(kst('/w/b/kinitro-ai.SA.log'))).toContain('1 unsent turn(s) moved from the shared outbox')
  })

  test('5. the shared legacy cache is examined once per session: later seat-unknown context renders ask current-seat no more, the state says so', { timeoutMs: 30000 }, async ($, on) => {
    const foreign = JSON.stringify({ raw: '## Persona\nhotfix', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-hotfix' })
    const files = new Map<string, string>([[kst('/w/b/.kinitro-ai-domain'), 'beta\n'], [CACHE, foreign]])
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    const seatCalls = () => w.calls.filter((c) => c.startsWith('current-seat')).length
    await typed($, w)
    const first = seatCalls()
    expect(first).toBeLessThanOrEqual(2)   // the cache's lookup and the live open's; the later prompts add none
    await typed($, w); await typed($, w); await typed($, w)
    expect(seatCalls()).toBe(first)
    expect(JSON.parse(w.files.get(kst('/w/b/.kinitro-ai-state.SA.json'))!).legacyCacheSid).toBe('SA')
    expect(w.files.get(CACHE)).toBe(foreign)   // the foreign cache is still left alone
  })
})
