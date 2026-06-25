const assert = require('assert')
const os = require('os')
const path = require('path')
const fs = require('fs')
const { Db } = require('../dist/db')
const { VisitRepo } = require('../dist/visits/repo')
const { UserscriptRepo } = require('../dist/userscripts/repo')
const { SyncEngine } = require('../dist/sync/engine')
const { getDeviceId } = require('../dist/sync/device')
const { materializeUserscripts, materializedName } = require('../dist/userscripts/materialize')

function tmpDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cool-mat-')), 'cool.db')
  return new Db({ file })
}
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cool-us-'))
}
function peerFor(db) {
  const engine = new SyncEngine(db.handle)
  const deviceId = getDeviceId(db.handle)
  return {
    label: 'peer',
    hello: async () => engine.hello(deviceId),
    changes: async (since, ex) => engine.serveChanges(since, ex),
  }
}

const SRC =
  '// ==UserScript==\n// @name Test\n// @match *://*/*\n// ==/UserScript==\nconsole.log(1)'

describe('userscript materialization', () => {
  it('writes enabled scripts to disk, idempotent by content, prunes removed', async () => {
    const a = tmpDb()
    const dir = tmpDir()
    try {
      const repo = new UserscriptRepo(a.handle)
      const us = repo.create({ source: SRC, filePath: null })

      let n = await materializeUserscripts(dir, repo)
      assert.strictEqual(n, 1, 'one file written')
      const file = path.join(dir, materializedName(us.id))
      assert.strictEqual(fs.readFileSync(file, 'utf8'), SRC)

      n = await materializeUserscripts(dir, repo)
      assert.strictEqual(n, 0, 'no rewrite when content matches')

      repo.remove(us.id)
      await materializeUserscripts(dir, repo)
      assert.strictEqual(fs.existsSync(file), false, 'materialized file pruned after delete')
    } finally {
      a.close()
    }
  })

  it('a synced userscript materializes on the receiving device', async () => {
    const a = tmpDb()
    const b = tmpDb()
    const dirB = tmpDir()
    try {
      const repoA = new UserscriptRepo(a.handle)
      const us = repoA.create({ source: SRC, filePath: '/Users/origin/scripts/x.user.js' })

      // B pulls A -> the userscript row arrives via the CRR.
      const eb = new SyncEngine(b.handle)
      await eb.pull(peerFor(a))

      const repoB = new UserscriptRepo(b.handle)
      assert.ok(repoB.get(us.id), 'userscript row synced to B')

      const n = await materializeUserscripts(dirB, repoB)
      assert.strictEqual(n, 1, 'synced script written to B’s folder')
      assert.strictEqual(fs.readFileSync(path.join(dirB, materializedName(us.id)), 'utf8'), SRC)
    } finally {
      a.close()
      b.close()
    }
  })
})
