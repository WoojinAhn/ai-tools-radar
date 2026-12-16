// poller/src/main.ts
import { Octokit } from '@octokit/rest'
import { resolve } from 'node:path'
import { diff } from './differ.js'
import { registerSources } from './sources/index.js'
import { entryKey, type CatalogEntry, type Event, type Source } from './sources/types.js'
import { buildCatalog, writeCatalog } from './writers/catalog.js'
import { writeDigest } from './writers/digest-md.js'
import { appendEvents, readAllEvents } from './writers/events.js'
import { readSnapshot, writeSnapshot } from './writers/snapshot.js'
import { writeArtifacts } from './writers/artifacts.js'
import { writeFileAtomic } from './writers/fs-utils.js'
import { enrichStars } from './enrich-stars.js'
import { canonicalizeSnapshot } from './tool-id.js'

const REPO_ROOT = resolve(process.cwd(), '..')
// `npm run poll` is invoked with cwd = poller/, so repo root is one level up.

const PATHS = {
  snapshot: `${REPO_ROOT}/state/snapshot.json`,
  events: `${REPO_ROOT}/state/events.jsonl`,
  catalog: `${REPO_ROOT}/catalog/data.json`,
  digestDir: `${REPO_ROOT}/digests`,
  artifactDir: `${resolve(process.cwd(), 'out')}`,
}

export interface FetchResult {
  entries: CatalogEntry[]
  failedSourceIds: Set<string>
}

export async function fetchAllSources(sources: Source[]): Promise<FetchResult> {
  const entries: CatalogEntry[] = []
  const failedSourceIds = new Set<string>()
  for (const source of sources) {
    try {
      const fetched = await source.fetch()
      console.log(`[poller] ${source.id}: ${fetched.length} entries`)
      entries.push(...fetched)
    } catch (err) {
      failedSourceIds.add(source.id)
      console.error(`[poller] ${source.id}: fetch failed — ${(err as Error).message}`)
    }
  }
  if (sources.length > 0 && failedSourceIds.size === sources.length) {
    throw new Error(`all ${sources.length} sources failed`)
  }
  return { entries, failedSourceIds }
}

/**
 * Attribute a catalog entry back to the source that produced it.
 * Used to preserve snapshot entries when their originating source fails on this poll,
 * instead of wrongly emitting removal events for every entry of the same tool.
 *
 * Grok Build marketplace plugins are first-party when `repositoryUrl` points at
 * github.com/cursor/plugins (the repo URL did not move with the rename), but
 * they still come from `grokbuild-marketplace`.
 * Only `metadata.extra.builtin === true` entries come from `grokbuild-builtin-commands`.
 */
export function ownerSourceId(entry: CatalogEntry): string {
  // Accept a pre-rename snapshot row so a missed canonicalize cannot orphan it.
  const tool = (entry.tool as string) === 'cursor' ? 'grokbuild' : entry.tool
  if (tool === 'claude-code') {
    if (entry.metadata.extra?.builtin === true) return 'claude-code-builtin'
    return 'anthropics/claude-plugins-official'
  }
  if (tool === 'grokbuild') {
    if (entry.metadata.extra?.builtin === true) return 'grokbuild-builtin-commands'
    return 'grokbuild-marketplace'
  }
  return 'unknown'
}

/**
 * Sources that previously contributed entries and now returned none.
 * A genuine upstream wipe of an entire source is suspicious: treat it as a
 * failure so prior rows are preserved instead of committed away.
 */
export function suspiciousEmptySourceIds(
  fetched: CatalogEntry[],
  prevEntries: Record<string, CatalogEntry>,
): string[] {
  const fetchedCounts = new Map<string, number>()
  for (const entry of fetched) {
    const id = ownerSourceId(entry)
    fetchedCounts.set(id, (fetchedCounts.get(id) ?? 0) + 1)
  }
  const prevCounts = new Map<string, number>()
  for (const prev of Object.values(prevEntries)) {
    const id = ownerSourceId(prev)
    prevCounts.set(id, (prevCounts.get(id) ?? 0) + 1)
  }
  const ids: string[] = []
  for (const [sourceId, prevCount] of prevCounts) {
    if (prevCount > 0 && (fetchedCounts.get(sourceId) ?? 0) === 0) ids.push(sourceId)
  }
  ids.sort()
  return ids
}

/**
 * Apply fetch-failure preservation and the empty-source guard, then check that
 * every entry owned by a failed source is still present.
 */
export function guardFetchedEntries(
  fetched: CatalogEntry[],
  prevEntries: Record<string, CatalogEntry> | null,
  failedSourceIds: ReadonlySet<string>,
): { entries: CatalogEntry[]; failedSourceIds: Set<string> } {
  const failed = new Set(failedSourceIds)
  if (prevEntries) {
    for (const id of suspiciousEmptySourceIds(fetched, prevEntries)) failed.add(id)
  }
  const entries = prevEntries
    ? preserveFromFailedSources(fetched, prevEntries, failed)
    : fetched
  if (prevEntries) {
    const have = new Set(entries.map((e) => entryKey(e)))
    for (const [key, prev] of Object.entries(prevEntries)) {
      const owner = ownerSourceId(prev)
      if (failed.has(owner) && !have.has(key)) {
        throw new Error(`[poller] failed to preserve ${key} from failed source ${owner}`)
      }
    }
  }
  return { entries, failedSourceIds: failed }
}

