// poller/test/sources/fetch-failures.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/sources/http.js', () => ({
  fetchHtml: vi.fn(),
}))

import { fetchHtml } from '../../src/sources/http.js'
import { GrokBuildBuiltinCommandsSource } from '../../src/sources/grokbuild-builtin-commands.js'
import { GrokBuildMarketplaceSource } from '../../src/sources/grokbuild-marketplace.js'

const mockedFetchHtml = vi.mocked(fetchHtml)

describe('source fetch failures propagate', () => {
  beforeEach(() => {
    mockedFetchHtml.mockReset()
  })

  it('GrokBuildMarketplaceSource rejects header overflow instead of returning []', async () => {
    mockedFetchHtml.mockRejectedValue(
      Object.assign(new Error('Parse Error: Header overflow'), { code: 'HPE_HEADER_OVERFLOW' }),
    )
    await expect(new GrokBuildMarketplaceSource().fetch()).rejects.toThrow(/Header overflow/)
  })

  it('GrokBuildBuiltinCommandsSource rejects non-404 fetch errors', async () => {
    mockedFetchHtml.mockRejectedValue(new Error('Parse Error: Header overflow'))
    await expect(new GrokBuildBuiltinCommandsSource().fetch()).rejects.toThrow(/Header overflow/)
  })

  it('GrokBuildBuiltinCommandsSource still ends pagination on HTTP 404', async () => {
    mockedFetchHtml.mockRejectedValue(new Error('HTTP 404 for https://cursor.com/changelog'))
    const entries = await new GrokBuildBuiltinCommandsSource().fetch()
    expect(entries).toEqual([])
  })
})
