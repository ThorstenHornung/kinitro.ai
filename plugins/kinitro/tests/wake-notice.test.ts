import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, kst } from './world'
import { wakeText, inboxBlock } from '../hooks/register'

// kinitro 0.27.14 (PO 07.12.2026): the wake notice told the agent that a reply typed in the turn reaches the sender and that read-chat-tail
// gives the full text of a cut-off message; both are false. The server's German frame line is shown in English.
const ID = '38ffa5bc-c75f-485c-8cda-8391ff4fa4b8'
const SEAT = '6636988a-0229-485f-bd23-d48beb8c1387'
const CHAP = '41347d55-b1f9-4d8e-8a42-f34e73b2f365'
const FRAME = "[AGENT-NACHRICHT von 'external-default'] Eine andere Agentin schreibt Dir. Antworte in diesem Kapitel; Deine Antwort geht an sie zurueck.\n\n"
const msg = (o: Record<string, unknown> = {}) => ({ at: '2026-12-07T00:16:53Z', from: 'Cloud Development B', text: FRAME + 'hand-over: #5312', id: ID, ...o }) as any

describe('wake notice (0.27.14)', () => {
  test('N1: a reply typed in the turn is said not to reach the sender; send-agent-message with the sender domain id is named', async () => {
    for (const t of [wakeText([msg()]), inboxBlock([msg()])]) {
      expect(t).toContain('A reply typed in this turn does not reach the sender')
      expect(t).toContain('send-agent-message, domain = the sender')
      expect(t).not.toContain('answer in your reply')
      expect(t).not.toContain('read-chat-tail gives the full text')
    }
  })

  test('N2: the sender domain id is taken from the frame when it has one, and the line says so when it has none', async () => {
    const withSeat = msg({ text: `[AGENT-NACHRICHT von 'Manager' (seat ${SEAT.toUpperCase()})] Eine andere Agentin schreibt Dir. x\n\nhello` })
    expect(wakeText([withSeat])).toContain(`(Cloud Development B) [from another agent; sender domain id ${SEAT}] hello`)
    expect(wakeText([msg()])).toContain('[from another agent; sender domain id not in the message, list-agents names it] hand-over: #5312')
  })

  test('N3: a long message gets the exact call that reads it in full (the content row id), also the server truncated flag; no active chapter needed', async () => {
    const long = msg({ text: FRAME + 'x'.repeat(2500) })
    const t = wakeText([long])
    expect(t).toContain(`[cut off; full text: load-node-content({"contentId":"${ID}"})]`)
    expect(t).not.toContain('x'.repeat(2001))
    expect(wakeText([msg({ trunc: true })])).toContain(`load-node-content({"contentId":"${ID}"})`)
    expect(wakeText([msg({ trunc: true, id: undefined, chap: CHAP })])).toContain(`read-chat-tail({"chatNodeId":"${CHAP}","count":5})`)
    expect(wakeText([msg()])).not.toContain('cut off')
  })

  test('N4: the German frame line is not shown; the body is', async () => {
    const t = wakeText([msg()])
    for (const de of ['AGENT-NACHRICHT', 'Eine andere Agentin', 'Antworte in diesem Kapitel', 'zurueck']) expect(t).not.toContain(de)
    expect(t).toContain('hand-over: #5312')
  })

  test('N5: more messages than listed names the chapter read that works; a message of another session of the own seat gets no reply note', async () => {
    expect(wakeText([msg({ chap: CHAP })], 30)).toContain(`The older ones: read-chat-tail({"chatNodeId":"${CHAP}","count":60})`)
    expect(wakeText([msg({ chap: CHAP })], 30)).not.toContain('read-chat-tail has the rest')
    const sib = wakeText([msg({ sib: true, text: 'from the other session' })])
    expect(sib).not.toContain('does not reach the sender')
    expect(sib).toContain('your answer in this turn reaches the same chat')
  })

  test('N6: the chapter id, the row id and the truncated flag of a fetched message reach the wake prompt', async ($, on) => {
    const clock = mock.clock(on, { now: Date.now() })
    const prompts: any[] = []
    on('turn.complete', async () => ({ text: '' }))
    on('prompt.submit', async (_$: any, e: any) => { prompts.push(e); return { text: e.text } })
    const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid: 'S9' })
    const at = new Date().toISOString()
    w.verbs = { 'mirror-messaging': (args) => args.action !== 'fetch' ? { result: JSON.stringify({ status: 'ok', rowIds: ['r1'] }) } : {
      result: JSON.stringify({ status: 'ok', target: { agentNodeId: SEAT, chapterNodeId: CHAP, resolvedBy: 'seat' }, nextCursor: 'c1',
        messages: [{ cursor: `639321994136627920|${ID}`, at, kind: 'user', sender: 'Cloud Development B', text: FRAME + 'short but cut by the server', truncated: true }] }) } }
    await $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' }).catch(() => undefined)
    await probe($, 'reload')
    await clock.advance(61_000)
    const wk = prompts.filter((p) => p.origin?.kind === 'plugin')
    expect(wk).toHaveLength(1)
    expect(wk[0].text).toContain(`load-node-content({"contentId":"${ID}"})`)
    expect(wk[0].text).toContain('does not reach the sender')
  })
})
