import { expect } from 'claude-code/testing'
import { test } from './kit'
import { composeSections, instructionSet, noAgentNodeText } from '../hooks/register'
import { makeWorld, probe, sf, kst } from './world'

// 0.23.5/0.23.6 (PO 16.10.2026): the bind loads only the agent node's instruction set from get-briefing `instructions`
// (composed server-side: AIAgent first, then the agent node; persona: the node's replaces the AIAgent's), injected as given.
// No domain edge is read; no instruction-agent101 entry is expected or cut.

type Slot = { type: string; source: string; text: string }
const gb = (instructions: Slot[] | undefined) => () => ({ result: JSON.stringify({ status: 'ok', situation: 'ColdStart', text: 'composed', instructions }) })
const none = (type: string): Slot => ({ type, source: 'none', text: '' })
const mk = (on: any, verbs: Record<string, (a: Record<string, unknown>) => unknown>) =>
  makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'S9', verbs })
const cacheOf = (w: any) => [...w.files.entries()].find(([k, v]: [string, string]) => k.endsWith('.json') && v.includes('"source":"kinitro.ai"'))?.[1] ?? ''
const parse = (b: string) => Object.fromEntries(b.split(/^## /m).filter(Boolean).map((p) => { const [h, ...r] = p.split('\n'); return [h.trim(), r.join('\n').trim()] }))

test('the agent node persona binds', async ($, on) => {
  const w = mk(on, { 'get-briefing': gb([{ type: 'instruction-persona', source: 'node', text: 'NODE-PERSONA' }, none('instruction-standing')]) })
  await probe($, 'reload')
  expect(cacheOf(w)).toContain('NODE-PERSONA')
  expect(w.sent.some((s) => s.verb === 'list-edges')).toBe(false)
  expect(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '').toContain('instruction-persona (node)')
})

test('an AIAgent-only persona binds', async ($, on) => {
  const w = mk(on, { 'get-briefing': gb([{ type: 'instruction-persona', source: 'aiagent', text: 'AI-PERSONA' }]) })
  await probe($, 'reload')
  expect(cacheOf(w)).toContain('AI-PERSONA')
  expect(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '').toContain('instruction-persona (aiagent)')
})

test('a type missing on both tiers is left out; the bind holds when another part has text', async ($, on) => {
  const w = mk(on, { 'get-briefing': gb([none('instruction-persona'), { type: 'instruction-standing', source: 'aiagent+node', text: 'AI-RULES\n\nNODE-RULES' }]) })
  await probe($, 'reload')
  const c = cacheOf(w)
  expect(c).toContain('AI-RULES')
  expect(c).not.toContain('## Persona')
  expect(await probe($, 'status')).toContain('persona from none')
})

test('each type is injected as given; an instruction-agent101 entry is ignored', () => {
  const start = 'Expanded Agent 101\n\n## Working rules\n- 101 rule\n\n## Context nearly full\nFULL\n\n## Compaction instruction\nKEEP'
  const set = instructionSet({ instructions: [
    { type: 'instruction-agent101', source: 'aiagent', text: '## Working rules\n- OLD 101 rule\n\n## Persona\nGeneric' },
    { type: 'instruction-persona', source: 'node', text: 'Jane' },
    { type: 'instruction-standing', source: 'aiagent+node', text: '- ai rule\n\n- own rule' },
    { type: 'instruction-coldstart', source: 'aiagent', text: start }, none('instruction-postcompaction')] })!
  const s = composeSections(set, parse)
  expect(s['Persona']).toBe('Jane')
  expect(s['Working rules']).toBe('- ai rule\n\n- own rule')
  expect(s['Session start']).toBe(start)
  expect(s['After compaction']).toBe(undefined)
  expect(s['Context nearly full']).toBe('FULL')
  expect(s['Compaction instruction']).toBe('KEEP')
  expect(JSON.stringify(s)).not.toContain('OLD 101 rule')
  expect(JSON.stringify(s)).not.toContain('Agent-specific')
  expect(instructionSet({ text: 'old api' })).toBe(undefined)
})

test('a domain without an agent node is refused with a plain message', async ($, on) => {
  const w = mk(on, { 'list-domains': () => ({ result: JSON.stringify({ domains: [{ id: 'dom-beta', slug: 'beta', approved: true }] }) }) })
  await probe($, 'reload')
  const log = w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? ''
  expect(log).toContain(noAgentNodeText('beta'))
  expect(noAgentNodeText('beta')).toContain('has no agent node; add one')
  expect(w.sent.some((s) => s.verb === 'get-briefing')).toBe(false)
})

const gbRaw = (text: string, instructions: Slot[] | undefined = []) => () => ({ result: JSON.stringify({ status: 'ok', situation: 'ColdStart', text, instructions }) })
const logOf = (w: any) => w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? ''
const KEY = 'kss_' + 'A'.repeat(43)

test('no message names general-procedures, also when nothing is found', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbRaw('', [none('instruction-persona')]) })
  const st = await probe($, 'reload') + (await probe($, 'status'))
  const log = logOf(w)
  expect(log).toContain('no briefing yet')
  expect(log + st).not.toContain('general-procedures')
  expect(w.sent.some((s) => s.verb === 'list-edges')).toBe(false)
})

