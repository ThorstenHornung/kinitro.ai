import { describe, expect } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf } from './world'
import { cacheMatchesSeat, sessionFileName } from '../hooks/register'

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
const CACHE = '/w/b/.kinitro-ai-briefing.json'
const LIVE_DOWN = { 'get-briefing': () => ({ result: JSON.stringify({ status: 'ok', instructions: [] }) }) }   // the live load fails: only a cache could serve
// the context of a prompt: the first place which looks at the disk cache once the seat can be asked (the live load is down in these tests)
const typed = ($: any) => ($ as any).prompt.context({ blocks: [] })
const seatVerbs = (seat: string, extra: Record<string, (a: any) => unknown> = {}) => ({
  'list-domains': () => ({ result: JSON.stringify({ domains: [{ id: 'dom-beta', slug: 'beta', approved: true, defaultAgentNodeId: seat }] }) }),
  'current-seat': () => ({ result: JSON.stringify({ approved: [{ slug: 'beta', name: 'BETA' }], domain: { id: 'dom-beta' }, agentNode: { id: seat } }) }),
  ...extra,
})
const mk = (on: any, sid: string, seat: string, files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n']]), extra: Record<string, (a: any) => unknown> = {}) => {
  on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
  on('turn.complete', async () => ({ text: '' }))
  on('tool.register', async () => ({ value: undefined }))
  on('clock.sleep', async () => ({ value: undefined }))
  on('prompt.context', async (_$: any, e: any) => ({ blocks: e.blocks }))
  const w = makeWorld(on, { files, cwd: '/w/b', root: '/w/b', sid })
  w.verbs = seatVerbs(seat, extra)
  return w
}
const folder = (w: any): string[] => [...w.files.keys()].filter((f: string) => f.startsWith('/w/b/') && !f.endsWith('-domain')).sort()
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
    for (const base of ['.kinitro-ai-briefing', '.kinitro-ai-state']) for (const sid of ['SA', 'SB']) expect(w.files.has(`/w/b/${base}.${sid}.json`)).toBe(true)
    expect(w.files.has('/w/b/kinitro-ai.SA.log')).toBe(true)
    expect(w.files.has('/w/b/kinitro-ai.SB.log')).toBe(true)
    expect(folder(w).filter((f) => !/\.(SA|SB)\./.test(f))).toEqual([])   // no shared name is left in the folder: inbox, outbox and prompts files included
    expect(filesA.every((f) => f.includes('.SA.'))).toBe(true)
    expect(JSON.parse(w.files.get('/w/b/.kinitro-ai-briefing.SA.json')!).agentNodeId).toBe('seat-architect')
    expect(JSON.parse(w.files.get('/w/b/.kinitro-ai-briefing.SB.json')!).agentNodeId).toBe('seat-hotfix')
    expect(w.files.get('/w/b/kinitro-ai.SA.log')).not.toContain('seat-hotfix')
    expect(w.files.get('/w/b/kinitro-ai.SB.log')).not.toContain('seat-architect')
  })

  test('the inbox of a session is written under its own name and never to the shared one', async ($, on) => {
    const files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n']])
    const msg = { at: '2026-11-30T10:00:00Z', from: 'person', text: 'hello seat', cursor: 'c1' }
    const w = mk(on, 'SA', 'seat-architect', files, { 'mirror-messaging': (a: any) => ({ result: JSON.stringify(a.action === 'fetch' ? { status: 'ok', messages: a.cursor ? [] : [msg], nextCursor: null } : { status: 'ok', rowIds: ['r1'] }) }) })
    await probe($, 'reload'); await turn($, 't1')
    expect(w.files.has('/w/b/.kinitro-ai-inbox.json')).toBe(false)
    expect(w.files.has('/w/b/.kinitro-ai-outbox.json')).toBe(false)
    expect(w.files.has('/w/b/.kinitro-ai-prompts.json')).toBe(false)
    expect(w.files.has('/w/b/.kinitro-ai-inbox.SA.json')).toBe(true)
  })

  test('a session never loads a cache whose agentNodeId differs from its seat', async ($, on) => {
    const files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n']])
    files.set(sf(CACHE, 'SA'), JSON.stringify({ raw: '## Persona\nHOTFIX cache', code: 'x', loadedAt: '2026-11-30T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-hotfix' }))
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($)
    expect(String((await probe($, 'status')))).not.toContain('HOTFIX cache')
    expect(w.files.get('/w/b/kinitro-ai.SA.log')).toMatch(/briefing cache of seat seat-hotfix ignored, this session is seat seat-architect/)
  })

  test('control: the cache of the own seat is used', async ($, on) => {
    const files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n']])
    files.set(sf(CACHE, 'SA'), JSON.stringify({ raw: '## Persona\nown cache', code: 'x', loadedAt: '2026-11-30T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' }))
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($)
    expect(w.files.get('/w/b/kinitro-ai.SA.log') ?? '').not.toMatch(/briefing cache of seat .* ignored/)
  })

  test('the migration claims a matching legacy cache once', async ($, on) => {
    const own = JSON.stringify({ raw: '## Persona\nlegacy', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-architect' })
    const files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n'], [CACHE, own]])
    const w = mk(on, 'SA', 'seat-architect', files, LIVE_DOWN)
    await typed($)
    expect(w.files.get('/w/b/kinitro-ai.SA.log')).toContain('briefing cache of seat seat-architect migrated from the shared file')   // claimed by this session
    expect(w.files.get(CACHE)).toBe('{}')            // emptied (the host has no delete): another session cannot claim it again
    w.sid = 'SB'; w.verbs = seatVerbs('seat-architect', LIVE_DOWN)
    await typed($)
    expect(w.files.get('/w/b/kinitro-ai.SB.log') ?? '').not.toContain('migrated')
  })

  test('the migration leaves a legacy cache of another seat alone', async ($, on) => {
    const foreign = JSON.stringify({ raw: '## Persona\nhotfix', code: 'x', loadedAt: '2026-11-29T00:00:00Z', domainRef: 'beta', agentNodeId: 'seat-hotfix' })
    const files = new Map<string, string>([['/w/b/.kinitro-ai-domain', 'beta\n'], [CACHE, foreign]])
    const w = mk(on, 'SC', 'seat-architect', files, LIVE_DOWN)
    await typed($)
    expect(w.files.get(CACHE)).toBe(foreign)         // left alone for its own seat
    expect(w.files.get('/w/b/kinitro-ai.SC.log')).toContain('briefing cache of seat seat-hotfix ignored')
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
