import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export interface TokenInfo {
  token: string
  path: string
  created: boolean
}

/** Reads the api token from disk or creates one. Token has no other state. */
export function ensureToken(tokenPath: string): TokenInfo {
  if (existsSync(tokenPath)) {
    const token = readFileSync(tokenPath, 'utf8').trim()
    if (token.length >= 16) return { token, path: tokenPath, created: false }
  }
  const token = randomUUID() + '-' + randomUUID()
  writeFileSync(tokenPath, token, { encoding: 'utf8', mode: 0o600 })
  return { token, path: tokenPath, created: true }
}

/** Constant-time string compare to avoid timing oracles. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
