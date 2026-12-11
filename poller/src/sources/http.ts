// poller/src/sources/http.ts
import http, { get as httpGet, type IncomingMessage, type RequestOptions } from 'node:http'
import { get as httpsGet } from 'node:https'

const USER_AGENT = 'ai-tools-radar/1.0'
const MAX_REDIRECTS = 5

/**
 * Minimum `http.maxHeaderSize` required to fetch cursor.com.
 *
 * The marketplace response headers are ~16.4 KB (the CSP header alone is ~14 KB),
 * which overflows Node's 16 KiB default with `Parse Error: Header overflow`.
 * Poller scripts and GitHub Actions start Node with `--max-http-header-size=65536`.
 */
export const MIN_HEADER_SIZE = 65_536

export function assertHeaderLimit(): void {
  if (http.maxHeaderSize < MIN_HEADER_SIZE) {
    throw new Error(
      `Node HTTP header limit is ${http.maxHeaderSize} bytes; need at least ${MIN_HEADER_SIZE}. ` +
        `Restart with --max-http-header-size=${MIN_HEADER_SIZE}.`,
    )
  }
}

/**
 * Fetch a URL over HTTP(S) and return the response body as a UTF-8 string.
 * Follows 3xx redirects (up to MAX_REDIRECTS). Rejects on 4xx+ status.
 */
export function fetchHtml(url: string, redirectCount = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      assertHeaderLimit()
      if (redirectCount > MAX_REDIRECTS) {
        throw new Error(`Too many redirects (>${MAX_REDIRECTS}) for ${url}`)
      }
    } catch (err) {
      reject(err)
      return
    }

    const protocol = new URL(url).protocol
    const getter = protocol === 'http:' ? httpGet : protocol === 'https:' ? httpsGet : null
    if (!getter) {
      reject(new Error(`Unsupported URL protocol ${protocol} for ${url}`))
      return
    }

    let settled = false
    const fail = (err: unknown): void => {
      if (settled) return
      settled = true
      reject(err instanceof Error ? err : new Error(String(err)))
    }

    const options: RequestOptions = { headers: { 'User-Agent': USER_AGENT } }
    getter(url, options, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0

      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume()
        const location = Array.isArray(res.headers.location)
          ? res.headers.location[0]
          : res.headers.location
        if (!location) {
          fail(new Error(`HTTP ${status} for ${url} with no Location`))
          return
        }
        let next: string
        try {
          next = new URL(location, url).href
        } catch (err) {
          fail(err)
          return
        }
        fetchHtml(next, redirectCount + 1).then((body) => {
          if (settled) return
          settled = true
          resolve(body)
        }, fail)
        return
      }

      if (status >= 400) {
        res.resume()
        fail(new Error(`HTTP ${status} for ${url}`))
        return
      }

      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        if (settled) return
        settled = true
        resolve(Buffer.concat(chunks).toString('utf8'))
      })
      res.on('error', fail)
    }).on('error', fail)
  })
}
