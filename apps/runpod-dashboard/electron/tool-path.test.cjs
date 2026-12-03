const test = require('node:test'), assert = require('node:assert/strict')
const { addToolDirs } = require('./tool-path.cjs')
const yes = () => true
test('a Finder-launched PATH gains Homebrew, after what it had', () => {
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  addToolDirs(env, { platform: 'darwin', exists: yes, home: '/h' })
  assert.equal(env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:/h/.local/bin')
})
test('folders already on the PATH are not added twice, missing folders are skipped', () => {
  const env = { PATH: '/opt/homebrew/bin:/usr/bin' }
  addToolDirs(env, { platform: 'darwin', exists: (d) => d === '/opt/homebrew/bin' || d === '/usr/local/bin', home: '/h' })
  assert.equal(env.PATH, '/opt/homebrew/bin:/usr/bin:/usr/local/bin')
})
test('an empty PATH works, and Windows is left alone', () => {
  const env = {}
  addToolDirs(env, { platform: 'darwin', exists: (d) => d === '/opt/homebrew/bin', home: '/h' })
  assert.equal(env.PATH, '/opt/homebrew/bin')
  const w = { PATH: 'C:\\x' }; addToolDirs(w, { platform: 'win32', exists: yes }); assert.equal(w.PATH, 'C:\\x')
})
