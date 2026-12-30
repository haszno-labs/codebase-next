// The only place that starts git. Everything git reads here may belong to a stranger.
import { execFileSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'

/** Where programs are started: never the measured folder, because some systems look for a program there first. */
export function safeFolder() {
  try {
    const home = homedir()
    if (isAbsolute(home) && statSync(home).isDirectory()) {
      accessSync(home, constants.X_OK)
      return home
    }
  } catch { /* a user without a home, or one who may not enter it */ }
  return dirname(process.execPath)
}

/** Settings of the user that would change what is read here. */
const SETTINGS = ['core.fsmonitor=false', 'log.showSignature=false', 'log.showRoot=true'].flatMap((one) => ['-c', one])

/** Runs git for a folder and returns what it prints. */
export function runGit(folder, args, input) {
  return execFileSync('git', ['-C', resolve(folder), ...SETTINGS, ...args], {
    cwd: safeFolder(), input, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
    // No lock files, and in a partial clone no download of what is missing.
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  })
}
