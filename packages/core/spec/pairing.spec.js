const assert = require('assert')
const os = require('os')
const path = require('path')
const fs = require('fs')
const { PairingManager } = require('../dist/sync/pairing')
const { PeerStore } = require('../dist/sync/peers')
const {
  signedHeaders,
  verifySigned,
  SIG_HEADER,
  SITE_HEADER,
  TS_HEADER,
} = require('../dist/sync/hmac')

describe('HMAC request auth', () => {
  it('round-trips a signed request', () => {
    const secret = 'deadbeef'.repeat(8)
    const h = signedHeaders(secret, 'POST', '/sync/changes', 'siteA')
    assert.ok(
      verifySigned(secret, 'POST', '/sync/changes', h[TS_HEADER], h[SITE_HEADER], h[SIG_HEADER]),
    )
  })

  it('rejects a wrong secret, tampered path, and stale timestamp', () => {
    const secret = 'a'.repeat(64)
    const h = signedHeaders(secret, 'POST', '/sync/changes', 'siteA')
    assert.strictEqual(
      verifySigned(
        'b'.repeat(64),
        'POST',
        '/sync/changes',
        h[TS_HEADER],
        h[SITE_HEADER],
        h[SIG_HEADER],
      ),
      false,
      'wrong secret rejected',
    )
    assert.strictEqual(
      verifySigned(secret, 'POST', '/sync/apply', h[TS_HEADER], h[SITE_HEADER], h[SIG_HEADER]),
      false,
      'tampered path rejected',
    )
    const stale = signedHeaders(secret, 'POST', '/sync/changes', 'siteA')
    const oldTs = String(Date.now() - 10 * 60 * 1000)
    const sigOld = require('../dist/sync/hmac').sign(
      secret,
      'POST',
      '/sync/changes',
      oldTs,
      'siteA',
    )
    assert.strictEqual(
      verifySigned(secret, 'POST', '/sync/changes', oldTs, 'siteA', sigOld),
      false,
      'stale timestamp rejected',
    )
    void stale
  })
})

describe('PeerStore', () => {
  it('persists peers, hides the secret in the public view, removes', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cool-peers-')), 'peers.json')
    const store = new PeerStore(file)
    store.upsert({ deviceId: 'd1', siteId: 's1', name: 'Laptop', secret: 'sek', addedAt: 1 })
    store.upsert({
      deviceId: 'd1',
      siteId: 's1',
      name: 'Laptop Renamed',
      secret: 'sek',
      addedAt: 1,
    })

    const reopened = new PeerStore(file)
    assert.strictEqual(reopened.list().length, 1, 'upsert dedupes by siteId + persists')
    assert.strictEqual(reopened.get('s1').name, 'Laptop Renamed')

    const pub = reopened.listPublic()
    assert.ok(!('secret' in pub[0]), 'public view omits secret')
    assert.strictEqual(pub[0].siteId, 's1')

    assert.strictEqual(reopened.remove('s1'), true)
    assert.strictEqual(reopened.remove('s1'), false)
    assert.strictEqual(new PeerStore(file).list().length, 0)
  })
})

describe('PairingManager', () => {
  it('claims with the right code exactly once', () => {
    const pm = new PairingManager()
    const { code } = pm.start()
    assert.match(code, /^\d{6}$/)
    assert.strictEqual(pm.status().active, true)

    assert.strictEqual(
      pm.claim('000000' === code ? '111111' : '000000'),
      null,
      'wrong code rejected',
    )
    const secret = pm.claim(code)
    assert.ok(secret && secret.length >= 32, 'correct code yields a secret')
    assert.strictEqual(pm.claim(code), null, 'code is one-time')
    assert.strictEqual(pm.status().active, false)
  })

  it('expires the window', () => {
    const pm = new PairingManager()
    const { code } = pm.start(-1) // already expired
    assert.strictEqual(pm.claim(code), null)
    assert.strictEqual(pm.status().active, false)
  })
})
