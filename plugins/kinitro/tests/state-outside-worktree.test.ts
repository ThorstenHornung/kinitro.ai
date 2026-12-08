import { describe, expect, mock } from 'claude-code/testing'
import { test } from './kit'
import { gitExcludePath, folderHash } from '../hooks/register'
import { makeWorld, probe, stateOf } from './world'

// 0.27.20 (item 4.2.1-5445): the plugin's local files no longer land in the session's working folder (in a cloud session: the repo checkout, where
// they showed up untracked and a Stop hook re-prompted about them). Every per-folder file lives under the user's home:
//   ~/.kinitro-ai/folders/<short hash of the working folder>/<same file name>
// Without a user home the files stay where they were and the plugin appends its patterns to <git dir>/info/exclude itself (once; never .gitignore).
const NOW = Date.parse('2026-12-08T12:00:00Z')
const done = { reason: 'answer', durationMs: 1, isAborted: false } as const
const DIR_B = '/u/.kinitro-ai/folders/7894b29c48635bca'   // pinned: folderHash('/w/b') (FNV-1a 64 over the path)
const EXCLUDE = ['.kinitro-ai-*', 'kinitro-ai.log', 'kinitro-ai.*.log']

const mk = (on: any, o: { files?: Array<[string, string]>; sid?: string; cwd?: string; env?: Record<string, string> } = {}) => {
  on('prompt.submit', async (_$: any, e: any) => ({ text: e.text }))
  on('turn.complete', async () => ({ text: '' }))
  on('tool.register', async () => ({ value: undefined }))
  mock.clock(on, { now: NOW })
  on('prompt.context', async (_$: any, e: any) => ({ blocks: e.blocks }))
  const cwd = o.cwd ?? '/w/b'
  return makeWorld(on, { files: new Map(o.files ?? []), cwd, root: cwd, sid: o.sid ?? 'S9', ...(o.env ? { env: o.env } : {}) })
}
const turn = async ($: any, id: string) => {
  await $.prompt.submit({ text: `typed ${id}`, origin: { kind: 'composer' } } as any)
  await $.turn.complete({ ...done, turnId: id, answer: `ans ${id}` } as any)
}
const pluginFiles = (w: any, dir: string): string[] => [...w.files.keys()].filter((f: string) => f.startsWith(dir) && /kinitro-ai/.test(f.slice(dir.length))).sort()
const lines = (w: any, f: string): string[] => String(w.files.get(f) ?? '').split('\n').filter(Boolean)
const GIT: Array<[string, string]> = [['/w/b/.git/HEAD', 'ref: refs/heads/main\n'], ['/w/b/.git/info/exclude', '# local excludes\n'], ['/w/b/src/app.ts', 'x']]

