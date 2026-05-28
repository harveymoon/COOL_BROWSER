import type { Database } from 'better-sqlite3'

interface Row {
  pattern: string
  kind: 'domain' | 'regex'
}

/**
 * Loads exclusion rules into memory for fast write-time checks.
 * Reload after any mutation via reload().
 */
export class ExclusionSet {
  private domains = new Set<string>()
  private regexes: RegExp[] = []

  constructor(private db: Database) {
    this.reload()
  }

  reload(): void {
    const rows = this.db
      .prepare('SELECT pattern, kind FROM exclusions WHERE deleted_at IS NULL')
      .all() as Row[]
    this.domains = new Set()
    this.regexes = []
    for (const r of rows) {
      if (r.kind === 'domain') this.domains.add(r.pattern.toLowerCase())
      else this.regexes.push(new RegExp(r.pattern))
    }
  }

  isExcluded(canonicalUrl: string, domain: string): boolean {
    const d = domain.toLowerCase()
    if (this.domains.has(d)) return true
    // suffix match: bank.com excludes www.bank.com
    for (const excluded of this.domains) {
      if (d.endsWith('.' + excluded)) return true
    }
    for (const re of this.regexes) {
      if (re.test(canonicalUrl)) return true
    }
    return false
  }
}

export const DEFAULT_EXCLUSION_SEEDS: ReadonlyArray<{
  pattern: string
  kind: 'domain' | 'regex'
  reason: string
}> = [
  // cool's own infra — graph view, settings page, API itself. Scoped
  // to port 17745 only so local dev work (Vite/Next/Django on 5173,
  // 8080, 8765, etc.) is still tracked. Earlier we matched any port;
  // that silently blocked all localhost development work from showing
  // up in visits / graph / star.
  { pattern: '^https?://127\\.0\\.0\\.1:17745/', kind: 'regex', reason: 'cool internal' },
  { pattern: '^https?://localhost:17745/', kind: 'regex', reason: 'cool internal' },
  // common password managers
  { pattern: '1password.com', kind: 'domain', reason: 'password manager' },
  { pattern: 'bitwarden.com', kind: 'domain', reason: 'password manager' },
  { pattern: 'lastpass.com', kind: 'domain', reason: 'password manager' },
  // common banking; user is expected to add their own
  { pattern: 'chase.com', kind: 'domain', reason: 'banking' },
  { pattern: 'bankofamerica.com', kind: 'domain', reason: 'banking' },
  { pattern: 'wellsfargo.com', kind: 'domain', reason: 'banking' },
  // private medical
  { pattern: 'mychart.com', kind: 'domain', reason: 'medical' },
]
