// poller/test/main.test.ts
import { describe, it, expect, vi } from 'vitest'
import { diff } from '../src/differ.js'
import { entryKey, type SnapshotFile } from '../src/sources/types.js'
import {
  fetchAllSources,
  guardFetchedEntries,
  ownerSourceId,
  preserveFromFailedSources,
} from '../src/main.js'
import type { CatalogEntry, EntryKind, Source, ToolId } from '../src/sources/types.js'

const NOW = '2026-04-22T00:00:00.000Z'

function entry(tool: ToolId, id: string, opts: { kind?: EntryKind; builtin?: boolean } = {}): CatalogEntry {
  const extra: Record<string, unknown> = {}
  if (opts.builtin) extra.builtin = true
  return {
    tool,
    kind: opts.kind ?? 'first-party',
    id,
    name: id,
    source_url: `https://example.invalid/${id}`,
    metadata: { extra },
    fetched_at: NOW,
  }
}

function ok(id: string, entries: CatalogEntry[], tool: ToolId = 'claude-code'): Source {
  return { tool, id, fetch: async () => entries }
}

function fail(id: string, tool: ToolId = 'claude-code', message = 'boom'): Source {
  return { tool, id, fetch: async () => { throw new Error(message) } }
}

describe('fetchAllSources', () => {
  it('isolates a failing source and continues with others', async () => {
    const sources: Source[] = [
      ok('source-a', [entry('claude-code', 'a1'), entry('claude-code', 'a2')]),
      fail('source-b'),
      ok('source-c', [entry('grokbuild', 'c1')], 'grokbuild'),
    ]
    const { entries, failedSourceIds } = await fetchAllSources(sources)
    expect(entries.map((e) => e.id).sort()).toEqual(['a1', 'a2', 'c1'])
    expect([...failedSourceIds]).toEqual(['source-b'])
  })

  it('throws when every source fails', async () => {
    const sources: Source[] = [fail('source-a'), fail('source-b')]
    await expect(fetchAllSources(sources)).rejects.toThrow(/all 2 sources failed/)
  })

  it('returns empty result when there are no sources', async () => {
    const { entries, failedSourceIds } = await fetchAllSources([])
    expect(entries).toEqual([])
    expect(failedSourceIds.size).toBe(0)
  })

  it('does not short-circuit — every source is tried even after one fails', async () => {
    const cFetch = vi.fn(async () => [entry('grokbuild', 'c1')])
    const sources: Source[] = [fail('source-a'), { tool: 'grokbuild', id: 'source-c', fetch: cFetch }]
    await fetchAllSources(sources)
    expect(cFetch).toHaveBeenCalledOnce()
  })
})

describe('ownerSourceId', () => {
  it('attributes claude-code built-in skills to claude-code-builtin', () => {
    expect(ownerSourceId(entry('claude-code', 'debug', { builtin: true }))).toBe('claude-code-builtin')
  })

  it('attributes claude-code non-builtin to claude-plugins-official', () => {
    expect(ownerSourceId(entry('claude-code', 'autofix-bot', { kind: 'third-party' }))).toBe(
      'anthropics/claude-plugins-official',
    )
  })

  it('attributes grokbuild built-in commands to grokbuild-builtin-commands', () => {
    expect(ownerSourceId(entry('grokbuild', 'builtin/review', { builtin: true }))).toBe('grokbuild-builtin-commands')
  })

  it('attributes grokbuild marketplace plugins to grokbuild-marketplace, including first-party', () => {
    // First-party marketplace plugins (github.com/cursor/plugins) are not built-in commands.
    expect(ownerSourceId(entry('grokbuild', 'perigon', { kind: 'first-party' }))).toBe('grokbuild-marketplace')
    expect(ownerSourceId(entry('grokbuild', 'stripe', { kind: 'third-party' }))).toBe('grokbuild-marketplace')
  })
})

