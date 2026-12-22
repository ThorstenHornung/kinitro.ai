import { describe, expect } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, kst } from './world'

// 0.26.0 (item 4.2.1-4672 P3): the plugin must work when session.start never ran (a host that does not send it, a module that
// started late). The first prompt.submit or tool.call of such a session runs the start path: probe registration, state read,
// activity decision. prompt.submit stays the only hook that injects the per-turn context.
describe('lazy start (P3)', () => {
  const mk = (on: any) => {
    const seen: string[] = [], registered: string[] = []
    on('tool.register', async (_$: any, e: any) => { registered.push(String(e.name)); return { value: undefined } })
    on('session.turns', async () => ({ value: 0 }))
    on('prompt.submit', async (_$: any, e: any) => { seen.push((e.context ?? []).join('\n')); return { text: e.text } })
    const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'LZ1' })
    return { w, seen, registered }
  }

  test('prompt.submit without session.start gives the start briefing and registers the probe', async ($, on) => {
    const { seen, registered } = mk(on)
    expect(registered).toEqual([])
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    expect(registered).toEqual(['probe'])
    expect(seen[0]).toContain('[kinitro 0.27.27]')
    expect(seen[0]).toContain('start-text of name-agent-beta')   // 0.27.25: the start text of get-briefing, as composed by the server, at the first prompt
    expect(seen[0]).toContain('turn-text of name-agent-beta')   // and the turn text after it
    expect(seen[0]).not.toContain('instruction-persona of')   // the `instructions` list of the answer is ignored
  })

  test('a tool call of the own server without session.start also starts the session (the probe is registered once)', async ($, on) => {
    const { registered } = mk(on)
    await ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__list-domains' })
    await ($ as any).tool.call({ tool: 'mcp__plugin_kinitro_kinitro_ai__list-domains' })
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any)
    expect(registered).toEqual(['probe'])
  })
})
