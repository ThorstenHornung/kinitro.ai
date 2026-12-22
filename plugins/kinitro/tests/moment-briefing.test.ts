import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst } from './world'
import { HOOK_TEXT_MAX, HOOK_TOTAL_MAX, momentEntries, savedAnswerPath } from '../hooks/register'

// 0.27.25 (item 4.2.1-6166): the plugin asks get-briefing per moment (start, compacted, turn) and injects the composed `text` of the answer as its own context entry, unchanged.
// TC-6166-01 FirstPromptCarriesStart, 02 EveryPromptAsksTurn, 03 CompactedAtItsHook, 04 StartOnlyAtStart, 05 SavedAnswerIsRead, 06 UnreadableIsNotNoInstructions,
// 07 SizeSplitAndSay, 08 FallbackLastText, 10 NoSystemPromptAssembly. (09 RenewSameRecord is K13 to K15 in key-recovery.test.ts; 11 DocsNameTheMoments is tests/moment-docs.test.mjs.)
const NOW = Date.UTC(2026, 11, 17, 9, 30)
const KEY = 'kss_' + 'B'.repeat(43)
type Texts = { start?: string; compacted?: string; turn?: string }
const compact = ($: any, trigger = 'auto') => $.session.compact({ trigger, messages: [{ role: 'user', text: 'a', toolUses: [] }, { role: 'assistant', text: 'b', toolUses: [] }] })

// the world: get-briefing answers the text of the moment from `texts` (a test changes it); `fail.<moment>` makes that moment's call hang until the 3 s deadline passes
const mk = (on: any, texts: Texts = {}, extra: Record<string, (a: any) => unknown> = {}) => {
  const T: Texts = { start: 'START-TEXT of the seat', compacted: 'COMPACTED-TEXT of the seat', turn: 'TURN-TEXT of the seat', ...texts }
  const fail: Partial<Record<keyof Texts, boolean>> = {}
  const ctx: string[][] = []
  const turns = { n: 0 }
  const clock = mock.clock(on, { now: NOW })
  on('session.turns', async () => ({ value: turns.n }))
  on('prompt.submit', async (_$: any, e: any) => { ctx.push([...(e.context ?? [])]); return { text: e.text } })
  on('session.compact', async (_$: any, e: any) => ({ messages: e.messages.slice(-1), tokensBefore: 10, tokensAfter: 1 }))
  const w = makeWorld(on, {
    files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'M1',
    verbs: {
      'get-briefing': (a: any) => {
        const m = String(a.moment) as keyof Texts
        if (fail[m]) { setTimeout(() => { void clock.advance(3000) }, 0); return new Promise(() => {}) }
        return { result: JSON.stringify({ status: 'ok', moment: m, text: T[m] ?? '' }) }
      },
      ...extra,
    },
  })
  return { w, ctx, turns, T, fail, clock }
}
const submit = async ($: any, turns: { n: number }, text = 'p') => { await $.prompt.submit({ text, origin: { kind: 'composer' } } as any); turns.n++ }
const moments = (w: { sent: Array<{ verb: string; args: Record<string, unknown> }> }) => w.sent.filter((s) => s.verb === 'get-briefing').map((s) => String(s.args.moment))
const count = (list: string[], v: string) => list.filter((x) => x === v).length
const logOf = (w: any) => w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? ''

