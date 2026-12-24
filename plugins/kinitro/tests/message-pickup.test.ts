import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { makeWorld, probe, sf, kst } from './world'
import { refusedByOlderServer } from '../hooks/register'
import { CONTRACT_TEXT } from './fixtures/item6744-pickup-contract'

// Item 4.2.1-6744 (plugin 0.27.29): one session of a seat takes a message. The fetch says claims:true and also gets `open` (the messages
// still waiting); a wake claims before it is submitted, renews while it waits, confirms when its turn starts and releases when it does not.
// The fake server below answers with the shapes of fixtures/item6744-pickup-contract.json, the wire contract the server tests share.
// Each test runs a fresh plugin. Two sessions (two machines) of one seat are two tests against one server state: the first leaves it, the
// second builds it itself with the same builder, so each runs alone.
const CONTRACT_SHA256 = '2b90a2b27b570324b3267b62313f56798cd6ca317f9b34cc3cf832a571e74ec8'
const contract = JSON.parse(CONTRACT_TEXT)
const sha256 = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))).map((b) => b.toString(16).padStart(2, '0')).join('')

const LEASE_MS = 300_000, HOUR = 3600_000
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const G = (n: number) => `6f1c2b9e-8a41-4f0d-9c3a-${String(n).padStart(12, '0')}`
const ticks = (ms: number) => ((BigInt(Math.floor(ms)) + 62135596800000n) * 10000n).toString()

type Job = { status: 'waiting' | 'claimed' | 'picked_up' | 'expired'; session?: string; claimedAt?: number }
type Row = { id: string; at: number; kind: string; sender: string; text: string; job?: Job }

