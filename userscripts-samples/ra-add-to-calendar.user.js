// ==UserScript==
// @name        RA: Add to calendar
// @namespace   cool
// @match       https://ra.co/events/*
// @version     1.0
// @description Adds a fixed "Add to calendar" button on RA event pages that opens Google Calendar pre-filled with the event details
// @run-at      document-idle
// @grant       none
// ==/UserScript==

;(function () {
  'use strict'

  // Idempotency: re-injection (SPA route change, hot reload) shouldn't pile
  // multiple buttons onto the page.
  const BTN_ID = 'cool-ra-add-to-cal'
  if (document.getElementById(BTN_ID)) return

  // ---- Read the event from JSON-LD ----
  // RA's Next.js pages embed a <script type="application/ld+json"> with the
  // canonical Event schema. Much more reliable than DOM-scraping because the
  // selectors change with every redesign.
  function readJsonLd() {
    const tags = document.querySelectorAll('script[type="application/ld+json"]')
    for (const t of tags) {
      try {
        const data = JSON.parse(t.textContent || '')
        const items = Array.isArray(data) ? data : [data]
        for (const item of items) {
          if (item && (item['@type'] === 'Event' || item['@type'] === 'MusicEvent')) {
            return item
          }
        }
      } catch {
        /* malformed */
      }
    }
    return null
  }

  // ---- Fallback DOM scrape ----
  // Used only when JSON-LD is missing or incomplete. Pulls the obvious h1 +
  // og:title; date/venue may be partial but the script still produces a
  // usable .ics rather than nothing.
  function readDom() {
    const title =
      document.querySelector('h1')?.textContent?.trim() ||
      document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
      document.title
    const description =
      document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
      document.querySelector('meta[name="description"]')?.getAttribute('content') ||
      ''
    return { name: title, description }
  }

  function fmtIcsDate(input) {
    if (!input) return null
    const d = new Date(input)
    if (isNaN(d.getTime())) return null
    // YYYYMMDDTHHMMSSZ — UTC, no separators
    return (
      d.getUTCFullYear().toString().padStart(4, '0') +
      (d.getUTCMonth() + 1).toString().padStart(2, '0') +
      d.getUTCDate().toString().padStart(2, '0') +
      'T' +
      d.getUTCHours().toString().padStart(2, '0') +
      d.getUTCMinutes().toString().padStart(2, '0') +
      d.getUTCSeconds().toString().padStart(2, '0') +
      'Z'
    )
  }

  function pickLocation(item) {
    const loc = item?.location
    if (!loc) return ''
    if (typeof loc === 'string') return loc
    const name = loc.name || ''
    const addr = loc.address
    let addressStr = ''
    if (typeof addr === 'string') addressStr = addr
    else if (addr && typeof addr === 'object') {
      addressStr = [addr.streetAddress, addr.addressLocality, addr.addressCountry]
        .filter(Boolean)
        .join(', ')
    }
    return [name, addressStr].filter(Boolean).join(' — ')
  }

  function addToCalendar() {
    const ld = readJsonLd()
    const dom = readDom()

    // Compose canonical event fields, preferring JSON-LD where present.
    const name = ld?.name || dom.name || 'Resident Advisor event'
    const startRaw = ld?.startDate
    let endRaw = ld?.endDate
    if (!startRaw) {
      alert(
        "Couldn't find a start time for this event — RA didn't expose it in the page metadata. Try reloading the page first.",
      )
      return
    }
    // RA club events often omit end time. Default to start + 4h so the
    // calendar entry isn't a midnight singleton.
    const startUtc = fmtIcsDate(startRaw)
    if (!endRaw) {
      const startMs = new Date(startRaw).getTime()
      endRaw = new Date(startMs + 4 * 60 * 60 * 1000).toISOString()
    }
    const endUtc = fmtIcsDate(endRaw)

    const venue = pickLocation(ld)
    const description = ld?.description || dom.description || ''
    // Strip RA's referral query params; keep just the event canonical URL.
    const eventUrl = window.location.origin + window.location.pathname

    // Google Calendar event-create URL. Format docs:
    //   https://calendar.google.com/calendar/render?action=TEMPLATE
    //     &text=<title>
    //     &dates=<startUtc>/<endUtc>     ← YYYYMMDDTHHMMSSZ
    //     &details=<description>          ← supports plain text or HTML
    //     &location=<venue>
    //     &sf=true&output=xml
    // Append the RA URL into details so the user can hop back if they
    // need the lineup / discussion later.
    const detailsText = [description, '', `Source: ${eventUrl}`].filter(Boolean).join('\n')
    const params = new URLSearchParams({
      action: 'TEMPLATE',
      text: name,
      dates: `${startUtc}/${endUtc}`,
      details: detailsText,
      location: venue,
      sf: 'true',
      output: 'xml',
    })
    const gcalUrl = 'https://calendar.google.com/calendar/render?' + params.toString()
    // New tab so the user can come back to RA without a back-button dance.
    window.open(gcalUrl, '_blank', 'noopener')
  }

  // ---- Button injection ----
  function injectButton() {
    if (document.getElementById(BTN_ID)) return
    const btn = document.createElement('button')
    btn.id = BTN_ID
    btn.type = 'button'
    btn.title = 'Open Google Calendar to add this event'
    btn.innerHTML = '<span style="font-size:14px">📅</span><span>Add to calendar</span>'
    Object.assign(btn.style, {
      position: 'fixed',
      top: '12px',
      right: '12px',
      zIndex: '2147483647',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      padding: '8px 12px',
      background: 'rgba(20, 20, 24, 0.92)',
      color: '#ffffff',
      border: '1px solid rgba(255, 255, 255, 0.18)',
      borderRadius: '999px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      fontSize: '12px',
      fontWeight: '600',
      letterSpacing: '0.02em',
      cursor: 'pointer',
      boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)',
      backdropFilter: 'blur(6px)',
      transition: 'transform 120ms ease, background 120ms ease',
    })
    btn.addEventListener('mouseenter', () => {
      btn.style.background = 'rgba(40, 40, 48, 0.95)'
      btn.style.transform = 'translateY(-1px)'
    })
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'rgba(20, 20, 24, 0.92)'
      btn.style.transform = 'translateY(0)'
    })
    btn.addEventListener('click', addToCalendar)
    document.body.appendChild(btn)
  }

  // RA is a SPA — the URL can change without a full page load. Re-check on
  // every history navigation in case the user clicks from /events/x to
  // /events/y, where the new page also matches /events/<id>.
  function maybeInject() {
    if (!/^\/events\/\d+/.test(location.pathname)) {
      const existing = document.getElementById(BTN_ID)
      if (existing) existing.remove()
      return
    }
    injectButton()
  }

  maybeInject()

  // Watch for SPA route changes. RA uses Next.js router which fires
  // popstate + a `routeChangeComplete` event we can't easily hook; polling
  // pathname every 800ms is cheap and avoids deep framework coupling.
  let lastPath = location.pathname
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname
      // Wait a beat for the new page's DOM + JSON-LD to mount.
      setTimeout(maybeInject, 400)
    }
  }, 800)
})()
