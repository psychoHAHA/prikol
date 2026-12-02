import { AppError } from "./errors.js"
import { ttl } from "./cache.js"

// Share upstream work across routes, including matches reused by different guides.
const responses = new Map<string, { data: StratzData; expiresAt: number }>()
const pending = new Map<string, Promise<StratzData>>()
const maxResponses = 512
interface StratzData {
  constants?: {
    heroes?: { id: number; displayName: string }[]
    items?: { id: number; displayName: string }[]
    gameVersions?: { id: number; name: string; asOfDateTime: number }[]
  }
  heroStats?: {
    stats?: {
      heroId: number
      position: string
      week: number
      matchCount: number
    }[]
    itemFullPurchase?: {
      itemId: number
      instance: number
      matchCount: number
      winCount: number
    }[]
    matchUp?: {
      heroId: number
      vs: {
        heroId1: number
        heroId2: number
        week: number
        matchCount: number
        winCount: number
        winRateHeroId1: number
        winRateHeroId2: number
        synergy: number
      }[]
    }[]
    guide?: { matchCount: number; guides: { matchId: number }[] }[]
  }
  match?: {
    players?: {
      heroId: number
      isRadiant: boolean
      stats?: { itemPurchases?: { time: number; itemId: number }[] }
    }[]
  }
}
export async function query(
  query: string,
  variables: Record<string, unknown> = {},
): Promise<StratzData> {
  const token = process.env.STRATZ_TOKEN
  if (!token) throw new AppError(500, "STRATZ_TOKEN не настроен", "internal")
  const key = JSON.stringify([token, query, Object.entries(variables).sort(([a], [b]) => a.localeCompare(b))])
  const cached = responses.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.data
  responses.delete(key)
  const existing = pending.get(key)
  if (existing) return existing

  const request = requestData(query, variables, token).then((data) => {
    for (const [entryKey, entry] of responses) {
      if (entry.expiresAt <= Date.now()) responses.delete(entryKey)
    }
    if (responses.size >= maxResponses) responses.delete(responses.keys().next().value!)
    responses.set(key, { data, expiresAt: Date.now() + ttl })
    return data
  })
  pending.set(key, request)
  try {
    return await request
  } finally {
    // Failed requests must be retryable immediately.
    pending.delete(key)
  }
}

async function requestData(
  query: string,
  variables: Record<string, unknown>,
  token: string,
): Promise<StratzData> {
  let response
  try {
    response = await fetch("https://api.stratz.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "STRATZ_API",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20000),
    })
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    )
      throw new AppError(504, "Превышено время ожидания STRATZ", "timeout")
    throw new AppError(502, "Не удалось связаться с STRATZ", "stratz")
  }
  if (!response.ok)
    throw new AppError(502, `STRATZ ответил HTTP ${response.status}`, "stratz")
  let body
  try {
    body = await response.json()
  } catch {
    throw new AppError(502, "STRATZ вернул некорректный JSON", "stratz")
  }
  if (body.errors?.length)
    throw new AppError(502, "STRATZ вернул ошибку", "stratz")
  if (!body.data || typeof body.data !== "object")
    throw new AppError(502, "STRATZ не вернул данные", "stratz")
  return body.data
}