// one seat's chapter and its pickup jobs, as the server keeps them
const seat = () => {
  const s = {
    rows: [] as Row[], ops: [] as string[], fetches: [] as any[], n: 0,
    now: () => Date.now(),
    old: false,             // a server before this item: no `claims`, no action `pickup`
    noPickup: false,        // takes `claims`, refuses the action `pickup` with argument_invalid
    failClaims: 0, failConfirms: 0, failFetches: 0, hangConfirms: 0,
    beforeConfirm: undefined as undefined | (() => void),
    stale: undefined as undefined | any,   // the answer one claims fetch gets instead: the state read before another session's claim
    claimAs: undefined as undefined | string,   // every claim answers this entry of the contract file
    add(text: string, o: { at?: number; kind?: string; sender?: string; job?: Job | null } = {}) {
      const id = G(++s.n)
      s.rows.push({ id, at: o.at ?? Date.now() + s.n, kind: o.kind ?? 'user', sender: o.sender ?? 'Manager', text, ...(o.job === null ? {} : { job: o.job ?? { status: 'waiting' } }) })
      return id
    },
    job: (id: string) => s.rows.find((r) => r.id === id)!.job!,
    lapse(j: Job) { if (j.status === 'claimed' && s.now() - j.claimedAt! >= LEASE_MS) { j.status = 'waiting'; delete j.session; delete j.claimedAt } },
    entry(shape: string, id: string, over: Record<string, unknown> = {}) { return { ...contract[shape].results[0], messageId: id, ...over } },
    claim(sid: string, id: string): any {
      if (s.claimAs) return s.entry(s.claimAs, id)
      const row = s.rows.find((r) => r.id === id)
      if (!row) return s.entry('claimNotFound', id)
      const j = row.job
      if (!j) return s.entry('notTracked', id)
      s.lapse(j)
      if (j.status === 'waiting' || (j.status === 'claimed' && j.session === sid)) {
        const renewal = j.session === sid
        j.status = 'claimed'; j.session = sid; j.claimedAt = s.now()
        return s.entry(renewal ? 'claimRenewal' : 'claimGranted', id, { session: sid })
      }
      if (j.status === 'expired') return s.entry('claimExpired', id)
      if (j.status === 'picked_up') return s.entry(j.session === sid ? 'claimRepeat' : 'claimPickedUp', id, { session: j.session })
      return s.entry('claimTaken', id, { session: j.session })
    },
    confirm(sid: string, id: string): any {
      const j = s.rows.find((r) => r.id === id)?.job
      if (!j) return s.entry('notTracked', id)
      s.lapse(j)
      if (j.status !== 'waiting' && j.session !== sid) return s.entry('confirmTaken', id, { session: j.session })
      j.status = 'picked_up'; j.session = sid; delete j.claimedAt
      return s.entry('confirm', id, { session: sid })
    },
    release(sid: string, id: string): any {
      const j = s.rows.find((r) => r.id === id)?.job
      if (!j) return s.entry(s.rows.some((r) => r.id === id) ? 'notTracked' : 'claimNotFound', id)
      if (j.status !== 'claimed' || j.session !== sid) return s.entry('release', id, { state: j.status, granted: false })
      j.status = 'waiting'; delete j.session; delete j.claimedAt
      return s.entry('release', id)
    },
    wire(r: Row, sid: string, claims: boolean) {
      const m: any = { cursor: `${ticks(r.at)}|${r.id}`, at: new Date(r.at).toISOString(), kind: r.kind, sender: r.sender, text: r.text }
      if (!claims) return m
      m.messageId = r.id
      if (r.job) { s.lapse(r.job); m.pickup = { state: r.job.status, mine: r.job.session === sid, ...(r.job.session ? { session: r.job.session } : {}) } }
      return m
    },
    view(args: any) {
      const sid = String(args.sessionId), claims = !!args.claims
      const after = args.cursor ? BigInt(String(args.cursor).split('|')[0]!) : BigInt(ticks(s.now()))
      const rows = [...s.rows].sort((a, b) => a.at - b.at)
      const page = rows.filter((r) => BigInt(ticks(r.at)) > after).map((r) => s.wire(r, sid, claims))
      if (!claims) for (const r of rows) if (r.job && page.some((m) => String(m.cursor).endsWith(r.id))) r.job = { status: 'picked_up', session: sid }   // R7
      const open = rows.filter((r) => { if (r.job) s.lapse(r.job); return r.job?.status === 'waiting' }).map((r) => s.wire(r, sid, claims))
      const base = contract.fetchWithClaims
      return { status: 'ok', target: base.target, messages: page, ...(claims ? { open } : {}), nextCursor: page.length ? page[page.length - 1].cursor : null, more: false, hasMore: false, limit: 50, maxLimit: 100, limitCapped: false }
    },
    handle(args: any): any {
      const ok = (v: unknown) => ({ result: JSON.stringify(v) })
      const refuse = (v: unknown) => ({ result: JSON.stringify(v), isError: true })
      const sid = String(args.sessionId)
      if (args.action === 'append') return ok({ status: 'ok', rowIds: ['r1'] })
      if (args.action === 'fetch') {
        s.fetches.push(args)
        if (s.old && args.claims !== undefined) return refuse(contract.argumentUnknown)
        if (s.failFetches > 0) { s.failFetches--; return refuse({ status: 'error', error: 'mirror_fetch_failed', message: 'The pickup state could not be read.' }) }
        if (s.stale && args.claims) { const v = s.stale; s.stale = undefined; return ok(v) }
        return ok(s.view(args))
      }
      const ids = args.messageIds as string[]
      s.ops.push(`${args.op} ${sid}`)
      if (s.old || s.noPickup) return refuse(contract.argumentInvalid)
      if (args.op === 'claim' && s.failClaims > 0) { s.failClaims--; return refuse({ status: 'error', error: 'mirror_pickup_failed', message: 'The claim could not be written.' }) }
      if (args.op === 'confirm') {
        if (s.hangConfirms > 0) { s.hangConfirms--; return new Promise(() => {}) }
        if (s.failConfirms > 0) { s.failConfirms--; return refuse({ status: 'error', error: 'mirror_pickup_failed', message: 'The confirm could not be written.' }) }
        s.beforeConfirm?.(); s.beforeConfirm = undefined
      }
      const one = args.op === 'claim' ? s.claim : args.op === 'confirm' ? s.confirm : s.release
      return ok({ status: 'ok', results: ids.map((id) => one(sid, id)) })
    },
    count: (op: string) => s.ops.filter((o) => o.startsWith(op + ' ')).length,
  }
  return s
}
type Seat = ReturnType<typeof seat>