describe('the state of a working folder lives under the user home (0.27.20, item 4.2.1-5445)', () => {
  test('SW1: no plugin file in the working folder after the start, a turn and a reload; the files are under ~/.kinitro-ai/folders/<hash>/', async ($, on) => {
    const w = mk(on, { files: [...GIT, [`${DIR_B}/.kinitro-ai-domain`, 'beta\n']] })
    await probe($, 'reload'); await turn($, 't1'); await turn($, 't2')
    expect(pluginFiles(w, '/w/b/')).toEqual([])                       // nothing in the repo checkout
    expect([...w.files.keys()].filter((f) => f.startsWith('/w/'))).toEqual(['/w/b/.git/HEAD', '/w/b/.git/info/exclude', '/w/b/src/app.ts'])   // and nothing else changed there
    expect(w.files.get('/w/b/.git/info/exclude')).toBe('# local excludes\n')   // the exclude file is not touched while the files are under the home
    expect(w.files.has(`${DIR_B}/.kinitro-ai-state.S9.json`)).toBe(true)
    expect(w.files.has(`${DIR_B}/kinitro-ai.S9.log`)).toBe(true)
    expect(w.files.has(stateOf('/w/b', '.kinitro-ai-state.S9.json'))).toBe(true)   // the helper of the other tests agrees with the pinned directory
    expect(w.files.get('/u/.kinitro-ai/sessions/S9.json')).toContain('"home":"/w/b"')   // the session record (it always was under the home)
  })

  test('SW2: the folder key is a short stable hash of the absolute path: slashes, a trailing slash and the drive letter case do not change it', () => {
    expect(folderHash('/w/b')).toBe('7894b29c48635bca')
    expect(folderHash('/w/b/')).toBe(folderHash('/w/b'))
    expect(folderHash('/w/c')).not.toBe(folderHash('/w/b'))
    expect(folderHash('C:\\Users\\a\\proj\\')).toBe('5c596dfc23210d83')
    expect(folderHash('c:/Users/a/proj')).toBe('5c596dfc23210d83')
    expect(folderHash('/')).toBe('af63a24c860189fe')
    expect(folderHash('/w/b')).toMatch(/^[0-9a-f]{16}$/)
  })

  test('SW3: files of an older version in the working folder move to the new place when it has none, else they are deleted when empty or equal; foreign files with a similar name stay', async ($, on) => {
    const own = JSON.stringify({ mirror: 'off' })
    const legacyInbox = JSON.stringify({ messages: [{ id: 'old' }] })
    const newInbox = JSON.stringify({ messages: [{ id: 'new' }] })
    const foreign: Array<[string, string]> = [
      ['/w/b/.kinitro-ai-notes.md', 'mine'], ['/w/b/.kinitro-ai-state.json.bak', 'bak'], ['/w/b/kinitro-ai.log.old', 'old log'], ['/w/b/.kinitro-ai-domain.bak', 'beta-bak'],
      ['/w/b/.kinitro-ai-agent', 'agent'], ['/w/b/my-kinitro-ai.S9.log', 'theirs'], ['/w/b/.kinitro-ai-state.S9.json.tmp', 'tmp'], ['/w/b/.kinitro-ai-briefing.S1.JSON', 'upper'], ['/w/b/README.md', 'readme'],
    ]
    const w = mk(on, { files: [...GIT, ...foreign,
      ['/w/b/.kinitro-ai-domain', 'gamma\n'],                        // the folder default of an older version
      ['/w/b/.kinitro-ai-state.S9.json', own],                       // this session's state: moves
      ['/w/b/.kinitro-ai-outbox.OLD1.json', '[]'],                   // another session's old file (the own pattern): moves
      ['/w/b/kinitro-ai.OLD1.log', 'old log line\n'],                // likewise
      ['/w/b/.kinitro-ai-inbox.S9.json', legacyInbox],               // the new place has this one and the old file differs: the old file stays (see SW3c), the new one is used
      [`${DIR_B}/.kinitro-ai-inbox.S9.json`, newInbox],
      ['/w/b/.kinitro-ai-selection.json', '{"approved":["alpha"]}'], ['/w/b/.kinitro-ai-pending', ''],   // fixed names of the plugin: selection snapshot moves, an empty pending stub goes
    ] })
    const st = await probe($, 'reload')
    // moved
    expect(w.files.get(`${DIR_B}/.kinitro-ai-state.S9.json`)).toContain('"mirror":"off"')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-domain`)).toBe('gamma\n')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-outbox.OLD1.json`)).toBe('[]')
    expect(w.files.get(`${DIR_B}/kinitro-ai.OLD1.log`)).toBe('old log line\n')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-selection.json`)).toBe('{"approved":["alpha"]}')
    // the new place had it: the new one is used; the differing old one stays in place (an older session may still write it)
    expect(w.files.get('/w/b/.kinitro-ai-inbox.S9.json')).toBe(legacyInbox)
    expect(w.files.get(`${DIR_B}/.kinitro-ai-inbox.S9.json`)).toContain('"id":"new"')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-inbox.S9.json`)).not.toContain('"id":"old"')
    // nothing of the plugin's own is left in the working folder
    expect(pluginFiles(w, '/w/b/').filter((f) => !foreign.some(([p]) => p === f))).toEqual(['/w/b/.kinitro-ai-inbox.S9.json'])   // the one left file, and no other
    // foreign files: untouched, byte for byte
    for (const [p, text] of foreign) expect(w.files.get(p)).toBe(text)
    expect(lines(w, '/w/b/.git/info/exclude')).toEqual(['# local excludes', ...EXCLUDE])   // the one file left in the tree is ignored by git
    // and the migrated default is the one in use
    expect(st).toContain('domain: gamma')
    expect(String(w.files.get(`${DIR_B}/kinitro-ai.S9.log`))).toMatch(/state files of an older version in \/w\/b: 5 moved to \/u\/\.kinitro-ai\/folders\/7894b29c48635bca, 1 deleted/)
  })

  test('SW3b: a host that cannot remove leaves the old file as it is (never emptied: fs.write follows symlinks); a host without list moves the named files', async ($, on) => {
    const w = mk(on, { files: [['/w/b/.kinitro-ai-domain', 'gamma\n'], ['/w/b/.kinitro-ai-state.S9.json', JSON.stringify({ mirror: 'off' })], ['/w/b/.kinitro-ai-outbox.OLD1.json', '[]'], ['/w/b/.kinitro-ai-notes.md', 'mine']] })
    w.noList = true; w.noRemove = true
    await probe($, 'reload')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-domain`)).toBe('gamma\n')                     // the named files moved
    expect(w.files.get(`${DIR_B}/.kinitro-ai-state.S9.json`)).toContain('"mirror":"off"')
    expect(w.files.get('/w/b/.kinitro-ai-domain')).toBe('gamma\n')                         // could not be removed: left as it is, not emptied
    expect(w.files.get('/w/b/.kinitro-ai-outbox.OLD1.json')).toBe('[]')                    // not named, not listed: left alone (an old session's file)
    expect(w.files.get('/w/b/.kinitro-ai-notes.md')).toBe('mine')
  })

  test('SW3c: when the new place has the name, a legacy file with other content stays and git ignores it; an empty or byte-identical one is deleted; the next start retries', async ($, on) => {
    const unsent = JSON.stringify([{ sessionId: 'OLD1', turnId: 'u1', prompt: 'p', answer: 'a', domainRef: 'beta' }])
    const same = JSON.stringify({ mirror: 'on' })
    const w = mk(on, { files: [...GIT, ['/w/b/.kinitro-ai-domain', 'beta\n'],
      ['/w/b/.kinitro-ai-outbox.OLD1.json', unsent], [`${DIR_B}/.kinitro-ai-outbox.OLD1.json`, '[]'],     // differs, has content: stays
      ['/w/b/.kinitro-ai-prompts.OLD1.json', same], [`${DIR_B}/.kinitro-ai-prompts.OLD1.json`, same],     // identical: goes
      ['/w/b/.kinitro-ai-inbox.OLD1.json', ' \n'], [`${DIR_B}/.kinitro-ai-inbox.OLD1.json`, '{"messages":[]}'],   // empty: goes
    ] })
    await probe($, 'reload')
    expect(w.files.get('/w/b/.kinitro-ai-outbox.OLD1.json')).toBe(unsent)
    expect(w.files.get(`${DIR_B}/.kinitro-ai-outbox.OLD1.json`)).toBe('[]')                                // the new copy is not overwritten
    expect(w.files.has('/w/b/.kinitro-ai-prompts.OLD1.json')).toBe(false)
    expect(w.files.has('/w/b/.kinitro-ai-inbox.OLD1.json')).toBe(false)
    expect(lines(w, '/w/b/.git/info/exclude')).toEqual(['# local excludes', ...EXCLUDE])                   // what stays is ignored by git
    expect(String(w.files.get(`${DIR_B}/kinitro-ai.S9.log`))).toMatch(/stay in \/w\/b \(\.kinitro-ai-outbox\.OLD1\.json\)/)
  })

  test('SW3d: a host that cannot remove: the legacy file stays untouched and git ignores it', async ($, on) => {
    const w = mk(on, { files: [...GIT, ['/w/b/.kinitro-ai-domain', 'gamma\n']] })
    w.noRemove = true
    await probe($, 'reload')
    expect(w.files.get('/w/b/.kinitro-ai-domain')).toBe('gamma\n')
    expect(lines(w, '/w/b/.git/info/exclude')).toEqual(['# local excludes', ...EXCLUDE])
  })

  let afterFirstRun: Map<string, string> | undefined
  test('SW4a: a domain chosen in a folder is remembered per folder (first run)', async ($, on) => {
    const w = mk(on, { sid: 'S1' })
    expect(JSON.parse(await probe($, 'set-domain', { domain: 'gamma' })).bound).toBe(true)
    await turn($, 't1')
    expect(w.files.get(`${DIR_B}/.kinitro-ai-domain`)).toBe('gamma\n')
    expect(pluginFiles(w, '/w/b/')).toEqual([])
    afterFirstRun = new Map(w.files)
  })
  test('SW4b: per-folder memory survives a restart: a new session in the same folder starts with that domain, a session in another folder does not', async ($, on) => {
    expect(afterFirstRun?.size).toBeGreaterThan(0)   // SW4a ran first; without its files this test would prove nothing
    const w = mk(on, { sid: 'S2' })
    for (const [k, v] of afterFirstRun!) w.files.set(k, v)
    expect(await probe($, 'reload')).toContain('domain: gamma')
    expect(pluginFiles(w, '/w/b/')).toEqual([])
  })
  test('SW4c: ... and another folder has its own state: it does not get the domain of /w/b', async ($, on) => {
    const w = mk(on, { sid: 'S3', cwd: '/w/c' })
    for (const [k, v] of afterFirstRun!) w.files.set(k, v)
    const st = await probe($, 'reload')
    expect(st).not.toContain('domain: gamma')
    expect(st).toContain('NOT SET')
    expect(w.files.has(`/u/.kinitro-ai/folders/${folderHash('/w/c')}/.kinitro-ai-domain`)).toBe(false)
    expect(pluginFiles(w, '/w/c/')).toEqual([])
  })
})

describe('without a user home the files stay in the folder and the plugin tells git to ignore them (0.27.20)', () => {
  const NOHOME = { HOME: '' }

  test('SW5: the exclude patterns are appended once, only to <git dir>/info/exclude; .gitignore is never written', async ($, on) => {
    const w = mk(on, { env: NOHOME, files: [...GIT, ['/w/b/.gitignore', 'node_modules\n'], ['/w/b/.kinitro-ai-domain', 'beta\n']] })
    await probe($, 'reload'); await turn($, 't1'); await turn($, 't2'); await probe($, 'reload')
    expect(lines(w, '/w/b/.git/info/exclude')).toEqual(['# local excludes', ...EXCLUDE])   // each line exactly once, after the existing content
    expect(w.files.get('/w/b/.gitignore')).toBe('node_modules\n')
    expect(w.files.has('/w/b/.kinitro-ai-state.S9.json')).toBe(true)                     // the old location is used
    expect(w.files.has('/w/b/kinitro-ai.S9.log')).toBe(true)
    expect([...w.files.keys()].some((f) => f.startsWith('/u/.kinitro-ai/folders/'))).toBe(false)
  })

  test('SW5b: a line that is already there is not added again; a missing last newline is mended; a missing exclude file is created', async ($, on) => {
    const a = mk(on, { env: NOHOME, files: [['/w/b/.git/HEAD', 'x'], ['/w/b/.git/info/exclude', 'build/\n.kinitro-ai-*'], ['/w/b/.kinitro-ai-domain', 'beta\n']] })
    await probe($, 'reload'); await turn($, 't1')
    expect(a.files.get('/w/b/.git/info/exclude')).toBe('build/\n.kinitro-ai-*\nkinitro-ai.log\nkinitro-ai.*.log\n')
  })
  test('SW5c: a git directory without info/exclude gets one', async ($, on) => {
    const a = mk(on, { env: NOHOME, files: [['/w/b/.git/HEAD', 'x'], ['/w/b/.kinitro-ai-domain', 'beta\n']] })
    await probe($, 'reload')
    expect(lines(a, '/w/b/.git/info/exclude')).toEqual(EXCLUDE)
  })

  test('SW6: a folder that is no git work tree gets no exclude file anywhere', async ($, on) => {
    const w = mk(on, { env: NOHOME, files: [['/w/b/.kinitro-ai-domain', 'beta\n'], ['/w/b/src/app.ts', 'x']] })
    await probe($, 'reload'); await turn($, 't1')
    expect([...w.files.keys()].filter((f) => /exclude|gitignore/.test(f))).toEqual([])
    expect(w.files.has('/w/b/.kinitro-ai-state.S9.json')).toBe(true)
  })

  test('SW7: .git can be a file (linked worktree): the git dir is named in it and info/exclude is in the common dir', async ($, on) => {
    const w = mk(on, { env: NOHOME, files: [
      ['/w/b/.git', 'gitdir: /m/.git/worktrees/wt\n'], ['/m/.git/worktrees/wt/HEAD', 'ref: x'], ['/m/.git/worktrees/wt/commondir', '../..\n'], ['/m/.git/info/exclude', '# main\n'],
      ['/w/b/.kinitro-ai-domain', 'beta\n'],
    ] })
    await probe($, 'reload'); await turn($, 't1')
    expect(lines(w, '/m/.git/info/exclude')).toEqual(['# main', ...EXCLUDE])
    expect(w.files.get('/w/b/.git')).toBe('gitdir: /m/.git/worktrees/wt\n')            // the pointer file itself is never written
    expect([...w.files.keys()].some((f) => f.startsWith('/m/.git/worktrees/wt/info'))).toBe(false)
  })

  test('SW7b: gitExcludePath resolves a relative gitdir, a submodule style dir without commondir, and a folder inside a work tree', async () => {
    const files = new Map<string, string>([['/r/sub/.git', 'gitdir: ../.git/modules/sub'], ['/r/.git/modules/sub/HEAD', 'x'], ['/r/.git/HEAD', 'x'], ['/r/pkg/deep/f.txt', '']])
    const $: any = { fs: { exists: async (p: string) => files.has(p), read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) } } }
    expect(await gitExcludePath($, '/r/sub')).toBe('/r/.git/modules/sub/info/exclude')   // relative gitdir, no commondir
    expect(await gitExcludePath($, '/r/pkg/deep')).toBe('/r/.git/info/exclude')          // a subfolder of a work tree
    expect(await gitExcludePath($, '/r/pkg/deep/')).toBe('/r/.git/info/exclude')
    expect(await gitExcludePath($, '/elsewhere')).toBeUndefined()
  })
})

describe('the /kinitro fallback slug is for the folder that wrote it (0.27.20 review)', () => {
  const PENDING = '/u/.kinitro-ai/pending'
  const slugFor = (cwd: string, slug: string) => JSON.stringify({ cwd, slug })
  const first = async ($: any) => { await probe($, 'reload'); await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' } } as any) }

  test('SW8a: the session in the folder named in the file binds that domain and empties the file', async ($, on) => {
    const w = mk(on, { sid: 'P1', cwd: '/w/b', files: [[PENDING, slugFor('/w/b', 'gamma')]] })
    await first($)
    expect(await probe($, 'status')).toContain('domain: gamma')
    expect(w.files.get(PENDING)).toBe('')
    expect(pluginFiles(w, '/w/b/')).toEqual([])
  })

  test('SW8b: a session in another folder does not take it: it stays NOT SET and the file is left for its owner', async ($, on) => {
    const w = mk(on, { sid: 'P2', cwd: '/w/c', files: [[PENDING, slugFor('/w/b', 'gamma')]] })
    await first($)
    const st = await probe($, 'status')
    expect(st).not.toContain('domain: gamma')
    expect(st).toContain('NOT SET')
    expect(w.files.get(PENDING)).toBe(slugFor('/w/b', 'gamma'))
    expect(w.calls.some((c) => c.endsWith('@gamma'))).toBe(false)
  })

  test('SW8c: a bare slug (the 0.27.20 first form) or broken JSON in the shared file is taken by no session', async ($, on) => {
    const w = mk(on, { sid: 'P3', cwd: '/w/b', files: [[PENDING, 'gamma\n']] })
    await first($)
    expect(await probe($, 'status')).not.toContain('domain: gamma')
    expect(w.files.get(PENDING)).toBe('gamma\n')
  })
})
