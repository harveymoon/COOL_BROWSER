/**
 * Userscript metadata block parser.
 *
 * Implements the subset of the Violentmonkey / Tampermonkey metadata block
 * needed for cool_browser's v1 runtime. The block is delimited by
 *   // ==UserScript==
 *   // @key value
 *   ...
 *   // ==/UserScript==
 * Each directive line is `// @<key> <value>` with possibly repeated `@match`,
 * `@exclude`, `@grant`, `@require`. Lines outside the block are ignored.
 */

export type RunAt = 'document-start' | 'document-end' | 'document-idle'

export interface UserscriptMetadata {
  name: string | null
  namespace: string | null
  version: string | null
  description: string | null
  matches: string[]
  excludes: string[]
  runAt: RunAt
  grants: string[]
  requires: string[]
  icon: string | null
  noframes: boolean
}

const EMPTY: UserscriptMetadata = {
  name: null,
  namespace: null,
  version: null,
  description: null,
  matches: [],
  excludes: [],
  runAt: 'document-end',
  grants: [],
  requires: [],
  icon: null,
  noframes: false,
}

const HEADER = /\/\/\s*==UserScript==/i
const FOOTER = /\/\/\s*==\/UserScript==/i
const DIRECTIVE = /^\s*\/\/\s*@(\S+)\s*(.*)$/

const VALID_RUN_AT = new Set<RunAt>(['document-start', 'document-end', 'document-idle'])

/**
 * Parses the source for its `==UserScript==` block. If no block is present
 * or the header is malformed, returns null. Caller may still persist the
 * script but should warn the user that it won't match anything.
 */
export function parseMetadata(source: string): UserscriptMetadata | null {
  const lines = source.split(/\r?\n/)
  let inBlock = false
  let sawHeader = false
  const out: UserscriptMetadata = {
    ...EMPTY,
    matches: [],
    excludes: [],
    grants: [],
    requires: [],
  }
  for (const line of lines) {
    if (!inBlock) {
      if (HEADER.test(line)) {
        inBlock = true
        sawHeader = true
      }
      continue
    }
    if (FOOTER.test(line)) {
      inBlock = false
      break
    }
    const m = DIRECTIVE.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim()
    switch (key) {
      case 'name':
        out.name = value || null
        break
      case 'namespace':
        out.namespace = value || null
        break
      case 'version':
        out.version = value || null
        break
      case 'description':
        out.description = value || null
        break
      case 'match':
        if (value) out.matches.push(value)
        break
      case 'include':
        // Treat `@include` the same as `@match` for v1. Less strict but the
        // common scripts use one or the other interchangeably.
        if (value) out.matches.push(value)
        break
      case 'exclude':
      case 'exclude-match':
        if (value) out.excludes.push(value)
        break
      case 'run-at':
        if (VALID_RUN_AT.has(value as RunAt)) out.runAt = value as RunAt
        // Tampermonkey extension: 'document-body' → run as document-end.
        else if (value === 'document-body') out.runAt = 'document-end'
        break
      case 'grant':
        if (value) out.grants.push(value)
        break
      case 'require':
        if (value) out.requires.push(value)
        break
      case 'icon':
      case 'iconurl':
        out.icon = value || null
        break
      case 'noframes':
        out.noframes = true
        break
    }
  }
  if (!sawHeader) return null
  return out
}