export function preserveFromFailedSources(
  fetched: CatalogEntry[],
  prevEntries: Record<string, CatalogEntry>,
  failedSourceIds: Set<string>,
): CatalogEntry[] {
  if (failedSourceIds.size === 0) return fetched
  const haveKeys = new Set(fetched.map((e) => `${e.tool}/${e.kind}/${e.id}`))
  const preserved = [...fetched]
  for (const [key, prev] of Object.entries(prevEntries)) {
    if (haveKeys.has(key)) continue
    if (failedSourceIds.has(ownerSourceId(prev))) preserved.push(prev)
  }
  return preserved
}

async function main(): Promise<void> {
  const now = new Date().toISOString()
  const date = now.slice(0, 10)

  const token = process.env.GITHUB_TOKEN
  if (!token) {
    console.error('[poller] GITHUB_TOKEN not set')
    process.exit(1)
  }

  const octokit = new Octokit({ auth: token })
  const sources = registerSources(octokit)

  console.log(`[poller] fetching from ${sources.length} source(s)`)
  const { entries: fetchedEntries, failedSourceIds } = await fetchAllSources(sources)

  const loadedSnapshot = await readSnapshot(PATHS.snapshot)
  // Fold a pre-rename snapshot (`cursor/...`) onto `grokbuild/...` before diffing
  // so the rename is not committed as removals and additions.
  const prevSnapshot = loadedSnapshot ? canonicalizeSnapshot(loadedSnapshot) : null
  const guarded = guardFetchedEntries(
    fetchedEntries,
    prevSnapshot?.entries ?? null,
    failedSourceIds,
  )
  for (const id of guarded.failedSourceIds) {
    if (!failedSourceIds.has(id)) {
      console.error(
        `[poller] ${id}: returned 0 entries but snapshot has prior entries — preserving previous entries`,
      )
    }
  }
  const fetched = guarded.entries

  await enrichStars(fetched, octokit)

  if (!prevSnapshot) {
    console.log('[poller] bootstrap mode: no prior snapshot, writing initial state')
    await writeSnapshot(PATHS.snapshot, fetched, now)
    const catalog = buildCatalog(fetched, [], now)
    await writeCatalog(PATHS.catalog, catalog)

    // Bootstrap writes only a commit message — no events, no digest.
    const bootstrapCommitMsg =
      `chore: bootstrap initial snapshot (${fetched.length} entries)\n\n` +
      `Auto-generated by daily-poll.yml (bootstrap mode).\n`
    await writeFileAtomic(`${PATHS.artifactDir}/commit-message.txt`, bootstrapCommitMsg)
    console.log('[poller] bootstrap complete')
    return
  }

  const events: Event[] = diff(prevSnapshot, fetched, now)

  // Always rewrite snapshot & catalog (star counts change even without diff events)
  await writeSnapshot(PATHS.snapshot, fetched, now)

  const allEvents = events.length > 0
    ? await appendEvents(PATHS.events, events).then(() => readAllEvents(PATHS.events))
    : await readAllEvents(PATHS.events)

  const catalog = buildCatalog(fetched, allEvents, now)
  await writeCatalog(PATHS.catalog, catalog)

  if (events.length === 0) {
    const preserved = [...guarded.failedSourceIds].sort()
    const note = preserved.length > 0
      ? `Preserved prior entries from failed source(s): ${preserved.join(', ')}.\n`
      : 'No additions or metadata changes.\n'
    const msg = `chore: update star counts (${date})\n\n${note}`
    await writeFileAtomic(`${PATHS.artifactDir}/commit-message.txt`, msg)
    console.log('[poller] no diff events (snapshot/catalog updated for stars)')
    return
  }

  const addedCount = events.filter((e) => e.type === 'added').length
  const removedCount = events.filter((e) => e.type === 'removed').length
  const updatedCount = events.filter((e) => e.type === 'updated').length
  console.log(`[poller] ${addedCount} added, ${removedCount} removed, ${updatedCount} updated`)

  const digestPath = `${PATHS.digestDir}/${date}.md`
  await writeDigest(digestPath, events, date)

  await writeArtifacts(
    { commitMessage: `${PATHS.artifactDir}/commit-message.txt` },
    events,
    date,
  )

  console.log('[poller] done')
}

// Only auto-run when this file is the entry point (`tsx src/main.ts`), not when imported by tests.
const entryHref = process.argv[1] ? new URL(`file://${process.argv[1]}`).href : ''
if (import.meta.url === entryHref) {
  main().catch((err: unknown) => {
    console.error('[poller] fatal:', err)
    process.exit(1)
  })
}
