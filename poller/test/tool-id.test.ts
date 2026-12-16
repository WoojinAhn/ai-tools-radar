import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { diff } from '../src/differ.js'
import { readAllEvents } from '../src/writers/events.js'
import { buildCatalog } from '../src/writers/catalog.js'
import { readSnapshot } from '../src/writers/snapshot.js'
import { entryKey, type CatalogEntry, type SnapshotFile } from '../src/sources/types.js'
import { canonicalEntry, canonicalEntryKey, canonicalizeSnapshot } from '../src/tool-id.js'

const REPO_ROOT = resolve(process.cwd(), '..')
const NOW = '2026-12-12T00:00:00.000Z'

function legacyStripe(): CatalogEntry {
  return {
    tool: 'cursor' as CatalogEntry['tool'],
    kind: 'third-party',
    id: 'stripe',
    name: 'Stripe',
    description: 'Payment processing.',
    source_url: 'https://github.com/stripe/ai',
    metadata: { extra: { displayName: 'Stripe', tags: ['payments'], stars: 12 } },
    fetched_at: '2026-04-11T00:00:00.000Z',
  }
}

describe('tool id rename', () => {
  it('maps only the tool prefix and leaves cursor inside the entry id', () => {
    expect(canonicalEntryKey('cursor/first-party/builtin/cursor-sdk')).toBe(
      'grokbuild/first-party/builtin/cursor-sdk',
    )
    expect(canonicalEntryKey('claude-code/third-party/cursor-plugin')).toBe(
      'claude-code/third-party/cursor-plugin',
    )
    expect(canonicalEntryKey('grokbuild/third-party/stripe')).toBe('grokbuild/third-party/stripe')
  })

  it('rewrites the tool id without touching metadata or upstream urls', () => {
    const before = legacyStripe()
    const after = canonicalEntry(before)
    expect(after.tool).toBe('grokbuild')
    expect(after.description).toBe(before.description)
    expect(after.source_url).toBe('https://github.com/stripe/ai')
    expect(after.fetched_at).toBe(before.fetched_at)
    expect(after.metadata).toEqual(before.metadata)
    expect(canonicalEntry({ ...before, tool: 'grokbuild' })).toMatchObject({ tool: 'grokbuild' })
  })

  it('does not emit additions or removals when a legacy snapshot matches a grokbuild fetch', () => {
    const previous = legacyStripe()
    const snapshot: SnapshotFile = {
      schema_version: 1,
      generated_at: NOW,
      entries: { 'cursor/third-party/stripe': previous },
    }
    const fetched: CatalogEntry = {
      ...previous,
      tool: 'grokbuild',
      fetched_at: '2026-12-12T05:00:00.000Z',
    }
    const canonical = canonicalizeSnapshot(snapshot)
    expect(Object.keys(canonical.entries)).toEqual(['grokbuild/third-party/stripe'])
    expect(canonical.entries['grokbuild/third-party/stripe']!.source_url).toBe(
      'https://github.com/stripe/ai',
    )
    expect(diff(canonical, [fetched], NOW)).toEqual([])
  })

  it('keeps the canonical row when a legacy key and a grokbuild key both exist', () => {
    const legacy = legacyStripe()
    const current: CatalogEntry = {
      ...legacy,
      tool: 'grokbuild',
      description: 'Current description',
    }
    const snapshot: SnapshotFile = {
      schema_version: 1,
      generated_at: NOW,
      entries: {
        'cursor/third-party/stripe': legacy,
        'grokbuild/third-party/stripe': current,
      },
    }
    const canonical = canonicalizeSnapshot(snapshot)
    expect(Object.keys(canonical.entries)).toEqual(['grokbuild/third-party/stripe'])
    expect(canonical.entries['grokbuild/third-party/stripe']!.description).toBe('Current description')
  })

  it('keeps a migrated snapshot idempotent and aligned with the catalog', async () => {
    const snapshot = await readSnapshot(resolve(REPO_ROOT, 'state/snapshot.json'))
    expect(snapshot).not.toBeNull()
    const entries = snapshot!.entries
    const keys = Object.keys(entries)

    expect(keys.some((key) => key.startsWith('cursor/'))).toBe(false)
    expect(keys.filter((key) => key.startsWith('grokbuild/')).length).toBeGreaterThan(0)
    expect([...keys].sort((a, b) => a.localeCompare(b))).toEqual(keys)
    for (const [key, entry] of Object.entries(entries)) {
      expect(entry.tool === 'claude-code' || entry.tool === 'grokbuild').toBe(true)
      expect(key).toBe(entryKey(entry))
    }
    expect(canonicalizeSnapshot(snapshot!)).toBe(snapshot)
    expect(diff(snapshot!, Object.values(entries), snapshot!.generated_at)).toEqual([])

    const catalog = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'catalog/data.json'), 'utf8'),
    ) as {
      entries: Array<{
        tool: string
        kind: string
        id: string
        first_seen_at: string
        last_updated_at: string
        source_url: string
      }>
      stats: { by_tool: Record<string, number>; latest_first_seen_at_by_tool: Record<string, string> }
    }
    const catalogKeys = catalog.entries.map((entry) => `${entry.tool}/${entry.kind}/${entry.id}`)
    expect([...catalogKeys].sort()).toEqual([...keys].sort())
    expect(catalog.stats.by_tool.cursor).toBeUndefined()
    expect(catalog.stats.by_tool.grokbuild).toBe(keys.filter((key) => key.startsWith('grokbuild/')).length)
    expect(catalog.stats.latest_first_seen_at_by_tool.cursor).toBeUndefined()
    expect(catalog.entries.some((entry) => entry.source_url.startsWith('https://github.com/cursor/plugins'))).toBe(
      true,
    )
    expect(catalog.entries.some((entry) => entry.source_url.includes('grok.com'))).toBe(false)

    const events = await readAllEvents(resolve(REPO_ROOT, 'state/events.jsonl'))
    const rebuilt = buildCatalog(Object.values(entries), events, snapshot!.generated_at)
    const rebuiltByKey = new Map(rebuilt.entries.map((entry) => [entryKey(entry), entry]))
    for (const entry of catalog.entries) {
      const key = `${entry.tool}/${entry.kind}/${entry.id}`
      const view = rebuiltByKey.get(key)
      expect(view?.first_seen_at, key).toBe(entry.first_seen_at)
      expect(view?.last_updated_at, key).toBe(entry.last_updated_at)
    }
  })
})