// The two two-session states. `…Start` is what the first session finds, `…AfterA` what it leaves; the second session starts from the latter.
const raceStart = () => { const s = seat(); s.add('please look at item 6744'); return s }
const raceAfterA = () => {
  const s = raceStart()
  s.stale = s.view({ sessionId: 'S-B', claims: true, cursor: `${ticks(Date.now() - HOUR)}|x` })   // B fetched before A claimed
  s.rows[0]!.job = { status: 'picked_up', session: 'S-A' }
  s.ops.push('claim S-A', 'confirm S-A')
  return s
}
const rejectedStart = () => { const s = seat(); s.add('the submit is refused'); return s }
const rejectedAfterA = () => { const s = rejectedStart(); s.ops.push('claim S-A', 'release S-A'); return s }
const stateOfSeat = (s: Seat) => ({ job: s.job(G(1)), ops: s.ops })

// one plugin session on the seat, with its own machine (files, home)
const mk = (on: any, server: Seat, sid: string) => {
  const prompts: any[] = []
  const sub = { mode: 'ok' as 'ok' | 'pending' | 'reject', calls: 0, texts: [] as string[], opsAtSubmit: [] as string[], release: undefined as undefined | (() => void) }
  on('turn.complete', async () => ({ text: '' }))
  on('prompt.submit', async (_$: any, e: any) => {
    if (e.origin?.kind === 'plugin') {
      sub.calls++; sub.texts.push(String(e.text)); sub.opsAtSubmit = [...server.ops]
      if (sub.mode === 'pending') await new Promise<void>((r) => { sub.release = r })
      else if (sub.mode === 'reject') { sub.mode = 'ok'; throw new Error('host refused the prompt') }
    }
    prompts.push(e)
    return { text: e.text }
  })
  const clock = mock.clock(on, { now: Date.now() })
  server.now = () => clock.now()
  const w = makeWorld(on, { files: new Map([[kst('/w/b/.kinitro-ai-domain'), 'beta\n']]), cwd: '/w/b', root: '/w/b', sid })
  w.verbs = { 'mirror-messaging': (args) => server.handle(args) }
  const rounds = async (n: number) => { for (let i = 0; i < n; i++) await clock.advance(i === 0 && sub.calls === 0 && !server.fetches.length ? 61_000 : 60_000) }
  const wakes = () => prompts.filter((p) => p.origin?.kind === 'plugin')
  const inbox = () => JSON.parse(String(w.files.get(sf('/w/b/.kinitro-ai-inbox.json', w.sid)) ?? '{"messages":[]}'))
  const log = () => String(w.files.get(sf('/w/b/kinitro-ai.log', w.sid)) ?? '')
  return { w, prompts, sub, clock, rounds, wakes, inbox, log }
}
const start = async ($: any) => {
  expect(await sha256(CONTRACT_TEXT)).toBe(CONTRACT_SHA256)   // the fake server answers with the agreed contract
  await $.session.start({ isInteractive: true, surface: 'terminal', cwd: '/w/b' }).catch(() => undefined)
  await probe($, 'reload')
}
const typed = async ($: any, prompts: any[], text = 'what is new?') => {
  await $.prompt.submit({ text, origin: { kind: 'composer' } } as any)
  return (prompts.filter((p) => p.origin?.kind !== 'plugin').pop()?.context ?? []).join('\n') as string
}
// the turn of a submitted wake starts: its prompt hook runs
const startTurn = async ($: any, s: ReturnType<typeof mk>, text: string) => {
  s.sub.mode = 'ok'
  await $.prompt.submit({ text, origin: { kind: 'plugin', name: 'kinitro' } } as any)
  return (s.prompts[s.prompts.length - 1]?.context ?? []).join('\n') as string
}

