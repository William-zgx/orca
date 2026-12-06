import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  acpSessionNotRestoredItem,
  acpSessionNotRestoredRow
} from '../../acp/session/start/acp-session-reopen-failure'
import { createLegacyProviderTimelineIdentityScheme } from '../agent-session-timeline/provider-timeline-identity'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { journalDomainTimelineReads } from './journal-domain-timeline-reads'
import { runJournalTransaction } from './database/journal-database'
import { resolveJournalTimelineItem } from './writing/journal-timeline-resolution'

const SHIPPED_RESTORED_WITH_HISTORY =
  "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
// A row a shipped host wrote when it replaced a stale-MCP session under the restored-with-history fact.
const SHIPPED_ROW: AgentJournalItemBody = {
  kind: 'status',
  tone: 'warning',
  ...agentSessionFailureWords(agentSessionFailureFact('sessionRestoredWithHistory'), {
    surface: 'row',
    agentName: 'Antigravity'
  })
}
const FENCE = 1
const identity = createLegacyProviderTimelineIdentityScheme({
  agent: 'antigravity',
  sessionId: 'chat'
}).item({
  namespace: 'provider-session',
  key: { source: 'provider', value: acpSessionNotRestoredItem('lost-key') },
  family: 'item',
  thread: 'provider-session'
})

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chatWithShippedRow(epoch: string, hidden: boolean): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace',?,10,?)`).run(epoch, FENCE)
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch },
      {
        item: {
          itemId: agentJournalItemKey(identity),
          revision: 1,
          sequence: 10,
          observedAt: 1,
          body: SHIPPED_ROW
        },
        hidden,
        ownerFence: FENCE
      }
    )
  )
  return db
}

/** What the writer decides for the loss row a later start re-emits for the same lost session. */
function reemit(db: Database.Database, epoch: string) {
  const [row] = acpSessionNotRestoredRow(
    'lost-key',
    'provider-session',
    'Antigravity',
    'mcp-servers-changed'
  )
  if (row?.type !== 'item.update') {
    throw new Error('expected one loss row')
  }
  const target = { sessionId: 'chat', epoch }
  return runJournalTransaction(db, () =>
    resolveJournalTimelineItem(
      journalDomainTimelineReads(db, target, undefined, FENCE),
      { kind: 'acp-loss-warning', identity, body: row.body },
      AGENT_JOURNAL_THREAD_SCOPE,
      0
    )
  )
}

function storedRows(db: Database.Database) {
  return db
    .prepare(`SELECT epoch, hidden, payload_json FROM journal_items WHERE session_id='chat'`)
    .all()
}

describe('a shipped restored-with-history loss row', () => {
  it('is neither rewritten nor duplicated when a later start re-emits its loss', () => {
    expect(SHIPPED_ROW).toMatchObject({ text: SHIPPED_RESTORED_WITH_HISTORY })
    const db = chatWithShippedRow('epoch', false)
    const before = storedRows(db)
    expect(reemit(db, 'epoch')).toEqual({ kind: 'dropped' })
    expect(storedRows(db)).toEqual(before)
    expect(before).toHaveLength(1)
  })

  // The guard only sees visible rows of the current journal epoch.
  it('allows a new notice once the row is hidden', () => {
    const db = chatWithShippedRow('epoch', true)
    expect(reemit(db, 'epoch')).toMatchObject({
      kind: 'resolved',
      item: { body: { failure: { kind: 'sessionReplacedForMcpServers' } } }
    })
  })

  it('allows a new notice in a later journal epoch', () => {
    const db = chatWithShippedRow('epoch-1', false)
    db.prepare(`UPDATE journal_chat_state SET epoch='epoch-2' WHERE session_id='chat'`).run()
    expect(reemit(db, 'epoch-2')).toMatchObject({
      kind: 'resolved',
      item: { body: { failure: { kind: 'sessionReplacedForMcpServers' } } }
    })
  })
})
