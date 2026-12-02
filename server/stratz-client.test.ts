import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Each test starts with an empty upstream cache.
let query: typeof import('./stratz-client.js').query
const response = () => new Response(JSON.stringify({ data: { constants: { items: [] } } }))

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('STRATZ_TOKEN', 'test')
  ;({ query } = await import('./stratz-client.js'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('upstream cache', () => {
  it('shares an unfinished request across callers and reuses its result', async () => {
    let finish!: (response: Response) => void
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const first = query('items', { heroId: 1, position: 'POSITION_1' })
    const second = query('items', { position: 'POSITION_1', heroId: 1 })
    expect(fetch).toHaveBeenCalledTimes(1)
    finish(response())
    expect(await first).toEqual(await second)
    await query('items', { heroId: 1, position: 'POSITION_1' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not cache failures or leave rejected requests pending', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockImplementation(async () => response())
    const failed = await Promise.allSettled([query('items'), query('items')])
    expect(failed.map(result => result.status)).toEqual(['rejected', 'rejected'])
    await query('items')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not cache GraphQL errors', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ errors: [{ message: 'unavailable' }] })))
      .mockImplementation(async () => response())
    await expect(query('items')).rejects.toMatchObject({ code: 'stratz' })
    await query('items')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refreshes successful responses after 15 minutes', async () => {
    vi.useFakeTimers()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())
    await query('items')
    vi.advanceTimersByTime(15 * 60 * 1000 - 1)
    await query('items')
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await query('items')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps different parameters and credentials separate', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())
    await query('items', { heroId: 1 })
    await query('items', { heroId: 2 })
    vi.stubEnv('STRATZ_TOKEN', 'another-token')
    await query('items', { heroId: 1 })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('bounds the response cache', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())
    for (let id = 0; id <= 512; id++) await query('match', { id })
    await query('match', { id: 512 })
    expect(fetch).toHaveBeenCalledTimes(513)
    await query('match', { id: 0 })
    expect(fetch).toHaveBeenCalledTimes(514)
  })
})
