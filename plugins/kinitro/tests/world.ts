// A small world beneath the plugin for the domain-binding tests: a file system in memory that resolves
// relative paths against the CURRENT working directory (as the host does), a session id, a working
// directory and project root the test can move, a user home, and a kinitro.ai connector serving three domains.
import { mock } from 'claude-code/testing'
import { VARIANT } from '../hooks/variant'
import { folderHash } from '../hooks/register'

export type World = { files: Map<string, string>; cwd: string; root: string; sid: string; calls: string[]; tools?: string[]; prefixes: string[]; sent: Array<{ verb: string; args: Record<string, unknown> }>; verbs?: Record<string, (args: Record<string, unknown>) => unknown>; env?: Record<string, string>; noList?: boolean; noRemove?: boolean }

const DOMAINS = ['alpha', 'beta', 'gamma']

// `tools` (optional, changeable by the test): the tool names the session lists. When set, only a tool of a listed server
// answers; a call to any other server name fails, as it does in a session that does not have that server.
// `verbs` (optional): an answer for one kinitro.ai verb, given the call's arguments; it returns the engine's tool result
// (`{ result }`, or `{ result: <text>, isError: true }` for an error answer). `sent` records every call with its arguments.
export function makeWorld(on: any, w: Omit<World, 'calls' | 'prefixes' | 'sent'>): World {
  const world: World = { ...w, calls: [], prefixes: [], sent: [] }
  // The host resolves a path before the mock sees it; on Windows it arrives with a drive letter and backslashes. Fold it back to /w/b/file.
  const abs = (raw: string) => {
    const p = raw.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
    return p.startsWith('/') ? p : `${world.cwd}/${p}`
  }
  mock.env(on, { HOME: '/u', ...(w.env ?? {}) })   // `env` (optional): more environment variables, e.g. KINITRO_AI_ENV
  on('session.id', async () => ({ value: world.sid }))
  on('session.cwd', async () => ({ value: world.cwd }))
  on('session.root', async () => ({ value: world.root }))
  on('fs.exists', async (_$: any, e: any) => ({ value: world.files.has(abs(e.path)) }))
  on('fs.read', async (_$: any, e: any) => {
    const f = abs(e.path)
    if (!world.files.has(f)) throw new Error(`ENOENT ${f}`)
    return { value: world.files.get(f)! }
  })
  on('fs.write', async (_$: any, e: any) => { world.files.set(abs(e.path), e.text); return { value: undefined } })
  // 0.27.20: the host lists a folder and removes a file (fs.remove; fs.delete is not an event) (the plugin moves or removes the files an older version left in the work tree)
  on('fs.remove', async (_$: any, e: any) => {
    if (world.noRemove) throw new Error('this host cannot remove a file')   // `noRemove` / `noList` (optional, changeable by the test): a host without the event
    world.files.delete(abs(e.path)); return { value: undefined }
  })
  on('fs.list', async (_$: any, e: any) => {
    if (world.noList) throw new Error('this host cannot list a folder')
    const dir = abs(e.path).replace(/\/+$/, '') + '/'
    return { value: [...world.files.keys()].filter((f) => f.startsWith(dir) && !f.slice(dir.length).includes('/')).map((path) => ({ path })) }
  })
  if (w.tools) on('tool.list', async () => ({ value: world.tools!.map((name) => ({ name, description: '', isMcp: true })) }))
  on('tool.call', async (_$: any, e: any) => {
    const m = /^(mcp__(?:plugin_kinitro(?:-ai(?:-test)?)?_[A-Za-z0-9_]+?|kinitro(?:_device|_test)?|kinitro_ai(?:_device(?:_test)?|_test|_Test)?|Kinitro(?:_Test)?|claude_ai_Kinitro(?:_Test)?|claude_ai_kinitro(?:_test)?)__)(.*)$/.exec(String(e.tool))
    if (!m) throw new Error(`unexpected tool ${e.tool}`)
    const prefix = m[1] as string
    if (world.tools && !world.tools.some((n) => n.startsWith(prefix))) throw new Error(`no such tool ${e.tool}`)
    world.prefixes.push(prefix)
    const verb = m[2] as string
    world.calls.push(verb + (e.domainRef ? `@${e.domainRef}` : ''))
    const { tool: _tool, ...args } = e
    world.sent.push({ verb, args })
    const custom = world.verbs?.[verb]
    if (custom) return custom(args) as any
    const out = (v: unknown) => ({ result: JSON.stringify(v) })
    if (verb === 'current-seat') return out({ approved: DOMAINS.map((d) => ({ slug: d, name: d.toUpperCase() })) })
    if (verb === 'list-domains') return out({ domains: DOMAINS.map((d) => ({ id: `dom-${d}`, slug: d, approved: true, defaultAgentNodeId: `agent-${d}` })) })
    // 0.27.0 (item 4.2.1-4316, premises 19 and 21): node codes are retired on the platform. The fake server refuses an argument `nodeCode` as the real one does
    // (graph_code_retired, naming the argument), its get-node answers `id` and `name` and no `code`, and a read with no node is the seat's own set.
    if ('nodeCode' in args || 'parentNodeCode' in args) {
      const field = 'nodeCode' in args ? 'nodeCode' : 'parentNodeCode'
      return { result: JSON.stringify({ status: 'error', error: 'graph_code_retired', field, message: `'${field}' is retired: node codes are retired. Name the node with 'node' (an id or a breadcrumb, ref/graph/paths). Nothing was done.` }), isError: true } as any
    }
    if (verb === 'get-node') return out({ id: e.nodeId, name: `name-${e.nodeId}` })
    if (verb === 'get-briefing') {
      // get-briefing answers `instructions` on every answer (the fallback that read the agent node by code is withdrawn); the texts name the seat of the bound domain
      const seat = `name-agent-${String(e.domainRef ?? 'beta')}`
      // 0.27.25 (#6166): the plugin reads ONLY `text`, the composed text of the moment (the server's render per moment); the old `instructions` list stays in the answer to show it is ignored
      const moment = String(e.moment ?? 'start')
      return out({ status: 'ok', moment, text: `${moment}-text of ${seat}`, instructions: ['instruction-persona', 'instruction-standing', 'instruction-coldstart', 'instruction-preturn-continue', 'instruction-postcompaction'].map((type) => ({ type, source: 'node', text: `${type} of ${seat}` })) })
    }
    if (verb === 'load-node-content') {
      if (e.node === undefined && /^memory-/.test(String(e.contentTypeCode))) return out({ status: 'not_found', contentTypeCode: e.contentTypeCode, reason: `Your ${e.contentTypeCode} set is empty or not written yet.` })
      return out({ contentTypeCode: e.contentTypeCode, body: `${e.contentTypeCode} of ${e.node}` })
    }
    return out({ status: 'ok' })
  })
  return world
}

