// poller/test/sources/fetch-failures.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/sources/http.js', () => ({
  fetchHtml: vi.fn(),
}))

import { fetchHtml } from '../../src/sources/http.js'
import { CursorBuiltinCommandsSource } from '../../src/sources/cursor-builtin-commands.js'
import { CursorMarketplaceSource } from '../../src/sources/cursor-marketplace.js'

const mockedFetchHtml = vi.mocked(fetchHtml)

describe('source fetch failures propagate', () => {
  beforeEach(() => {
    mockedFetchHtml.mockReset()
  })

  it('CursorMarketplaceSource rejects header overflow instead of returning []', async () => {
    mockedFetchHtml.mockRejectedValue(
      Object.assign(new Error('Parse Error: Header overflow'), { code: 'HPE_HEADER_OVERFLOW' }),
    )
    await expect(new CursorMarketplaceSource().fetch()).rejects.toThrow(/Header overflow/)
  })

  it('CursorBuiltinCommandsSource rejects non-404 fetch errors', async () => {
    mockedFetchHtml.mockRejectedValue(new Error('Parse Error: Header overflow'))
    await expect(new CursorBuiltinCommandsSource().fetch()).rejects.toThrow(/Header overflow/)
  })

  it('CursorBuiltinCommandsSource still ends pagination on HTTP 404', async () => {
    mockedFetchHtml.mockRejectedValue(new Error('HTTP 404 for https://cursor.com/changelog'))
    const entries = await new CursorBuiltinCommandsSource().fetch()
    expect(entries).toEqual([])
  })
})
