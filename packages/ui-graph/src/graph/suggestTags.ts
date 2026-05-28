// Suggest tags from a page's scraped text. Frequency-based with stopword
// filtering. Cheap and entirely client-side — no embeddings, no NER.

const STOPWORDS = new Set<string>([
  // articles + determiners
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'such',
  'some',
  'any',
  'all',
  'each',
  'every',
  'no',
  'none',
  // pronouns
  'i',
  'me',
  'my',
  'mine',
  'we',
  'us',
  'our',
  'ours',
  'you',
  'your',
  'yours',
  'he',
  'him',
  'his',
  'she',
  'her',
  'hers',
  'it',
  'its',
  'they',
  'them',
  'their',
  'theirs',
  'who',
  'whom',
  'whose',
  'which',
  'what',
  // common verbs
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'having',
  'do',
  'does',
  'did',
  'doing',
  'done',
  'will',
  'would',
  'shall',
  'should',
  'may',
  'might',
  'must',
  'can',
  'could',
  'get',
  'got',
  'getting',
  'go',
  'goes',
  'went',
  'gone',
  'make',
  'made',
  'making',
  // prep / conj / common adverbs
  'and',
  'or',
  'but',
  'if',
  'then',
  'else',
  'so',
  'because',
  'as',
  'while',
  'when',
  'where',
  'how',
  'why',
  'than',
  'though',
  'although',
  'until',
  'after',
  'before',
  'during',
  'between',
  'against',
  'through',
  'into',
  'onto',
  'upon',
  'over',
  'under',
  'above',
  'below',
  'about',
  'around',
  'across',
  'along',
  'with',
  'without',
  'within',
  'from',
  'for',
  'of',
  'on',
  'in',
  'at',
  'to',
  'by',
  'up',
  'down',
  'out',
  'off',
  'now',
  'just',
  'only',
  'also',
  'too',
  'very',
  'much',
  'more',
  'most',
  'less',
  'least',
  'such',
  'same',
  'other',
  'another',
  'one',
  'two',
  'three',
  'first',
  'last',
  'next',
  // small filler / web text
  'not',
  'no',
  'yes',
  'ok',
  'okay',
  'like',
  'use',
  'used',
  'using',
  'see',
  'know',
  'think',
  'want',
  'need',
  'try',
  'way',
  'thing',
  'things',
  'people',
  'time',
  'year',
  'years',
  'day',
  'days',
  'today',
  'good',
  'new',
  'home',
  'page',
  'site',
  'click',
  'here',
  'there',
  'back',
  'menu',
  'login',
  'signup',
  'sign',
  'log',
  'cookie',
  'cookies',
  'privacy',
  'policy',
  'terms',
  'search',
  'help',
  'about',
  'contact',
  'rss',
  'rsa',
  // common site-chrome / button labels (user-curated)
  'commit',
  'feedback',
  'list',
  'publish',
  'refresh',
  'reload',
  // YouTube / video-site chrome — scraped_text pulls these from
  // sidebars, watch-history rails, and player UI. They drown out the
  // page's actual topical words.
  'video',
  'videos',
  'watch',
  'watching',
  'watched',
  'view',
  'views',
  'viewer',
  'viewers',
  'play',
  'plays',
  'played',
  'playing',
  'paused',
  'mute',
  'muted',
  'autoplay',
  'loop',
  'loaded',
  'channel',
  'channels',
  'subscribe',
  'subscribed',
  'subscriber',
  'subscribers',
  'mix',
  'playlist',
  'playlists',
  'shorts',
  'short',
  'live',
  'stream',
  'streaming',
  'ago',
  'agoliveplaylist',
  'month',
  'months',
  'week',
  'weeks',
  'hour',
  'hours',
  'minute',
  'minutes',
  'second',
  'seconds',
  'share',
  'shared',
  'save',
  'saved',
  'download',
  'upload',
  'uploaded',
  'recommended',
  'trending',
  'popular',
  'latest',
])

export interface Suggestion {
  word: string
  count: number
}

/**
 * Returns the top suggested tags from the given text. Words shorter than 3
 * chars, stopwords, and anything already in `existing` are excluded. Must
 * appear at least twice. Numeric-only and URL-shaped tokens are dropped.
 */
export function suggestTags(
  text: string | null | undefined,
  existing: ReadonlySet<string>,
  options: {
    limit?: number
    minCount?: number
    /** Page title — words here are weighted heavier than scraped body
     * text. Crucial for sites whose body is dominated by chrome UI
     * (YouTube sidebars, news rails) and whose title carries the
     * page's actual topic. */
    title?: string | null
    /** Multiplier applied to title tokens (default 5×). */
    titleWeight?: number
  } = {},
): Suggestion[] {
  if (!text && !options.title) return []
  const limit = options.limit ?? 10
  const minCount = options.minCount ?? 2
  const titleWeight = options.titleWeight ?? 5

  const counts = new Map<string, number>()
  const accept = (w: string): boolean => {
    if (w.length < 3) return false
    if (STOPWORDS.has(w)) return false
    if (existing.has(w)) return false
    if (/^\d+$/.test(w)) return false
    return true
  }
  const titleTokens = options.title
    ? (options.title.toLowerCase().match(/[a-z][a-z0-9'-]{2,}/g) ?? [])
    : []
  for (const t of titleTokens) {
    const w = t.replace(/^[-']+|[-']+$/g, '')
    if (!accept(w)) continue
    counts.set(w, (counts.get(w) ?? 0) + titleWeight)
  }
  // Match word-ish tokens; permissive enough to catch hyphenated names.
  const tokens = text ? (text.toLowerCase().match(/[a-z][a-z0-9'-]{2,}/g) ?? []) : []
  for (const t of tokens) {
    const w = t.replace(/^[-']+|[-']+$/g, '')
    if (!accept(w)) continue
    counts.set(w, (counts.get(w) ?? 0) + 1)
  }

  return Array.from(counts.entries())
    .filter(([, n]) => n >= minCount)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => ({ word, count }))
}
