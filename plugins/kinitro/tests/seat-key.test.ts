import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, stateOf } from './world'
import { SEAT_KEY_MODE, SEAT_KEY_VAR, seatMirrorOffOf, keylessPath } from '../hooks/register'

// 0.27.19 (item 4.2.1-5414, option B): a session a dispatcher starts without a person (a triggered cloud session) gets the key of a
// Transactional session of its seat in KINITRO_SEAT_SESSION_KEY. The plugin opens nothing and signs in nowhere: the key is the session's
// key, get-briefing names the domain and the seat, the briefing is injected as usual, the mirror follows the seat's setting (inbound
// messages arrive either way), status shows the mode bound-by-seat-key, and the key appears in no answer, file, log line or mirror call.
const P = 'mcp__kinitro_ai__'                          // the adopted account connector
const KEY = 'kss_' + 'S'.repeat(20) + 'k'.repeat(23)   // 47 characters, the form of a session key
const SID = 'SK1'
const DOM = 'd0d00000-0000-4000-8000-0000000000d0'
const SEAT = '5ea70000-0000-4000-8000-0000000000a7'
const VERBS = ['current-seat', 'list-domains', 'open-domain', 'get-node', 'get-node-config', 'get-briefing', 'list-nodes', 'mirror-messaging', 'load-node-content', 'read-chat-tail', 'list-ui-comments', 'open-page', 'search-memory']
const TRIGGERED = { CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_ENTRYPOINT: 'remote_cowork_trigger' }
const AUTO = { options: { signInPath: 'auto' }, timeoutMs: 20000 }
const SEP = String.fromCharCode(10, 10)

type Srv = { refuse: boolean; mirror?: unknown; connectorCalls: string[] }
const ok = (v: unknown) => ({ result: JSON.stringify(v) })
const refused = () => ({ result: JSON.stringify({ status: 'error', code: 'session_key_required', message: 'This call needs a session key.' }), isError: true })
function server(s: Srv): Record<string, (a: Record<string, unknown>) => unknown> {
  const keyed = (a: Record<string, unknown>) => !s.refuse && a.domainRef === KEY
  const verbs: Record<string, (a: Record<string, unknown>) => unknown> = {
    // an agent session is not served the connector verbs: any call of them is a failure of this mode
    'open-domain': (a) => { s.connectorCalls.push('open-domain'); return ok({ status: 'approved', sessionKey: 'kss_' + 'N'.repeat(43), domain: { id: DOM }, agentNode: { id: SEAT }, a }) },
    'current-seat': () => { s.connectorCalls.push('current-seat'); return ok({ approved: [] }) },
    'list-domains': () => { s.connectorCalls.push('list-domains'); return ok({ domains: [] }) },
    'get-briefing': (a) => (keyed(a) ? ok({ status: 'ok', agentNodeId: SEAT, domain: { id: DOM, path: '. > Projects > MethOS', name: 'MethOS' }, agentNode: { id: SEAT, path: '. > Projects > MethOS > Dev', name: 'Development D1' }, instructions: [{ type: 'instruction-persona', source: 'node', text: 'PERSONA OF D1' }, { type: 'instruction-standing', source: 'node', text: 'STANDING OF D1' }] }) : refused()),
    'get-node-config': (a) => (keyed(a) ? ok({ node: a.node, effective: s.mirror === undefined ? {} : { chatMirror: s.mirror } }) : refused()),
  }
  for (const v of VERBS) if (!verbs[v]) verbs[v] = (a) => (keyed(a) ? ok({ status: 'ok' }) : refused())
  return verbs
}
const mk = (on: any, s: Srv, env: Record<string, string> = { ...TRIGGERED, [SEAT_KEY_VAR]: KEY }) => {
  const ctx: string[] = []
  on('prompt.submit', async (_$: any, e: any) => { ctx.push((e.context ?? []).join(SEP)); return { text: e.text } })
  on('turn.complete', async () => ({ text: '' }))
  const w = makeWorld(on, { files: new Map(), cwd: '/w/b', root: '/w/b', sid: SID, env, tools: VERBS.map((v) => P + v), verbs: server(s) as any })
  return Object.assign(w, { ctx })
}
const start = ($: any) => $.session.start({ isInteractive: false, surface: 'cowork', cwd: '/w/b' } as any).catch(() => undefined)
const prompt = ($: any, text = 'work on the item') => $.prompt.submit({ text, origin: { kind: 'scheduled-trigger' } } as any)
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const statusOf = async ($: any) => JSON.parse(await probe($, 'status'))
const leaks = (w: { files: Map<string, string>; ctx: string[] }, more: string[] = []) => [...w.files.values(), ...w.ctx, ...more].filter((t) => t.includes(KEY)).length