export async function probe($: any, action: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r: any = await $.tool.call({ tool: `mcp__${VARIANT.name}__probe`, action, ...extra })   // review F3: the build's own probe
  return String(r.text ?? r.result)
}

// 0.27.8: the plugin's session files carry the session id in their name (.kinitro-ai-state.json -> .kinitro-ai-state.<sid>.json,
// kinitro-ai.log -> kinitro-ai.<sid>.log). `sf` maps the old shared path to the name of that session; the domain file stays shared.
export const sf = (path: string, sid: string): string => kst(path.replace(/(\.kinitro-ai-(?:briefing|state|inbox|outbox|prompts|daily))\.json$/, `$1.${sid}.json`).replace(/(kinitro-ai)\.log$/, `$1.${sid}.log`))

// 0.27.20 (item 4.2.1-5445): the plugin's per-folder files live under the user's home: /u/.kinitro-ai/folders/<hash of the folder>/<same name>.
// `kst` maps the old path in the work tree (/w/b/.kinitro-ai-domain) to that place; any other path is returned unchanged.
export const stateOf = (folder: string, name: string, home = '/u'): string => `${home}/.kinitro-ai/folders/${folderHash(folder)}/${name}`
export const kst = (path: string): string => {
  if (path.startsWith('/u/.kinitro-ai/')) return path   // already in the state place
  const i = path.lastIndexOf('/')
  const name = path.slice(i + 1)
  return /^(?:\.kinitro-ai-[^/]+|kinitro-ai(?:\.[^/]+)?\.log)$/.test(name) ? stateOf(path.slice(0, i), name) : path
}
