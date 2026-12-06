import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  acpIsRestoreFailedReason,
  acpSessionNotRestoredItem,
  acpSessionNotRestoredRow
} from './acp-session-reopen-failure'

function rowBody(reason: string) {
  const [row] = acpSessionNotRestoredRow('lost-key', 'provider-session', 'Antigravity', reason)
  if (row?.type !== 'item.update') {
    throw new Error('expected one loss row')
  }
  return row
}

describe('acpSessionNotRestoredRow', () => {
  it.each([
    ['restore-failed', 'sessionNotRestored'],
    ['restore-failed-catch-up', 'sessionRestoredWithHistory'],
    ['mcp-servers-changed', 'sessionReplacedForMcpServers'],
    ['backend-changed', 'sessionBackendChanged'],
    ['poisoned', 'sessionBackendChanged']
  ] as const)('reports a %s replacement as %s', (reason, kind) => {
    const row = rowBody(reason)
    const words = agentSessionFailureWords(agentSessionFailureFact(kind), {
      surface: 'row',
      agentName: 'Antigravity'
    })
    expect(row).toMatchObject({
      item: acpSessionNotRestoredItem('lost-key'),
      lossWarning: true,
      body: { kind: 'status', tone: 'warning', text: words.text, failure: { kind } },
      join: { thread: 'provider-session' }
    })
  })

  it('never says a deliberate MCP replacement failed to reopen', () => {
    const { body } = rowBody('mcp-servers-changed')
    expect(body.kind === 'status' && body.text).not.toContain("couldn't reopen")
  })

  it('still re-emits missed rows for an MCP replacement', () => {
    expect(acpIsRestoreFailedReason('mcp-servers-changed')).toBe(true)
    expect(acpIsRestoreFailedReason('restore-failed-catch-up')).toBe(true)
  })
})