describe('bound by seat key (item 4.2.1-5414)', () => {
  test('SK1: the key from the environment binds the seat without open-domain or sign-in; get-briefing gives domain, seat and briefing', AUTO, async ($, on) => {
    const s: Srv = { refuse: false, connectorCalls: [] }
    const w = mk(on, s)
    await start($)
    await prompt($)
    expect(s.connectorCalls).toEqual([])                              // no open-domain, no current-seat, no list-domains
    expect(w.sent.filter((x) => x.verb === 'get-briefing')[0]!.args).toMatchObject({ moment: 'start', domainRef: KEY })
    expect(w.ctx[0]).toContain('PERSONA OF D1')                         // the briefing is injected as the plugin does today
    expect(w.ctx[0]).not.toContain('email')
    expect(w.ctx[0]).not.toContain('holds no session key')
    const st = await statusOf($)
    expect(st).toMatchObject({ mode: SEAT_KEY_MODE, keyHeld: true, signedIn: 'yes', domain: 'MethOS', seat: 'Development D1', problems: [] })
    expect(st.details.join('\n')).toContain(`mode: ${SEAT_KEY_MODE}`)
    expect(leaks(w, [JSON.stringify(st)])).toBe(0)                      // the key is never shown, logged or written
  })

  test('SK2: the model cannot open another domain; current-seat and list-domains answer from the briefing; every other verb carries the seat key', AUTO, async ($, on) => {
    const s: Srv = { refuse: false, connectorCalls: [] }
    const w = mk(on, s)
    await start($)
    await prompt($)
    const open: any = await $.tool.call({ tool: `${P}open-domain`, domain: 'other' })
    expect(String(open.deny ?? '')).toContain('bound by its seat key')
    const seat: any = await $.tool.call({ tool: `${P}current-seat` })
    expect(JSON.parse(seat.result)).toMatchObject({ mode: SEAT_KEY_MODE, domain: { id: DOM, name: 'MethOS' }, agentNode: { id: SEAT, name: 'Development D1' } })
    const r: any = await $.tool.call({ tool: `${P}list-nodes`, domainRef: 'methos' })
    expect(r?.isError).toBeFalsy()
    expect(w.sent.filter((x) => x.verb === 'list-nodes').pop()!.args.domainRef).toBe(KEY)   // a slug the model passes is replaced by the key
    expect(s.connectorCalls).toEqual([])
    const setDomain = JSON.parse(await probe($, 'set-domain', { domain: 'other' }))
    expect(setDomain).toMatchObject({ status: 'error', mode: SEAT_KEY_MODE })
    expect(leaks(w, [JSON.stringify(open), seat.result, String(r.result ?? '')])).toBe(0)
  })

  test('SK3: the seat setting chatMirror off: no turn is mirrored, but the chat is still fetched (inbound messages arrive)', AUTO, async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const s: Srv = { refuse: false, mirror: 'off', connectorCalls: [] }
    const w = mk(on, s)
    await start($)
    await prompt($)
    await $.turn.complete({ ...done, turnId: 't1', answer: 'did it' } as any)
    await clock.advance(61_000)
    const mm = w.sent.filter((x) => x.verb === 'mirror-messaging')
    expect(mm.filter((x) => x.args.action === 'append')).toEqual([])
    expect(mm.some((x) => x.args.action === 'fetch' && x.args.domainRef === KEY)).toBe(true)
    const st = await statusOf($)
    expect(st.mirror).toMatchObject({ on: false, inbound: true, seatSetting: 'seat setting chatMirror=off' })
  })

  test('SK4: without a seat setting the turn is mirrored with the seat key (the mirror call carries it, the model never sees it)', AUTO, async ($, on) => {
    const s: Srv = { refuse: false, connectorCalls: [] }
    const w = mk(on, s)
    await start($)
    await prompt($)
    await $.turn.complete({ ...done, turnId: 't2', answer: 'did it' } as any)
    const app = w.sent.filter((x) => x.verb === 'mirror-messaging' && x.args.action === 'append')
    expect(app.length).toBe(1)
    expect(app[0]!.args.domainRef).toBe(KEY)
    expect(JSON.stringify(app[0]!.args.answer)).not.toContain(KEY)
  })

  test('SK5: a refused seat key is not replaced: no open-domain, no sign-in, the problem is plain and the key is not shown', AUTO, async ($, on) => {
    const s: Srv = { refuse: true, connectorCalls: [] }
    const w = mk(on, s)
    await start($)
    await prompt($)
    await $.tool.call({ tool: `${P}list-nodes` })
    expect(s.connectorCalls).toEqual([])
    const st = await statusOf($)
    expect(st.mode).toBe(SEAT_KEY_MODE)
    expect(JSON.stringify(st.problems)).toContain("The seat's instructions could not be loaded")
    expect(w.ctx[0]).not.toContain('email')
    expect(leaks(w, [JSON.stringify(st)])).toBe(0)
  })

  test('SK6: a malformed value is ignored (the session works as before) and the log names the variable, not the value', AUTO, async ($, on) => {
    const s: Srv = { refuse: false, connectorCalls: [] }
    const w = mk(on, s, { ...TRIGGERED, [SEAT_KEY_VAR]: 'kss_short' })
    await start($)
    const st = await statusOf($)
    expect(st.mode).not.toBe(SEAT_KEY_MODE)
    const log = String(w.files.get(stateOf('/w/b', `kinitro-ai.${SID}.log`)) ?? '')
    expect(log).toContain(`${SEAT_KEY_VAR} is set but is not a session key; it is ignored`)
    expect(log).not.toContain('kss_short')
  })

  test('SK7 (step 1): a cloud session without a seat key takes the connector path, never the email-code sign-in', AUTO, async ($, on) => {
    const s: Srv = { refuse: true, connectorCalls: [] }
    const w = mk(on, s, { CLAUDE_CODE_REMOTE: 'true', CLAUDE_CODE_ENTRYPOINT: 'remote_desktop' })
    await start($)
    await prompt($)
    const st = await statusOf($)
    expect(st.mode).toBe('sign-in path connector')
    expect(st.details.join('\n')).toContain('sign-in path: connector (CLAUDE_CODE_REMOTE')
    expect(w.ctx.join('\n')).not.toContain('"sign-in", "email"')
    expect(JSON.stringify(st.problems)).not.toContain('email code')
    expect(String(w.files.get(stateOf('/w/b', `kinitro-ai.${SID}.log`)) ?? '')).not.toContain('sign-in path device')
  })

  test('SK8: the pure rules', () => {
    expect(seatMirrorOffOf({ effective: { chatMirror: 'off' } })).toBe(true)
    expect(seatMirrorOffOf({ effective: { chatMirror: false } })).toBe(true)
    expect(seatMirrorOffOf({ effective: { chatMirror: 'on' } })).toBe(false)
    expect(seatMirrorOffOf({ effective: {} })).toBe(false)
    expect(seatMirrorOffOf(undefined)).toBe(false)
    expect([keylessPath('connector'), keylessPath('device'), keylessPath('oauth')]).toEqual([true, true, false])
  })
})
