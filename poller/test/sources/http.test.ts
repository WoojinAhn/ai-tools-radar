// poller/test/sources/http.test.ts
import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { MIN_HEADER_SIZE } from '../../src/sources/http.js'

/**
 * Header value large enough to overflow Node's 16 KiB default maxHeaderSize
 * and still fit under the 64 KiB poller limit.
 */
const OVERSIZED_HEADER = 'a'.repeat(20_000)
const BODY = 'ok'

function runFetch(
  url: string,
  withLimit: boolean,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const args = [
    ...(withLimit ? [`--max-http-header-size=${MIN_HEADER_SIZE}`] : []),
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    [
      `import { fetchHtml } from './src/sources/http.ts'`,
      `try {`,
      `  const body = await fetchHtml(process.env.FETCH_URL)`,
      `  process.stdout.write(body)`,
      `} catch (err) {`,
      `  process.stderr.write(err instanceof Error ? err.message : String(err))`,
      `  process.exit(1)`,
      `}`,
    ].join('\n'),
  ]
  const env: NodeJS.ProcessEnv = { ...process.env, FETCH_URL: url }
  // A parent started with NODE_OPTIONS must not leak the raised limit into the
  // child that asserts the default 16 KiB parser still cannot succeed.
  delete env.NODE_OPTIONS
  const cwd = fileURLToPath(new URL('../..', import.meta.url))

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`fetch child timed out\nstdout=${stdout}\nstderr=${stderr}`))
    }, 15_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

describe('fetchHtml header limit', () => {
  let server: Server
  let base: string

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/done' })
        res.end()
        return
      }
      if (req.url === '/gone') {
        res.writeHead(404)
        res.end('missing')
        return
      }
      res.setHeader('X-Big', OVERSIZED_HEADER)
      res.end(BODY)
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    if (addr === null || typeof addr === 'string') throw new Error('expected a TCP port')
    base = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  it('reads a body whose response headers exceed Node’s 16 KiB default', async () => {
    const result = await runFetch(`${base}/done`, true)
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(BODY)
  })

  it('follows a redirect onto a large-header response', async () => {
    const result = await runFetch(`${base}/start`, true)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(BODY)
  })

  it('rejects HTTP 404 with a message the changelog pager recognizes', async () => {
    const result = await runFetch(`${base}/gone`, true)
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/HTTP 404 for /)
  })

  it('does not succeed under Node’s default 16 KiB header limit', async () => {
    const result = await runFetch(`${base}/done`, false)
    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/header limit|Header overflow|max-http-header-size/i)
  })

  it('starts local polls and GitHub Actions with a 64 KiB header limit', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>
    }
    expect(pkg.scripts.poll).toContain(`--max-http-header-size=${MIN_HEADER_SIZE}`)
    expect(pkg.scripts.test).toContain(`--max-http-header-size=${MIN_HEADER_SIZE}`)
    const daily = readFileSync(new URL('../../../.github/workflows/daily-poll.yml', import.meta.url), 'utf8')
    const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    expect(daily).toContain(`--max-http-header-size=${MIN_HEADER_SIZE}`)
    expect(ci).toContain(`--max-http-header-size=${MIN_HEADER_SIZE}`)
  })
})
