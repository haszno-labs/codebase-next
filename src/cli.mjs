// The command: reads the options, measures, and shows, copies, opens or writes the result.
import { spawn } from 'node:child_process'
import { closeSync, lstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { resolve, win32 } from 'node:path'
import { runGit, safeFolder } from './git.mjs'
import { htmlReport, MARK } from './html.mjs'
import { taskText } from './task.mjs'
import { screen } from './text.mjs'
import { clean, escape, UNSAFE, wordsFor } from './words.mjs'

function parse(argv) {
  const options = {}
  const bad = (option) => ({ ...options, wrong: option })
  for (let i = 0; i < argv.length; i++) {
    const [, name, joined] = /^(--[a-z]+)(?:=(.*))?$/s.exec(argv[i]) ?? [null, argv[i]]
    if (['--days', '--lang', '--html'].includes(name)) {
      const value = joined ?? argv[++i]
      if (!value || (joined === undefined && value.startsWith('-'))) return bad(name)
      if (name === '--days' && !/^[1-9]\d{0,4}$/.test(value)) return bad(`${name} ${value}`)
      if (name === '--lang' && value !== 'en' && value !== 'hu') return bad(`${name} ${value}`)
      options[name.slice(2)] = value
    } else if (argv[i] === '-h') options.help = true
    else if (joined === undefined && ['--copy', '--open', '--json', '--help', '--version'].includes(name)) options[name.slice(2)] = true
    else if (/^[1-9]\d{0,3}$/.test(argv[i]) && !options.task) options.task = Number(argv[i])
    else return bad(argv[i])
  }
  const { task, copy, open, json, html } = options
  if (!task && (copy || open)) return bad(copy ? '--copy' : '--open')
  if (json && (task || html !== undefined)) return bad('--json')
  if (html !== undefined && task) return bad('--html')
  return options
}

/** Runs a program without a shell; false when it is missing or fails. */
function exec(command, args, input) {
  return new Promise((done) => {
    // Not the current folder: Windows would look there for the program first.
    const child = spawn(command, args, { cwd: safeFolder(), stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'] })
    // An opener that stays in the foreground has opened something.
    const timer = setTimeout(() => { child.unref(); done(true) }, 5000)
    child.on('error', () => { clearTimeout(timer); done(false) })
    child.on('exit', (code) => { clearTimeout(timer); done(code === 0) })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

const system32 = (env, name) => win32.join(env.SystemRoot || 'C:\\Windows', 'System32', name)

async function copyText(text, { platform, env, exec }) {
  // clip.exe reads UTF-16 when it is marked so; anything else loses the accents.
  const wide = Buffer.from(`\ufeff${text}`, 'utf16le')
  const tools = platform === 'darwin' ? [['pbcopy', [], text]]
    : platform === 'win32' ? [[system32(env, 'clip.exe'), [], wide]]
      : [...(env.WAYLAND_DISPLAY ? [['wl-copy', [], text]] : []), ['xclip', ['-selection', 'clipboard'], text], ['xsel', ['--clipboard', '--input'], text], ['clip.exe', [], wide]]
  for (const [command, args, input] of tools) if (await exec(command, args, input)) return true
  return false
}

async function browse(url, { platform, env, exec }) {
  if (platform === 'darwin') return exec('open', [url])
  if (platform === 'win32') return exec(system32(env, 'rundll32.exe'), ['url.dll,FileProtocolHandler', url])
  // Without a screen xdg-open may start a browser inside this terminal.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return false
  return exec('xdg-open', [url])
}

/** owner/repo of a GitHub origin, else null. Anything else in the address (a token) is dropped. */
export function githubRepository(address) {
  const found = /^(?:https?:\/\/(?:[^/@\s]*@)?github\.com\/|ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(address)
  return found ? `${found[1]}/${found[2]}` : null
}

function originOf(folder) {
  try {
    return githubRepository(runGit(folder, ['remote', 'get-url', 'origin']).trim())
  } catch {
    return null
  }
}

/** Writes the page unless something is there that was not made here (a link counts as that). */
function writePage(file, page) {
  let there = null
  try { there = lstatSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (there) {
    if (!there.isFile()) return false
    const start = Buffer.alloc(Buffer.byteLength(MARK))
    const handle = openSync(file, 'r')
    try { readSync(handle, start, 0, start.length, 0) } finally { closeSync(handle) }
    if (start.toString() !== MARK) return false
  }
  writeFileSync(file, page, { flag: there ? 'w' : 'wx' })
  return true
}

/**
 * Returns the exit code. `io.measure` is the measuring function; the rest defaults to this process.
 * @param {string[]} argv
 */
export async function run(argv, io) {
  const { measure, stdout = process.stdout, stderr = process.stderr, env = process.env, platform = process.platform, cwd = process.cwd() } = io
  const system = { env, platform, exec: io.exec ?? exec }
  const options = parse(argv)
  const lang = options.lang ?? (env.LANG?.startsWith('hu') ? 'hu' : 'en')
  const words = wordsFor(lang)
  const say = (line) => stderr.write(`${line}\n`)
  if (options.wrong !== undefined) {
    say(words.wrong(clean(options.wrong)))
    return 2
  }
  try {
    if (options.help) stdout.write(`${words.help}\n`)
    else if (options.version) stdout.write(`${JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version}\n`)
    else {
      const report = await measure({ cwd, ...(options.days && { days: Number(options.days) }) })
      if (options.task) return await oneTask(report, options, { lang, words, say, stdout, cwd, system })
      if (options.html !== undefined) {
        if (!writePage(resolve(cwd, options.html), htmlReport(report, lang))) {
          say(words.notOurs(clean(options.html)))
          return 1
        }
        say(words.wrote(clean(options.html)))
      } else if (options.json) {
        // JSON leaves some control characters as they are; as \u escapes they mean the same and are harmless.
        const json = JSON.stringify(report, null, 2).replace(UNSAFE, (char) => (char === '\n' ? char : escape(char)))
        stdout.write(`${json}\n`)
      } else {
        const flags = `${options.days ? ` --days ${options.days}` : ''}${options.lang ? ` --lang ${options.lang}` : ''}`
        stdout.write(screen(report, { lang, flags, width: stdout.columns || 80, color: Boolean(stdout.isTTY) && env.NO_COLOR === undefined }))
      }
    }
    return 0
  } catch (error) {
    say(words.error(clean(String(error?.message ?? error).split('\n').find((line) => line.trim()) ?? '')))
    return 1
  }
}

async function oneTask(report, { task: number, copy, open }, { lang, words, say, stdout, cwd, system }) {
  const idea = report.ideas[number - 1]
  if (!idea) {
    say(words.noTask(number, report.ideas.length))
    return 1
  }
  const text = taskText(idea, report, lang)
  if (copy) {
    if (await copyText(text, system)) say(words.copied(number))
    else {
      say(words.noClipboard)
      stdout.write(text)
    }
  }
  if (open) {
    const repository = originOf(cwd)
    if (!repository) {
      say(words.noGithub)
      return 1
    }
    const url = `https://claude.ai/code?prompt=${encodeURIComponent(text)}&repositories=${repository}`
    say(words.toClaude)
    if (!await browse(url, system)) {
      say(words.noBrowser)
      stdout.write(`${url}\n`)
    }
  }
  if (!copy && !open) stdout.write(text)
  return 0
}