describe('preserveFromFailedSources', () => {
  const builtinDebug = entry('claude-code', 'debug', { builtin: true })
  const pluginAutofix = entry('claude-code', 'autofix-bot', { kind: 'third-party' })
  const prev = {
    [`claude-code/first-party/debug`]: builtinDebug,
    [`claude-code/third-party/autofix-bot`]: pluginAutofix,
  }

  it('preserves only entries owned by the failed source, not all entries of the same tool', () => {
    // claude-code-builtin failed; claude-plugins-official succeeded with ZERO autofix-bot (dropped upstream).
    const result = preserveFromFailedSources([], prev, new Set(['claude-code-builtin']))
    const ids = result.map((e) => e.id).sort()
    expect(ids).toEqual(['debug']) // autofix-bot must NOT be preserved
  })

  it('does not duplicate entries that the current fetch already produced', () => {
    const refreshed = entry('claude-code', 'debug', { builtin: true })
    const result = preserveFromFailedSources([refreshed], prev, new Set(['claude-code-builtin']))
    const debugs = result.filter((e) => e.id === 'debug')
    expect(debugs).toHaveLength(1)
  })

  it('returns fetched unchanged when no sources failed', () => {
    const fetched = [pluginAutofix]
    expect(preserveFromFailedSources(fetched, prev, new Set())).toBe(fetched)
  })
})

describe('guardFetchedEntries', () => {
  function snap(entries: CatalogEntry[]): Record<string, CatalogEntry> {
    const map: Record<string, CatalogEntry> = {}
    for (const e of entries) map[entryKey(e)] = e
    return map
  }

  const stripe = entry('grokbuild', 'stripe', { kind: 'third-party' })
  const perigon = entry('grokbuild', 'perigon', { kind: 'first-party' })
  const builtin = entry('grokbuild', 'builtin/review', { builtin: true })
  const claude = entry('claude-code', 'autofix-bot', { kind: 'third-party' })

  it('preserves marketplace plugins when that source returns nothing', () => {
    const prev = snap([stripe, perigon, claude])
    const { entries, failedSourceIds } = guardFetchedEntries([claude], prev, new Set())
    expect([...failedSourceIds]).toEqual(['grokbuild-marketplace'])
    expect(entries.map((e) => e.id).sort()).toEqual(['autofix-bot', 'perigon', 'stripe'])
  })

  it('preserves built-in commands without resurrecting marketplace plugins', () => {
    const prev = snap([stripe, perigon, builtin])
    const refreshed = entry('grokbuild', 'stripe', { kind: 'third-party' })
    const stillThere = entry('grokbuild', 'perigon', { kind: 'first-party' })
    const { entries, failedSourceIds } = guardFetchedEntries([refreshed, stillThere], prev, new Set())
    expect([...failedSourceIds]).toEqual(['grokbuild-builtin-commands'])
    expect(entries.map((e) => e.id).sort()).toEqual(['builtin/review', 'perigon', 'stripe'])
  })

  it('does not preserve a genuine single-plugin removal', () => {
    const paddle = entry('grokbuild', 'paddle', { kind: 'third-party' })
    const prev = snap([stripe, paddle])
    const { entries, failedSourceIds } = guardFetchedEntries([stripe], prev, new Set())
    expect(failedSourceIds.size).toBe(0)
    expect(entries.map((e) => e.id)).toEqual(['stripe'])
  })

  it('keeps prior marketplace rows when the source threw and built-ins succeeded', () => {
    const prev = snap([stripe, perigon, builtin])
    const { entries, failedSourceIds } = guardFetchedEntries(
      [builtin],
      prev,
      new Set(['grokbuild-marketplace']),
    )
    expect(failedSourceIds.has('grokbuild-marketplace')).toBe(true)
    expect(entries.map((e) => e.id).sort()).toEqual(['builtin/review', 'perigon', 'stripe'])
  })

  it('does not flag a source that was already empty', () => {
    const prev = snap([claude])
    const { entries, failedSourceIds } = guardFetchedEntries([claude], prev, new Set())
    expect(failedSourceIds.size).toBe(0)
    expect(entries.map((e) => e.id)).toEqual(['autofix-bot'])
  })

  it('returns the fetch unchanged when there is no previous snapshot', () => {
    const result = guardFetchedEntries([stripe], null, new Set())
    expect(result.entries).toEqual([stripe])
    expect(result.failedSourceIds.size).toBe(0)
  })

  it('does not wipe grokbuild rows or emit removals when the whole tool comes back empty', () => {
    const prevEntries = snap([stripe, perigon, claude])
    const prev: SnapshotFile = {
      schema_version: 1,
      generated_at: NOW,
      entries: prevEntries,
    }
    const { entries } = guardFetchedEntries([claude], prevEntries, new Set())
    const events = diff(prev, entries, NOW)
    expect(events.filter((e) => e.type === 'removed')).toEqual([])
    expect(entries.map((e) => entryKey(e)).sort()).toEqual(Object.keys(prevEntries).sort())
  })
})
