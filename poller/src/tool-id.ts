// poller/src/tool-id.ts
import type { CatalogEntry, SnapshotFile } from './sources/types.js'

/**
 * Tool id used before Cursor was renamed to Grok Build.
 * `state/events.jsonl` is append-only, so historical lines still use this id.
 * Snapshot and catalog are migrated; this alias keeps the next poll from
 * treating the rename as a mass removal plus a mass addition, and keeps
 * `first_seen_at` attached to the renamed entries.
 */
export const LEGACY_CURSOR_TOOL_ID = 'cursor'

const LEGACY_KEY_PREFIX = `${LEGACY_CURSOR_TOOL_ID}/`

export function canonicalEntryKey(key: string): string {
  if (key.startsWith(LEGACY_KEY_PREFIX)) {
    return `grokbuild/${key.slice(LEGACY_KEY_PREFIX.length)}`
  }
  return key
}

export function canonicalEntry(entry: CatalogEntry): CatalogEntry {
  if ((entry.tool as string) !== LEGACY_CURSOR_TOOL_ID) return entry
  return { ...entry, tool: 'grokbuild' }
}

/**
 * Rewrite legacy `cursor` tool ids and snapshot keys to `grokbuild`.
 * Metadata, source URLs, and fetched_at are copied through unchanged.
 * A canonical entry wins if both ids are present for the same plugin.
 */
export function canonicalizeSnapshot(snapshot: SnapshotFile): SnapshotFile {
  const entries: SnapshotFile['entries'] = {}
  let changed = false

  for (const [key, entry] of Object.entries(snapshot.entries)) {
    const nextKey = canonicalEntryKey(key)
    const nextEntry = canonicalEntry(entry)
    if (nextKey !== key || nextEntry !== entry) changed = true
    if ((entry.tool as string) === LEGACY_CURSOR_TOOL_ID && entries[nextKey]) continue
    entries[nextKey] = nextEntry
  }

  if (!changed) return snapshot
  return { ...snapshot, entries }
}
