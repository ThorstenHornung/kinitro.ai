import { expect } from 'claude-code/testing'
import { test } from './kit'
import { cacheMatchesSeat, sessionFileName } from '../hooks/register'

// 0.27.8: all folder artifacts which describe one Claude session must use the
// same session id as the per-session domain file.  This is deliberately a
// table so adding an artifact cannot accidentally leave one shared.
test('two seats in one folder have separate session artifacts', () => {
  const files = ['.kinitro-ai-briefing.json', '.kinitro-ai-state.json', '.kinitro-ai-inbox.json', '.kinitro-ai-outbox.json', '.kinitro-ai-prompts.json', 'kinitro-ai.log']
  for (const file of files) {
    expect(sessionFileName(file, 'architect-A')).not.toBe(sessionFileName(file, 'hotfix-B'))
    expect(sessionFileName(file, 'architect-A')).toContain('architect-A')
    expect(sessionFileName(file, 'hotfix-B')).toContain('hotfix-B')
  }
})

test('a briefing cache for another seat is ignored', () => {
  expect(cacheMatchesSeat({ agentNodeId: 'seat-hotfix' } as any, 'seat-architect')).toBe(false)
  expect(cacheMatchesSeat({ agentNodeId: 'seat-architect' } as any, 'seat-architect')).toBe(true)
})

test('only the matching seat can migrate a shared briefing cache', () => {
  const legacy = { agentNodeId: 'seat-manager' } as any
  expect(cacheMatchesSeat(legacy, 'seat-architect')).toBe(false)
  expect(cacheMatchesSeat(legacy, 'seat-manager')).toBe(true)
})
