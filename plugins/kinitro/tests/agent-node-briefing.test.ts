import { expect } from 'claude-code/testing'
import { test } from './kit'
import { noAgentNodeText } from '../hooks/register'
import { makeWorld, probe, sf, kst } from './world'

// 0.27.25 (item 4.2.1-6166, D1): the bind reads the start moment's composed text (`text` of get-briefing) and nothing else for content: the `instructions` list an answer may
// still carry is ignored. No domain edge is read. (Before 0.27.25 these tests covered the instruction set and the seven sections the plugin composed from it.)

type Slot = { type: string; source: string; text: string }
const gbText = (text: string, extra: Record<string, unknown> = {}) => () => ({ result: JSON.stringify({ status: 'ok', situation: 'ColdStart', text, ...extra }) })
const mk = (on: any, verbs: Record<string, (a: Record<string, unknown>) => unknown>) =>
  makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'S9', verbs })
const cacheOf = (w: any) => [...w.files.entries()].find(([k, v]: [string, string]) => k.endsWith('.json') && v.includes('"source":"kinitro.ai"'))?.[1] ?? ''
const logOf = (w: any) => w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? ''
const KEY = 'kss_' + 'A'.repeat(43)

test('the composed start text binds and is the start text of the briefing', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbText('COMPOSED-START-TEXT') })
  await probe($, 'reload')
  expect(JSON.parse(cacheOf(w)).texts.start.text).toBe('COMPOSED-START-TEXT')
  expect(w.sent.some((s) => s.verb === 'list-edges')).toBe(false)
  expect(logOf(w)).toContain('start text 19 chars')
})

test('the instructions list of an answer is ignored: no content is read from it', async ($, on) => {
  const slots: Slot[] = [{ type: 'instruction-persona', source: 'node', text: 'OLD-NODE-PERSONA' }, { type: 'instruction-standing', source: 'aiagent', text: 'OLD-RULES' }]
  const w = mk(on, { 'get-briefing': gbText('ONLY-THIS', { instructions: slots, agent101: 'OLD-101', generalBriefing: 'OLD-GENERAL' }) })
  await probe($, 'reload')
  const c = cacheOf(w)
  expect(c).toContain('ONLY-THIS')
  for (const old of ['OLD-NODE-PERSONA', 'OLD-RULES', 'OLD-101', 'OLD-GENERAL']) expect(c).not.toContain(old)
  expect(await probe($, 'status')).not.toContain('persona from')
})

test('a domain without an agent node is refused with a plain message', async ($, on) => {
  const w = mk(on, { 'list-domains': () => ({ result: JSON.stringify({ domains: [{ id: 'dom-beta', slug: 'beta', approved: true }] }) }) })
  await probe($, 'reload')
  expect(logOf(w)).toContain(noAgentNodeText('beta'))
  expect(noAgentNodeText('beta')).toContain('has no agent node; add one')
  expect(w.sent.some((s) => s.verb === 'get-briefing')).toBe(false)
})

test('no message names general-procedures, also when the start text is empty', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbText('') })
  const st = await probe($, 'reload') + (await probe($, 'status'))
  expect(logOf(w) + st).not.toContain('general-procedures')
  expect(w.sent.some((s) => s.verb === 'list-edges')).toBe(false)
})

// #5930 T1 (case A): a get-briefing call that fails is no "no instructions"; its real error reaches the status and the log
test('T1: a failing get-briefing shows its own error, not "no instructions"', async ($, on) => {
  // the test host turns an error answer into a deny (no server resolved in this world); the plugin's message carries the real error text either way
  const w = mk(on, { 'get-briefing': () => ({ result: `payload too large (${KEY})`, isError: true }) })
  await probe($, 'reload')
  const st = await probe($, 'status')
  const log = logOf(w)
  expect(st).toMatch(/MISSING \(get-briefing failed: .*payload too large/)
  expect(log).toMatch(/get-briefing failed: .*payload too large/)
  expect(st + log).not.toContain('no instructions')
  expect(st + log).not.toContain(KEY)
  expect(cacheOf(w)).toBe('')
})

// T2 (R5): an answer that is not JSON (cut off) is "not JSON", with its length and first 200 characters and no key
test('T2: an answer that is not JSON says so, with its length and first 200 characters and no key', async ($, on) => {
  const w = mk(on, { 'get-briefing': () => ({ result: `{"status":"ok","text":"${'x'.repeat(300)} ${KEY}` }) })
  await probe($, 'reload')
  const st = await probe($, 'status')
  const log = logOf(w)
  expect(st).toMatch(/briefing answer is not JSON \(\d+ characters\): /)
  expect(log).toContain('briefing answer is not JSON')
  expect(st + log).not.toContain('no instructions')
  expect(st + log).not.toContain(KEY)
  expect(st).toContain('x'.repeat(100))
  expect(st).not.toContain('x'.repeat(201))
})

// T3: a long start text is the start text; the bind holds
test('T3: a 5000 character start text binds with that text as the start text', async ($, on) => {
  const text = 'T'.repeat(5000)
  const w = mk(on, { 'get-briefing': gbText(text) })
  const r = JSON.parse(await probe($, 'set-domain', { domain: 'beta' }))
  expect(r.bound).toBe(true)
  expect(r.warning).toBeUndefined()
  expect(JSON.parse(cacheOf(w)).texts.start.text).toBe(text)
})

// T4 (R5): status ok with an empty start text: the bind holds with an empty start text and says exactly that
test('T4: an ok answer with an empty start text: set-domain binds with the warning "kinitro.ai gave an empty start text for this seat"', async ($, on) => {
  const w = mk(on, { 'get-briefing': gbText('') })
  const r = JSON.parse(await probe($, 'set-domain', { domain: 'beta' }))
  expect(r.bound).toBe(true)
  expect(r.warning).toContain('kinitro.ai gave an empty start text for this seat')
  expect(JSON.parse(cacheOf(w)).texts.start.text).toBe('')
  expect(logOf(w)).toContain('kinitro.ai gave an empty start text for this seat')
  expect(r.warning + logOf(w)).not.toContain('no instructions')
  expect(await probe($, 'status')).not.toContain('MISSING')
})

// T5: an answer with no `text` and no `instructions` at all is the same empty start text, not a failure
test('T5: an answer with only status ok is an empty start text, not "not readable" and not "no instructions"', async ($, on) => {
  const w = mk(on, { 'get-briefing': () => ({ result: JSON.stringify({ status: 'ok' }) }) })
  await probe($, 'reload')
  expect(w.sent.some((s) => s.verb === 'load-node-content')).toBe(false)
  expect(w.sent.some((s) => 'nodeCode' in s.args)).toBe(false)
  expect(logOf(w)).toContain('kinitro.ai gave an empty start text for this seat')
  expect(logOf(w)).not.toContain('not JSON')
  expect(logOf(w)).not.toContain('no instructions')
})

// #5930 T6: a get-briefing error answer that is JSON ({ status: 'error', message }) reaches the status and the log as exactly
// "get-briefing failed: <message>", key masked. The test host turns a tool.call isError answer into a deny (T1), so the JSON answer is
// delivered unwrapped the way the direct route does: tool.call is denied, no own tool is listed, and $.mcp.call answers the error content.
test('T6: a JSON error answer from get-briefing shows its own message, not "no instructions"', async ($, on) => {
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
  expect(st + log).not.toContain('no instructions')
  expect(st + log).not.toContain(KEY)
  expect(st + log).not.toContain('denied:')
  expect(cacheOf(w)).toBe('')
})
