import { compileMatchList } from './match-pattern'
import type { UserscriptRecord } from './repo'
import type { UserscriptRepo } from './repo'

/**
 * Wraps a userscript's source so it runs inside an IIFE alongside the GM_*
 * shim. The shim relies on `window.__coolGM`, which the preload exposes via
 * contextBridge on every page. All GM_* values are JSON-serialized strings
 * across the IPC boundary; the in-script shim re-parses them.
 *
 * NOTE: We run in main world (per plan), so `unsafeWindow === window`.
 */
export function wrapForExecution(record: UserscriptRecord): string {
  const meta = {
    id: record.id,
    name: record.name ?? '(unnamed)',
    namespace: record.namespace ?? '',
    version: record.version ?? '',
    description: record.description ?? '',
    runAt: record.runAt,
    matches: record.matches,
    grants: record.grants,
  }
  const metaLiteral = JSON.stringify(meta)
  const scriptId = JSON.stringify(record.id)
  return `;(function(){
  const __coolGM = window.__coolGM;
  const __id = ${scriptId};
  const GM_info = { script: ${metaLiteral}, version: 'cool/1.0' };
  const GM_log = (...a) => console.log('[us:' + ${JSON.stringify(record.name ?? record.id)} + ']', ...a);
  const GM_addStyle = (css) => {
    const s = document.createElement('style');
    s.textContent = String(css);
    (document.head || document.documentElement).appendChild(s);
    return s;
  };
  function GM_getValue(key, def) {
    if (!__coolGM) return def;
    const raw = __coolGM.getValueSync(__id, String(key));
    if (raw == null) return def;
    try { return JSON.parse(raw); } catch (_e) { return def; }
  }
  function GM_setValue(key, value) {
    if (!__coolGM) return;
    __coolGM.setValueSync(__id, String(key), JSON.stringify(value));
  }
  function GM_deleteValue(key) {
    if (!__coolGM) return;
    __coolGM.deleteValueSync(__id, String(key));
  }
  function GM_listValues() {
    if (!__coolGM) return [];
    return __coolGM.listValuesSync(__id);
  }
  // GM_xmlhttpRequest — bypasses page CORS by routing through main's
  // net.request. Returns an object with abort() (no-op for v1).
  function GM_xmlhttpRequest(details) {
    if (!__coolGM || !__coolGM.xhr) {
      if (details && details.onerror) details.onerror({ status: 0, statusText: 'no bridge' });
      return { abort: () => {} };
    }
    let headers = details.headers || {};
    let data = details.data;
    if (data == null && details.body != null) data = details.body;
    __coolGM.xhr(__id, {
      method: details.method || 'GET',
      url: details.url,
      headers: headers,
      data: data,
      timeout: details.timeout,
    }, (eventName, response) => {
      const handler = details['on' + eventName] || details.onreadystatechange;
      try {
        if (handler) handler(response);
      } catch (e) {
        console.error('[us:xhr] callback threw', e);
      }
    });
    return { abort: () => {} };
  }
  // Promise-style alias (Violentmonkey GM. namespace).
  const GM = {
    getValue: (k, d) => Promise.resolve(GM_getValue(k, d)),
    setValue: (k, v) => Promise.resolve(GM_setValue(k, v)),
    deleteValue: (k) => Promise.resolve(GM_deleteValue(k)),
    listValues: () => Promise.resolve(GM_listValues()),
    xmlHttpRequest: GM_xmlhttpRequest,
    openInTab: (u, o) => Promise.resolve(GM_openInTab(u, o)),
    setClipboard: (t) => Promise.resolve(GM_setClipboard(t)),
    notification: (o) => Promise.resolve(GM_notification(o)),
  };
  function GM_openInTab(url, optsOrLoadInBg) {
    if (!__coolGM || !__coolGM.openInTab) return;
    const opts = typeof optsOrLoadInBg === 'boolean'
      ? { loadInBackground: optsOrLoadInBg }
      : (optsOrLoadInBg || {});
    __coolGM.openInTab(String(url), opts);
  }
  function GM_setClipboard(text /*, info */) {
    if (!__coolGM || !__coolGM.setClipboard) return;
    __coolGM.setClipboard(String(text));
  }
  function GM_notification(detailsOrText, titleOrOnclick) {
    if (!__coolGM || !__coolGM.notify) return;
    const o = typeof detailsOrText === 'string'
      ? { text: detailsOrText, title: typeof titleOrOnclick === 'string' ? titleOrOnclick : undefined }
      : (detailsOrText || {});
    __coolGM.notify({ title: o.title, text: o.text || o.body, silent: o.silent });
  }
  const unsafeWindow = window;
  try {
    ${record.source}
  } catch (e) {
    console.error('[us:' + ${JSON.stringify(record.name ?? record.id)} + '] threw', e);
  }
})();`
}

/**
 * Filter the live script list down to those that should run on `url` at the
 * given `runAt` phase. Disabled scripts are pre-excluded by the caller.
 */
export function scriptsForUrl(
  scripts: UserscriptRecord[],
  url: string,
  runAt: 'document-start' | 'document-end' | 'document-idle',
): UserscriptRecord[] {
  const out: UserscriptRecord[] = []
  for (const s of scripts) {
    if (!s.enabled) continue
    if (s.runAt !== runAt) continue
    if (s.matches.length === 0) continue
    const matcher = compileMatchList(s.matches)
    if (!matcher(url)) continue
    // Excludes override matches.
    if (s.excludes.length > 0) {
      const excluder = compileMatchList(s.excludes)
      if (excluder(url)) continue
    }
    out.push(s)
  }
  return out
}

/**
 * Convenience that pulls the live list from the repo. Caching at this layer
 * is intentionally absent — the repo SQLite reads are sub-millisecond and
 * we want fresh state when the user toggles `enabled` mid-browse.
 */
export function buildRunListForUrl(
  repo: UserscriptRepo,
  url: string,
  runAt: 'document-start' | 'document-end' | 'document-idle',
): UserscriptRecord[] {
  return scriptsForUrl(repo.list(), url, runAt)
}
