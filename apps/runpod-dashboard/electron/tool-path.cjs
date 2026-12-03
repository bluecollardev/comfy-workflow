// A packaged app opened from Finder or the Dock gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), not the shell's, so `aws`, `ffmpeg`, `git` and the rest of Homebrew are
// invisible and every spawn('aws') fails with "spawn aws ENOENT". addToolDirs appends the usual install folders that exist; the PATH the app was given keeps its order and wins.
const fs = require('node:fs'), path = require('node:path')
const MAC_DIRS = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin']
const LINUX_DIRS = ['/usr/local/bin', '/snap/bin']
function addToolDirs(env = process.env, { platform = process.platform, exists = fs.existsSync, home = require('node:os').homedir() } = {}) {
  if (platform === 'win32') return env.PATH
  const key = 'PATH', have = (env[key] || '').split(path.delimiter).filter(Boolean)
  const wanted = [...(platform === 'darwin' ? MAC_DIRS : LINUX_DIRS), path.join(home, '.local', 'bin')]
  for (const d of wanted) if (!have.includes(d) && exists(d)) have.push(d)
  env[key] = have.join(path.delimiter)
  return env[key]
}
module.exports = { addToolDirs, MAC_DIRS }
