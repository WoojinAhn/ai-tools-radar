# ai-tools-radar

Tracks additions and metadata changes in AI coding tool ecosystems and surfaces them through a [static catalog](https://woojinahn.github.io/ai-tools-radar/) and per-change digests.

Currently tracking two tools:

| Tool | Marketplace | Built-in | Source |
|---|---|---|---|
| **Claude Code** | Plugins | Skills | GitHub API (`marketplace.json`) + npm bundle |
| **Grok Build** | Plugins | Commands | `cursor.com` RSC payload + changelog |

## How it works

```
cron 09:00 KST (daily)
  │
  ├─ Claude Code: fetch marketplace.json via GitHub API
  ├─ Claude Code: fetch built-in skills via npm registry (parse native binary)
  ├─ Grok Build: fetch marketplace via cursor.com/marketplace (RSC payload parse)
  ├─ Grok Build: fetch built-in commands via cursor.com/changelog
  ├─ Diff against state/snapshot.json
  │
  ├─ No changes → exit silently
  │
  └─ Changes detected:
       ├─ Update snapshot + catalog + events log
       ├─ Generate digests/YYYY-MM-DD.md
       └─ Commit & push → dispatch Deploy Pages workflow
```

On days when nothing changes, nothing happens — no commit, no noise.

## Live site

**https://woojinahn.github.io/ai-tools-radar/**

- Tool tabs: Claude Code / Grok Build (separate pages)
- Marketplace Plugins catalog with search and filter (first-party / third-party)
- Built-in Skills / Commands section per tool
- Per-entry detail pages
- Digest archive (one entry per change day)

## Repository structure

```
poller/          TypeScript — fetches, diffs, writes state
  src/sources/     4 source adapters:
                     ClaudePluginsSource (GitHub API)
                     ClaudeBuiltinSkillsSource (npm registry)
                     GrokBuildMarketplaceSource (cursor.com HTML)
                     GrokBuildBuiltinCommandsSource (cursor.com HTML)
  src/writers/     Snapshot, events, catalog, digest, artifacts
  src/differ.ts    Pure diff engine (field-level changes)
  src/main.ts      Orchestrator with bootstrap mode
  test/            Vitest

site/            Astro 5 + Tailwind 4 — static catalog site
  src/pages/       / (Claude Code), /grokbuild/ (/cursor/ redirects), digests, entries, about
  src/components/  ToolTabs, EntryCard, Stats, NewBadge, SearchBox, FilterBar

state/           Poller-written (committed to git)
  snapshot.json    Current mirror (all tools)
  events.jsonl     Append-only change log (SSOT)

catalog/
  data.json        Derived view for the site (rebuildable)

digests/
  YYYY-MM-DD.md    One file per change day (frontmatter + markdown)

.github/workflows/
  daily-poll.yml   Cron + poller + conditional commit + deploy dispatch
  deploy-pages.yml Build Astro and deploy to Pages (push to main or dispatch from daily-poll)
  ci.yml           PR + push gate: poller typecheck/tests + site build
```

## Tech stack

- **Runtime:** Node 20, TypeScript strict
- **Poller:** Octokit, npm registry API, cursor.com HTML parsing, Vitest
- **Site:** Astro 5 (static), Tailwind 4, React (two client islands only)
- **CI/CD:** GitHub Actions, GitHub Pages
- **Database:** None — git is the database

## Running locally

```bash
# Poller
cd poller
npm ci
npm test
GITHUB_TOKEN=$(gh auth token) npm run poll        # fetches real data

# Site
cd site
npm ci
npm run dev                                       # http://localhost:4321
npm run build                                     # produces site/dist/
```

## Adding a new source

1. Create `poller/src/sources/<tool>-*.ts` implementing the `Source` interface
2. Add one line to `poller/src/sources/index.ts` → `registerSources()`
3. Add a tool page at `site/src/pages/<tool>/index.astro`
4. Add a tab entry in `site/src/components/ToolTabs.astro`

The `CatalogEntry` interface is the universal contract. Everything downstream (differ, writers, catalog) works with any `Source` that returns `CatalogEntry[]`.

## Design docs

- **Original spec:** [`docs/superpowers/specs/2026-04-09-ai-tools-radar-design.md`](docs/superpowers/specs/2026-04-09-ai-tools-radar-design.md)
- **Grok Build support spec:** [`docs/superpowers/specs/2026-04-11-cursor-support-design.md`](docs/superpowers/specs/2026-04-11-cursor-support-design.md) (originally written as Cursor support; upstream pages are still on `cursor.com`)
- **Grok Build support plan:** [`docs/superpowers/plans/2026-04-11-cursor-support.md`](docs/superpowers/plans/2026-04-11-cursor-support.md)