describe('moment texts per hook (0.27.25)', () => {
  test('TC-6166-01 FirstPromptCarriesStart: the start text is its own context entry, unchanged, after the marker entry; the turn text follows it', async ($, on) => {
    const { ctx, turns } = mk(on, { start: 'Line one of the start text.\n\n## A heading the server wrote\n- a rule' })
    await probe($, 'reload')
    await submit($, turns)
    const c = ctx[0]!
    const iStart = c.indexOf('Line one of the start text.\n\n## A heading the server wrote\n- a rule')
    const iTurn = c.indexOf('TURN-TEXT of the seat')
    expect(iStart).toBeGreaterThan(0)   // the entry is exactly the server's text, not wrapped, not headed, not cut
    expect(iTurn).toBeGreaterThan(iStart)
    expect(c[0]).toMatch(/^\[kinitro 0\.27\.27\] /)   // the marker entry stays first
  })

  test('TC-6166-02 EveryPromptAsksTurn: every prompt asks get-briefing for the turn moment, and its text is the last entry of that prompt', async ($, on) => {
    const { w, ctx, turns, T } = mk(on)
    await probe($, 'reload')
    for (const n of [1, 2, 3]) { T.turn = `TURN-${n}`; await submit($, turns) }
    expect(count(moments(w), 'turn')).toBe(3)
    expect(ctx.map((c) => c[c.length - 1])).toEqual(['TURN-1', 'TURN-2', 'TURN-3'])
  })

  test('TC-6166-03 CompactedAtItsHook: a real compaction fetches the compacted text at session.compact and the next prompt carries it once; a precompute compaction fetches nothing', async ($, on) => {
    const { w, ctx, turns } = mk(on)
    await probe($, 'reload')
    await submit($, turns)
    expect(count(moments(w), 'compacted')).toBe(0)
    await compact($, 'precompute')
    expect(count(moments(w), 'compacted')).toBe(0)   // a precompute is no compaction
    await submit($, turns)
    expect(ctx[1]!.join('\n')).not.toContain('COMPACTED-TEXT')
    await compact($)
    expect(count(moments(w), 'compacted')).toBe(1)   // fetched at its own hook
    await submit($, turns); await submit($, turns)
    expect(ctx[2]!).toContain('COMPACTED-TEXT of the seat')
    expect(ctx[3]!.join('\n')).not.toContain('COMPACTED-TEXT')   // once
    expect(count(moments(w), 'compacted')).toBe(1)               // the prompt used the held text and asked nothing more
  })

  test('TC-6166-04 StartOnlyAtStart: the start text and the start call come once per bind, not at later prompts or after a compaction', async ($, on) => {
    const { w, ctx, turns } = mk(on)
    await probe($, 'reload')
    await submit($, turns); await submit($, turns)
    await compact($)
    await submit($, turns); await submit($, turns)
    expect(ctx[0]!.join('\n')).toContain('START-TEXT of the seat')
    for (const c of ctx.slice(1)) expect(c.join('\n')).not.toContain('START-TEXT of the seat')
    expect(count(moments(w), 'start')).toBe(1)
    await probe($, 'refresh')   // a refresh is a new start
    await submit($, turns)
    expect(ctx[4]!.join('\n')).toContain('START-TEXT of the seat')
  })

  test('TC-6166-05 SavedAnswerIsRead: an answer the client saved to a file (pointer text) is read from that file', async ($, on) => {
    const { w } = mk(on, {}, {
      'get-briefing': (a: any) => (a.moment === 'start'
        ? { result: '<persisted-output>\nOutput too large (50.2KB). Full output saved to: /tmp/saved/a.txt\n\nPreview (first 2KB):\n{"status":"ok"\n...\n</persisted-output>' }
        : { result: JSON.stringify({ status: 'ok', moment: a.moment, text: 'x' }) }),
    })
    w.files.set('/tmp/saved/a.txt', JSON.stringify({ status: 'ok', moment: 'start', text: 'SAVED-START-TEXT '.repeat(10) }))
    await probe($, 'reload')
    const cache = [...w.files.entries()].find(([k, v]) => k.includes('.kinitro-ai-briefing') && v.includes('"source":"kinitro.ai"'))?.[1] ?? ''
    expect(JSON.parse(cache).texts.start.text).toBe('SAVED-START-TEXT '.repeat(10))
    expect(logOf(w)).toContain('answer read from the file the client saved it to')
    expect(logOf(w) + String(await probe($, 'status'))).not.toContain('no instructions')
    expect(savedAnswerPath({ persistedOutputPath: ' /tmp/saved/b.txt ' })).toBe('/tmp/saved/b.txt')
    expect(savedAnswerPath({ result: '<persisted-output>\nsaved to: /tmp/x/y.txt.\n</persisted-output>' })).toBe('/tmp/x/y.txt')
    expect(savedAnswerPath({ result: '{"status":"ok","text":"a"}' })).toBeUndefined()
  })

  test('TC-6166-05b SavedAnswerIsRead: the persistedOutputPath form reads its file too', async ($, on) => {
    const { w } = mk(on, {}, {
      'get-briefing': (a: any) => (a.moment === 'start'
        ? { result: 'The answer is in a file.', persistedOutputPath: '/tmp/saved/b.txt' }
        : { result: JSON.stringify({ status: 'ok', moment: a.moment, text: 'x' }) }),
    })
    w.files.set('/tmp/saved/b.txt', JSON.stringify({ status: 'ok', moment: 'start', text: 'FROM-THE-FILE' }))
    await probe($, 'reload')
    const cache = [...w.files.entries()].find(([k, v]) => k.includes('.kinitro-ai-briefing') && v.includes('"source":"kinitro.ai"'))?.[1] ?? ''
    expect(JSON.parse(cache).texts.start.text).toBe('FROM-THE-FILE')
  })

  test('TC-6166-06 UnreadableIsNotNoInstructions: a saved file that cannot be read says so, with the path and the reason, and never "no instructions"', async ($, on) => {
    const { w } = mk(on, {}, {
      'get-briefing': () => ({ result: `<persisted-output>\nOutput too large. Full output saved to: /tmp/saved/gone.txt (${KEY})\n</persisted-output>` }),
    })
    await probe($, 'reload')
    const st = String(await probe($, 'status'))
    const log = logOf(w)
    expect(st).toContain('briefing answer saved by the client to /tmp/saved/gone.txt')
    expect(st).toContain('could not be read')
    expect(log).toContain('could not be read')
    expect(st + log).not.toContain('no instructions')
    expect(st + log).not.toContain(KEY)
  })

  test('TC-6166-07 SizeSplitAndSay: a start text of 250,000 characters is split into parts of at most 100,000, the prompt carries at most 200,000, and a line says how much fits', async ($, on) => {
    const line = 'L'.repeat(99) + '\n'
    const big = line.repeat(2500)   // 250,000 characters
    const { ctx, turns } = mk(on, { start: big })
    await probe($, 'reload')
    await submit($, turns)
    const parts = ctx[0]!.filter((x) => x.startsWith('(start text, part '))
    expect(parts.length).toBe(2)
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(HOOK_TEXT_MAX)
    expect(parts.reduce((n, p) => n + p.length, 0)).toBeLessThanOrEqual(HOOK_TOTAL_MAX)
    expect(parts[0]).toMatch(/^\(start text, part 1 of 3\)\n/)
    const body = parts.map((p) => p.slice(p.indexOf('\n') + 1)).join('')
    expect(big.startsWith(body)).toBe(true)   // split at line ends, nothing lost or reordered in what is given
    const say = ctx[0]!.join('\n').match(/kinitro\.ai: the start text is 250,000 characters; only ([\d,]+) fit into this prompt\. Read the rest with get-briefing before you work\./)
    expect(say).not.toBeNull()
    expect(Number(say![1]!.replace(/,/g, ''))).toBe(body.length)
  })

  test('TC-6166-07b SizeSplitAndSay: 99,000 characters are ONE entry, unchanged, with no size line; the pure splitter agrees', async ($, on) => {
    const text = ('M'.repeat(98) + '\n').repeat(1000).slice(0, 99_000)
    const { ctx, turns } = mk(on, { start: text })
    await probe($, 'reload')
    await submit($, turns)
    expect(ctx[0]!.filter((x) => x === text).length).toBe(1)
    expect(ctx[0]!.join('\n')).not.toContain('fit into this prompt')
    const r = momentEntries('start', text)
    expect(r.entries).toEqual([text]); expect(r.cutFrom).toBeUndefined()
    const cut = momentEntries('turn', 'x'.repeat(150_000), 120_000)
    expect(cut.entries.length).toBe(1); expect(cut.cutFrom).toBe(150_000); expect(cut.given).toBeLessThanOrEqual(120_000)
  })

  test('TC-6166-08 FallbackLastText: a turn call that times out gives the last turn text under one plain line; a moment never received says so in the marker', async ($, on) => {
    const { ctx, turns, T, fail } = mk(on)
    await probe($, 'reload')
    T.turn = 'TURN-FIRST'
    await submit($, turns)
    fail.turn = true
    await submit($, turns)
    const c = ctx[1]!
    const i = c.findIndex((x) => /^kinitro\.ai could not be reached; this is the turn text received at \d\d:\d\d\.$/.test(x))
    expect(i).toBeGreaterThan(0)
    expect(c[i + 1]).toBe('TURN-FIRST')
  })

  test('TC-6166-08b FallbackLastText: no turn text ever received: nothing is injected for it and the marker names the reason', async ($, on) => {
    const { ctx, turns, fail } = mk(on)
    fail.turn = true
    await probe($, 'reload')
    await submit($, turns)
    expect(ctx[0]![0]).toContain(' · briefing turn not delivered: timeout')
    expect(ctx[0]!.join('\n')).not.toContain('TURN-TEXT')
    expect(ctx[0]!.join('\n')).toContain('START-TEXT of the seat')   // the start text still arrives
  })

  test('TC-6166-10 NoSystemPromptAssembly: prompt.context and prompt.compose add nothing; the texts arrive only through prompt.submit', async ($, on) => {
    const { ctx, turns } = mk(on)
    on('prompt.context', async (_$: any, e: any) => ({ blocks: e.blocks }))
    on('prompt.compose', async (_$: any, e: any) => ({ sections: e.sections }))
    await probe($, 'reload')
    const c: any = await ($ as any).prompt.context({ blocks: [] })
    expect(c.blocks).toEqual([])
    const s: any = await ($ as any).prompt.compose({ sections: [] })
    expect(s.sections).toEqual([])
    await submit($, turns)
    expect(ctx[0]!.join('\n')).toContain('START-TEXT of the seat')
  })
})