// #5930 T1 (case A): a get-briefing call that fails is no "no instructions yet"; its real error reaches the status and the log
test('T1: a failing get-briefing shows its own error, not "has no instructions yet"', async ($, on) => {
  // the test host turns an error answer into a deny (no server resolved in this world); the plugin's message carries the real error text either way
  const w = mk(on, { 'get-briefing': () => ({ result: `payload too large (${KEY})`, isError: true }) })
  await probe($, 'reload')
  const st = await probe($, 'status')
  const log = logOf(w)
  expect(st).toMatch(/MISSING \(get-briefing failed: .*payload too large/)
  expect(log).toMatch(/get-briefing failed: .*payload too large/)
  expect(st + log).not.toContain('has no instructions yet')
  expect(st + log).not.toContain(KEY)
  expect(cacheOf(w)).toBe('')
})

// T2 (case B): an answer that is not JSON (cut off) is "not readable", with its first 200 characters and no key
test('T2: an answer that is not readable says so, with its first 200 characters and no key', async ($, on) => {
  const w = mk(on, { 'get-briefing': () => ({ result: `{"status":"ok","text":"${'x'.repeat(300)} ${KEY}` }) })
  await probe($, 'reload')
  const st = await probe($, 'status')
  const log = logOf(w)
  expect(st).toContain('briefing answer not readable')
  expect(log).toContain('briefing answer not readable')
  expect(st + log).not.toContain('has no instructions yet')
  expect(st + log).not.toContain(KEY)
  expect(st).toContain('x'.repeat(100))
  expect(st).not.toContain('x'.repeat(201))
})

// T3 (case C): typed slots empty, text present: the composed text is the briefing, and the bind holds
test('T3: all typed slots empty but text present: set-domain binds with the text as the briefing', async ($, on) => {
  const text = 'T'.repeat(5000)
  const w = mk(on, { 'get-briefing': gbRaw(text, [none('instruction-persona'), none('instruction-standing')]) })
  const r = JSON.parse(await probe($, 'set-domain', { domain: 'beta' }))
  expect(r.bound).toBe(true)
  const cached = JSON.parse(cacheOf(w))
  expect(cached.raw).toBe(text)
  expect(logOf(w)).toContain('briefing from get-briefing text (no typed instructions)')
})

// T4: everything empty: the bind holds with an empty briefing, as the server help documents
test('T4: instructions and text empty: set-domain binds with an empty briefing and a warning', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbRaw('', []) })
  const r = JSON.parse(await probe($, 'set-domain', { domain: 'beta' }))
  expect(r.bound).toBe(true)
  expect(JSON.parse(cacheOf(w)).raw).toBe('')
  expect(logOf(w)).toContain('no briefing yet')
  expect(await probe($, 'status')).not.toContain('MISSING')
})

// T5 (regression): a normal answer with the typed slots binds as before; the text does not replace them
test('T5: typed slots present: they are the briefing, the text is not used', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbRaw('COMPOSED-TEXT', [{ type: 'instruction-persona', source: 'node', text: 'NODE-PERSONA' }]) })
  const r = JSON.parse(await probe($, 'set-domain', { domain: 'beta' }))
  expect(r.bound).toBe(true)
  expect(cacheOf(w)).toContain('NODE-PERSONA')
  expect(cacheOf(w)).not.toContain('COMPOSED-TEXT')
})

test('an API without the instruction set (answer has no instructions array) is "not readable"; no call names a node code (0.27.0, R11)', async ($, on) => {
  const w = mk(on, { 'get-briefing': () => ({ result: JSON.stringify({ status: 'ok' }) }) })
  await probe($, 'reload')
  expect(w.sent.some((s) => s.verb === 'load-node-content')).toBe(false)
  expect(w.sent.some((s) => 'nodeCode' in s.args)).toBe(false)
  expect(logOf(w)).toContain('briefing answer not readable')
  expect(logOf(w)).not.toContain('has no instructions yet')
})

// #5930 T6: a get-briefing error answer that is JSON ({ status: 'error', message }) reaches the status and the log as exactly
// "get-briefing failed: <message>", key masked. The test host turns a tool.call isError answer into a deny (T1), so the JSON answer is
// delivered unwrapped the way the direct route does: tool.call is denied, no own tool is listed, and $.mcp.call answers the error content.
test('T6: a JSON error answer from get-briefing shows its own message, not "has no instructions yet"', async ($, on) => {
  const message = `briefing store unavailable for session ${KEY}; retry later`
  const answer = JSON.stringify({ status: 'error', error: 'briefing_unavailable', message })
  const w = mk(on, { 'get-briefing': () => ({ result: answer, isError: true }) })
  on('mcp.call', async (_$: any, e: any) => {
    if (e.tool !== 'get-briefing') throw new Error(`no implementation for mcp.call ${e.tool}`)
    return { value: { content: [{ type: 'text', text: answer }], isError: true } }
  })
  await probe($, 'reload')
  const st = await probe($, 'status')
  const log = logOf(w)
  const exact = 'get-briefing failed: briefing store unavailable for session [session key held by the kinitro plugin]; retry later'
  expect(log).toContain(`briefing FAILED: ${exact}\n`)
  expect(log).toContain(`Z ${exact}\n`)
  expect(st).toContain(exact)
  expect(st + log).not.toContain('has no instructions yet')
  expect(st + log).not.toContain(KEY)
  expect(st + log).not.toContain('denied:')
  expect(cacheOf(w)).toBe('')
})