describe('message pickup (item 4.2.1-6744)', () => {
  test('TC-6744-19 plugin half: the fake server answers with the contract file, checked by its hash', async () => {
    expect(await sha256(CONTRACT_TEXT)).toBe(CONTRACT_SHA256)
    expect(refusedByOlderServer(contract.argumentInvalid)).toBe(true)
    expect(refusedByOlderServer(contract.argumentUnknown)).toBe(true)
    const refusal = (error: string, field: string) => refusedByOlderServer({ status: 'error', error, field })
    expect(refusal('argument_invalid', 'op')).toBe(false)
    expect(refusal('argument_invalid', 'claims')).toBe(false)
    expect(refusal('argument_invalid', 'messageIds')).toBe(false)
    expect(refusal('argument_invalid', 'cursor')).toBe(false)
    expect(refusal('argument_unknown', 'action')).toBe(false)
    expect(refusal('argument_unknown', 'op')).toBe(true)
    expect(refusal('argument_unknown', 'messageIds')).toBe(true)
    expect(refusedByOlderServer(contract.claimTaken)).toBe(false)
    // no member is null, and no pickup answer or fetch member names a client
    const walk = (v: any) => { expect(v).not.toBeNull(); if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { expect(k).not.toBe('client'); walk(x) } }
    walk(contract)
  })

  // ---- TC-6744-14: two sessions of one seat, one message -----------------------------------------------------
  test('TC-6744-14 two sessions, one message, session A: claims before its wake, wakes once and confirms once', async ($, on) => {
    const server = raceStart()
    const a = mk(on, server, 'S-A')
    await start($)
    await a.rounds(1)
    expect(a.wakes()).toHaveLength(1)
    expect(a.wakes()[0].text).toContain('please look at item 6744')
    expect(a.sub.opsAtSubmit).toEqual(['claim S-A'])   // claimed before the prompt is submitted
    await $.turn.complete({ ...done, turnId: 'a1', answer: 'ok' } as any)
    await a.rounds(3)
    expect(a.wakes()).toHaveLength(1)
    expect(server.count('confirm')).toBe(1)
    expect(stateOfSeat(server)).toEqual(stateOfSeat(raceAfterA()))   // what session B starts from
  })

  test('TC-6744-14 two sessions, one message, session B: it fetched while the message was free, its claim is refused, no wake', async ($, on) => {
    const server = raceAfterA()
    const b = mk(on, server, 'S-B')
    expect(server.stale.messages[0].pickup.state).toBe('waiting')   // both fetched before either claimed
    await start($)
    await b.rounds(4)
    expect(b.wakes()).toHaveLength(0)
    expect(server.ops.filter((o) => o === 'claim S-B')).toHaveLength(1)
    expect(server.count('confirm')).toBe(1)   // session A's only
    expect(b.inbox().messages).toHaveLength(0)   // the refused message left the inbox file
  })

  test('TC-6744-14 a message of three days ago reaches a session that binds now; a waiting message is neither old nor answered', async ($, on) => {
    const server = seat()
    const old = server.add('waiting since three days', { at: Date.now() - 72 * HOUR })
    server.add('waiting, the seat wrote after it', { at: Date.now() - 2 * HOUR })
    server.add('no job, the seat wrote after it', { at: Date.now() - 2 * HOUR + 1, job: null })
    server.add('an answer of the seat', { at: Date.now() - HOUR, kind: 'agent', sender: 'name-agent-beta', job: null })
    const told = server.add('told in the file, still waiting', { at: Date.now() - 80 * HOUR })
    const s = mk(on, server, 'S-C')
    s.w.files.set(sf('/w/b/.kinitro-ai-inbox.json', 'S-C'), JSON.stringify({ seat: 'agent-beta', boundAt: new Date().toISOString(), messages: [{ id: told, text: 'told in the file, still waiting', told: true }] }))
    await start($)
    await s.rounds(3)
    expect(s.wakes()).toHaveLength(1)
    const t = s.wakes()[0].text as string
    expect(t).toContain('waiting since three days')
    expect(t).toContain('waiting, the seat wrote after it')
    expect(t).toContain('told in the file, still waiting')
    expect(t).not.toContain('no job, the seat wrote after it')   // without a job the older rules stay
    expect(server.job(old)).toMatchObject({ status: 'picked_up', session: 'S-C' })
    expect(server.fetches.every((f) => f.claims === true)).toBe(true)
  })

  test('TC-6744-14 a claim of a session that ended lapses, and another session wakes for the message although it is two hours old', async ($, on) => {
    const server = seat()
    const id = server.add('taken by a session that ended', { at: Date.now() - 2 * HOUR })
    const s = mk(on, server, 'S-B')
    server.job(id).status = 'claimed'; server.job(id).session = 'S-A'; server.job(id).claimedAt = s.clock.now()
    await start($)
    await s.rounds(3)
    expect(s.wakes()).toHaveLength(0)
    expect(s.inbox().messages).toHaveLength(0)   // claimed by another session: not put into the inbox
    await s.rounds(3)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('taken by a session that ended')
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-B' })
  })

  for (const shape of ['claimNotFound', 'claimExpired', 'claimPickedUp']) {
    test(`TC-6744-14 a claim answered ${shape}: no wake, and the message leaves the inbox file`, async ($, on) => {
      const server = seat()
      server.add('not for this session')
      server.claimAs = shape
      const s = mk(on, server, 'S-A')
      await start($)
      await s.rounds(3)
      expect(server.count('claim')).toBeGreaterThanOrEqual(1)
      expect(s.sub.calls).toBe(0)
      expect(s.inbox().messages).toHaveLength(0)
    })
  }

  test('TC-6744-14 a claim answered claimRepeat (this session picked it up before) wakes', async ($, on) => {
    const server = seat()
    server.add('a repeat inside one session')
    server.claimAs = 'claimRepeat'
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('a repeat inside one session')
  })

  // ---- TC-6744-15: the claim lives as long as the wake waits ----------------------------------------------------
  test('TC-6744-15 a submit that waits 10 minutes renews its claim and nobody else wakes', { timeoutMs: 30000 }, async ($, on) => {
    const server = seat()
    const id = server.add('behind a long turn')
    const s = mk(on, server, 'S-A')
    s.sub.mode = 'pending'
    await start($)
    await s.rounds(1)
    expect(s.sub.calls).toBe(1)
    for (let i = 0; i < 10; i++) {
      await s.rounds(1)
      expect(server.claim('S-OTHER', id).granted).toBe(false)
    }
    expect(server.count('claim')).toBeGreaterThanOrEqual(10)
    expect(s.sub.calls).toBe(1)
    s.sub.release!()
    await s.rounds(1)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
  })

  test('TC-6744-15 a host without the prompt hook: a 10-minute turn gives one wake and the confirm goes out when the submit resolves', { timeoutMs: 30000 }, async ($, on) => {
    const server = seat()
    const id = server.add('a long turn')
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })   // in the round of the submit
    await s.rounds(10)
    await $.turn.complete({ ...done, turnId: 'long', answer: 'done' } as any)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
    expect(server.count('confirm')).toBe(1)
  })

  test('TC-6744-15 the prompt hook of a wake confirms while the submit is still pending, and the resolved submit confirms no second time', async ($, on) => {
    const server = seat()
    const id = server.add('hook before resolve')
    const s = mk(on, server, 'S-A')
    s.sub.mode = 'pending'
    await start($)
    await s.rounds(1)
    const release = s.sub.release!
    const ctx = await startTurn($, s, s.sub.texts[0]!)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    expect(ctx).not.toContain('do not act')
    release()
    await s.rounds(2)
    expect(server.count('confirm')).toBe(1)
  })

  test('TC-6744-15 a rejected submit, session A: the claim is released', async ($, on) => {
    const server = rejectedStart()
    const s = mk(on, server, 'S-A')
    s.sub.mode = 'reject'
    await start($)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(0)
    expect(stateOfSeat(server)).toEqual(stateOfSeat(rejectedAfterA()))   // released: waiting again; what session B starts from
  })

  test('TC-6744-15 a rejected submit, session B: the other session wakes for the released message', async ($, on) => {
    const server = rejectedAfterA()
    const s = mk(on, server, 'S-B')
    await start($)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('the submit is refused')
    expect(server.job(G(1))).toMatchObject({ status: 'picked_up', session: 'S-B' })
  })

  // the submit of a wake hangs past 15 minutes: released
  const hang = async ($: any, on: any) => {
    const server = seat()
    const id = server.add('stuck behind a very long turn')
    const s = mk(on, server, 'S-A')
    s.sub.mode = 'pending'
    await start($)
    await s.rounds(1)
    for (let i = 0; i < 20 && !server.count('release'); i++) await s.rounds(1)
    expect(server.count('release')).toBe(1)
    expect(server.job(id).status).toBe('waiting')
    return { server, id, s, first: s.sub.texts[0]! }
  }

  test('TC-6744-15 a released submit that still starts is told that another session handles the message', { timeoutMs: 30000 }, async ($, on) => {
    const { server, id, s, first } = await hang($, on)
    server.claim('S-OTHER', id)
    await s.rounds(2)
    expect(s.sub.calls).toBe(1)
    const ctx = await startTurn($, s, first)
    expect(ctx).toContain('another session of your seat handles')
    expect(ctx).toContain('stuck behind a very long turn')
    expect(ctx).not.toContain('New messages in your kinitro.ai chat')
    expect(server.job(id)).toMatchObject({ status: 'claimed', session: 'S-OTHER' })
  })

  test('TC-6744-15 a released submit that still starts after this session woke again is told that the message is handled', { timeoutMs: 30000 }, async ($, on) => {
    const { server, id, s, first } = await hang($, on)
    s.sub.mode = 'ok'
    await s.rounds(1)
    expect(s.sub.calls).toBe(2)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    const ctx = await startTurn($, s, first)
    expect(ctx).toContain('already handled in another turn of this session')
    expect(ctx).toContain('stuck behind a very long turn')
  })

  test('TC-6744-15 a released submit that starts before anyone took the message claims it again, confirms and acts', { timeoutMs: 30000 }, async ($, on) => {
    const { server, id, s, first } = await hang($, on)
    const ctx = await startTurn($, s, first)
    expect(ctx).not.toContain('do not act')
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    const submits = s.sub.calls
    await s.rounds(3)
    expect(s.sub.calls).toBe(submits)   // no further wake: this turn took it
  })

  test('TC-6744-15 a waiting wake whose claim another session took: its turn is told', async ($, on) => {
    const server = seat()
    const id = server.add('lost while the submit waited')
    const s = mk(on, server, 'S-A')
    s.sub.mode = 'pending'
    await start($)
    await s.rounds(1)
    server.job(id).session = 'S-OTHER'   // this session's calls failed past the lease and another one took it
    const ctx = await startTurn($, s, s.sub.texts[0]!)
    expect(ctx).toContain('another session of your seat handles these messages of this turn')
    expect(ctx).toContain('lost while the submit waited')
    expect(s.inbox().messages).toHaveLength(0)
  })

  test('TC-6744-15 a failed confirm stays in the inbox file and is sent again in the next round', async ($, on) => {
    const server = seat()
    const id = server.add('the confirm fails once')
    server.failConfirms = 1
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
    expect(server.job(id).status).toBe('claimed')
    expect(s.inbox().confirms).toEqual([id])
    await s.rounds(1)
    expect(server.count('confirm')).toBe(2)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    expect(s.inbox().confirms).toEqual([])
    expect(s.wakes()).toHaveLength(1)
  })

  test('TC-6744-15 a claim that fails submits nothing; the next round claims and wakes', async ($, on) => {
    const server = seat()
    server.add('the claim fails once')
    server.failClaims = 1
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(1)
    expect(s.sub.calls).toBe(0)
    await s.rounds(1)
    expect(s.wakes()).toHaveLength(1)
  })

  // ---- TC-6744-16: an older server, the typed prompt ---------------------------------------------------------
  test('TC-6744-16 a server that refuses claims and pickup gives the behaviour of before, until the next bind', async ($, on) => {
    const server = seat()
    server.old = true
    server.add('on an older server')
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(3)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('on an older server')
    expect(server.fetches.filter((f) => f.claims !== undefined)).toHaveLength(1)   // refused once, then never asked again
    expect(server.ops).toHaveLength(0)
    await probe($, 'set-domain', { domain: 'alpha' })   // the next bind asks again
    await s.rounds(2)
    expect(server.fetches.filter((f) => f.claims !== undefined)).toHaveLength(2)
  })

  test('TC-6744-16 a server that refuses the action pickup still wakes', async ($, on) => {
    const server = seat()
    server.noPickup = true
    server.add('pickup refused')
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(3)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('pickup refused')
    expect(server.ops).toEqual(['claim S-A'])
  })

  test('TC-6744-16 a typed prompt shows its messages after at most 2 seconds without an answer, and confirms them in the next round', async ($, on) => {
    const server = seat()
    const id = server.add('confirm does not answer')
    server.hangConfirms = 1
    const s = mk(on, server, 'S-A')
    await start($)
    let ctx: string | undefined
    const p = typed($, s.prompts).then((c) => { ctx = c })
    await s.clock.settle()
    expect(ctx).toBeUndefined()
    await s.clock.advance(2000)
    expect(ctx).toContain('confirm does not answer')
    await p
    await s.clock.advance(61_000)
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    expect(s.wakes()).toHaveLength(0)
  })

  test('TC-6744-16 a typed prompt confirms what it shows', async ($, on) => {
    const server = seat()
    const id = server.add('shown to a typed prompt')
    const s = mk(on, server, 'S-A')
    await start($)
    expect(await typed($, s.prompts)).toContain('shown to a typed prompt')
    expect(server.job(id)).toMatchObject({ status: 'picked_up', session: 'S-A' })
    await s.clock.advance(61_000)
    expect(s.wakes()).toHaveLength(0)
    expect(server.count('confirm')).toBe(1)
  })

  test('TC-6744-16 a typed prompt shows none that is answered taken; it comes back when that claim lapses', async ($, on) => {
    const server = seat()
    const id = server.add('another session was faster')
    server.add('this one is free')
    const s = mk(on, server, 'S-A')
    server.beforeConfirm = () => { server.claim('S-OTHER', id) }
    await start($)
    const ctx = await typed($, s.prompts)
    expect(ctx).toContain('this one is free')
    expect(ctx).not.toContain('another session was faster')
    expect(ctx).toContain('(1)')
    await s.clock.advance(61_000)
    expect(s.wakes()).toHaveLength(0)
    await s.rounds(6)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('another session was faster')
    expect(s.wakes()[0].text).not.toContain('this one is free')
  })

  test('TC-6744-16 a fetch that answers an error leaves the cursor; the next one delivers', async ($, on) => {
    const server = seat()
    const s = mk(on, server, 'S-A')
    await start($)
    await s.rounds(1)
    server.add('after the error')
    server.failFetches = 1
    const before = s.inbox().cursor
    await s.clock.advance(60_000)
    expect(s.inbox().cursor).toBe(before)
    expect(s.wakes()).toHaveLength(0)
    await s.clock.advance(60_000)
    expect(s.wakes()).toHaveLength(1)
    expect(s.wakes()[0].text).toContain('after the error')
  })
})
