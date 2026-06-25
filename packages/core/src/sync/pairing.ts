import { randomBytes, randomInt } from 'node:crypto'

export interface PairingState {
  active: boolean
  code?: string
  expiresAt?: number
}

const DEFAULT_TTL_MS = 2 * 60 * 1000

/**
 * Drives the short-lived pairing window on the device that DISPLAYS the code.
 * The other device presents the code to `claim()`, which (once) hands back the
 * freshly generated per-pair secret. The code authenticates the claimer; the
 * secret is what both sides keep for ongoing HMAC auth.
 */
export class PairingManager {
  private pending: { code: string; secret: string; expiresAt: number } | null = null

  start(ttlMs: number = DEFAULT_TTL_MS): { code: string; expiresAt: number } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const secret = randomBytes(32).toString('hex')
    this.pending = { code, secret, expiresAt: Date.now() + ttlMs }
    return { code, expiresAt: this.pending.expiresAt }
  }

  cancel(): void {
    this.pending = null
  }

  status(): PairingState {
    if (!this.pending) return { active: false }
    if (Date.now() > this.pending.expiresAt) {
      this.pending = null
      return { active: false }
    }
    return { active: true, code: this.pending.code, expiresAt: this.pending.expiresAt }
  }

  /**
   * Consume a presented code. Returns the per-pair secret on success (one-time;
   * the window closes), or null if no window is open / expired / wrong code.
   */
  claim(code: string): string | null {
    if (!this.pending) return null
    if (Date.now() > this.pending.expiresAt) {
      this.pending = null
      return null
    }
    if (code !== this.pending.code) return null
    const secret = this.pending.secret
    this.pending = null
    return secret
  }
}
