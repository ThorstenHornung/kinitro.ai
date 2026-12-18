import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, kst } from './world'

// 0.27.25 (item 4.2.1-6166): there is only prompt.submit now (prompt.context and prompt.compose are gone), so every host, Cowork included, gets the
// start text at the first prompt, the compacted text at the first prompt after a compaction, and the turn text at every prompt; none of them twice.
const COWORK_ENV = { CLAUDE_CODE_ENTRYPOINT: 'remote_cowork', CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS: '1' }
const TOOLS = ['mcp__Kinitro__current-seat', 'mcp__Kinitro__list-domains', 'mcp__Kinitro__open-domain']
const compact = ($: any) => $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'a', toolUses: [] }, { role: 'assistant', text: 'b', toolUses: [] }] })
const count = (text: string, part: string) => text.split(part).length - 1

const mk = (on: any, env: Record<string, string>, tools?: string[]) => {
  const seen: string[] = [], ctx = { turns: 0 }
  mock.clock(on)
  on('session.turns', async () => ({ value: ctx.turns }))
  on('prompt.submit', async (_$: any, e: any) => { seen.push((e.context ?? []).join('\n\n')); return { text: e.text } })
  on('session.compact', async (_$: any, e: any) => ({ messages: e.messages.slice(-1), tokensBefore: 10, tokensAfter: 1 }))
  makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'CP1', tools, env })
  return { seen, ctx }
}

describe('moment texts in Cowork', () => {
  test('a Cowork-like world gets the start text at the first prompt and the compacted text after a compaction, the turn text at every prompt', async ($, on) => {
    const { seen, ctx } = mk(on, COWORK_ENV, TOOLS)
    await $.session.start({ isInteractive: false, surface: null, cwd: '/w/b' } as any).catch(() => undefined)
    await $.prompt.submit({ text: 'a', origin: { kind: 'composer' } } as any)
    ctx.turns = 1; await $.prompt.submit({ text: 'b', origin: { kind: 'composer' } } as any)
    ctx.turns = 2; await $.prompt.submit({ text: 'c', origin: { kind: 'composer' } } as any)
    await compact($)
    ctx.turns = 3; await $.prompt.submit({ text: 'd', origin: { kind: 'composer' } } as any)
    ctx.turns = 4; await $.prompt.submit({ text: 'e', origin: { kind: 'composer' } } as any)
    expect(seen[0]).toContain('start-text of')
    expect(seen[0]).toContain('turn-text of')
    expect(seen[1]).not.toContain('start-text of')   // a normal turn: the turn text only
    expect(seen[1]).toContain('turn-text of')
    expect(seen[2]).not.toContain('start-text of')
    expect(seen[3]).toContain('compacted-text of')   // the compacted moment, once
    expect(seen[3]).not.toContain('start-text of')
    expect(seen[4]).not.toContain('compacted-text of')
    expect(seen[4]).not.toContain('start-text of')
    // the status line is the marker (no band surface in Cowork)
    expect(seen[1]).toMatch(/^\[kinitro 0.27.26] .*mirror on · context /)
  })

  test('on a host that has no prompt.context or prompt.compose at all each text comes once: the start text at the first prompt, not again', async ($, on) => {
    const { seen, ctx } = mk(on, {}, undefined)
    await probe($, 'reload')
    await $.prompt.submit({ text: 'a', origin: { kind: 'composer' } } as any)
    ctx.turns = 1; await $.prompt.submit({ text: 'b', origin: { kind: 'composer' } } as any)
    await compact($)
    ctx.turns = 2; await $.prompt.submit({ text: 'c', origin: { kind: 'composer' } } as any)
    ctx.turns = 3; await $.prompt.submit({ text: 'd', origin: { kind: 'composer' } } as any)
    expect(count(seen[0] ?? '', 'start-text of')).toBe(1)
    expect(seen[1]).not.toContain('start-text of')
    expect(count(seen[2] ?? '', 'compacted-text of')).toBe(1)
    expect(seen[3]).not.toContain('compacted-text of')
  })
})
