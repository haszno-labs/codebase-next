// Reads the repository: which files count, what they are, and which commits touched them. Only git and file reads;
// everything that comes back (names, contents, dates) is foreign text and is never run.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { runGit } from './git.mjs'
import { WORDS } from './words.mjs'

export const SOURCE = /\.(?:[mc]?[jt]sx?|vue|svelte|astro)$/
const DECLARATION = /\.d\.(?:[\w-]+\.)?[mc]?ts$/

/** Written by a tool, or taken over from somebody else. */
const FOREIGN = /(?:^|\/)(?:node_modules|bower_components|vendors?|third[-_]?party|libs?\/external|__generated__|generated|dist|\.yarn|\.next|\.nuxt|\.output|\.svelte-kit|__snapshots__|__image_snapshots__)\/|[._-](?:generated|gen|min|bundle)\.[a-z]+$|(?:^|\/)(?:mockServiceWorker|next-env\.d)\.[jt]s$/i
/** Input of tests: often broken on purpose. */
const FIXTURE = /(?:^|\/)(?:__)?(?:test-?)?(?:fixtures?|testdata|test-data)(?:__)?\//i
export const TEST = /(?:^|\/)(?:tests?|__tests?__|e2e|e2e-tests?|cypress|playwright|specs?|__mocks__|mocks|test-?utils?|test-?helpers?|testing|[\w.-]+-tests?)\/|(?:^|[._-])(?:test|spec|e2e|cy|test-d|test-utils?|test-helpers?|setup-?tests?)\.[a-z]+$|(?:^|\/)(?:vitest|jest|playwright|cypress)[\w.-]*\.[mc]?[jt]s$|setupTests?\.[jt]sx?$/i
/** Shown to readers or used to try things out: uses the code, but is not what the repository is for. */
const ASIDE = /^(?:(?!src\/|app\/|lib\/).)*?(?:^|\/)(?:\.[\w-]+|examples?|playgrounds?|demos?|samples?|templates?|sandbox(?:es)?|bench(?:marks?|es)?|perf|docs?|documentation|starters?|recipes)\/|\.(?:stories|story|bench|benchmark|example)\.[a-z]+$/i
const BINARY = /\.(?:png|jpe?g|webp|avif|gif|ico|icns|svg|mp[34]|mov|webm|ogg|wav|woff2?|ttf|otf|eot|pdf|bin|gz|br|zip|tgz|wasm|csv|map|node|jar|keystore|snap|patch|lockb?|pack|excalidraw)$|(?:^|\/)meta\/\d+_snapshot\.json$|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json|CHANGELOG[^/]*)$/i
const TOO_BIG = 2_000_000

/** Alternatives of `{a,b}`, a few dozen at most. */
function alternatives(glob) {
  const done = []
  const open = [glob]
  while (open.length && done.length + open.length < 64) {
    const next = open.pop()
    const end = next.indexOf('}')
    const start = next.lastIndexOf('{', end)
    if (end < 0 || start < 0) { done.push(next); continue }
    for (const part of next.slice(start + 1, end).split(',')) open.push(next.slice(0, start) + part + next.slice(end + 1))
  }
  return [...done, ...open]
}

/** `*` and `?` inside one name: goes back only to the last star, so its time cannot explode. */
function nameMatches(pattern, name) {
  let p = 0
  let star = -1
  let from = 0
  for (let n = 0; n < name.length;) {
    if (pattern[p] === '*') { star = p++; from = n } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) { p++; n++ } else if (star >= 0) { p = star + 1; n = ++from } else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

/** A function that says whether a path matches the glob: `**`, `*`, `?`, `{a,b}`. */
export function matcher(glob) {
  const all = alternatives(glob).map((one) => one.split('/').filter((part) => part && part !== '.').filter((part, i, parts) => part !== '**' || parts[i - 1] !== '**'))
  return (path) => {
    const names = path.split('/')
    return all.some((parts) => {
      let p = 0
      let star = -1
      let from = 0
      for (let n = 0; n < names.length;) {
        if (parts[p] === '**') { star = p++; from = n } else if (p < parts.length && nameMatches(parts[p], names[n])) { p++; n++ } else if (star >= 0) { p = star + 1; n = ++from } else return false
      }
      return p === parts.length || (parts[p] === '**' && p === parts.length - 1)
    })
  }
}

/** As in .gitignore: without a slash at any depth, and a folder means everything in it. */
function ignored(globs) {
  const matchers = globs.flatMap((glob) => {
    const bare = glob.replace(/^\/|\/$/g, '')
    const deep = glob.replace(/\/$/, '').includes('/') ? bare : `**/${bare}`
    return [matcher(deep), matcher(`${deep}/**`)]
  })
  return (path) => matchers.some((matches) => matches(path))
}

const lineCount = (text) => {
  let count = 0
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count++
  // Same count as git's: a last line without a line break is a line too.
  return count + (text === '' || text.endsWith('\n') ? 0 : 1)
}

/** Only the scripts of a .vue, .svelte or .astro file; everything else is blank, so the line numbers stay. */
function scriptPart(path, text) {
  if (!/\.(?:vue|svelte|astro)$/.test(path)) return { text, lines: lineCount(text) }
  const blank = (part) => part.replace(/[^\n]+/g, (row) => ' '.repeat(row.length))
  let out = ''
  let at = 0
  let lines = 0
  const keep = (start, end) => {
    out += blank(text.slice(at, start)) + text.slice(start, end)
    lines += Math.max(0, lineCount(text.slice(start, end)) - 1)
    at = end
  }
  if (path.endsWith('.astro') && /^\s*---/.test(text)) {
    const start = text.indexOf('---') + 3
    const end = text.indexOf('\n---', start)
    if (end > 0) keep(start, end + 1)
  }
  const lower = text.toLowerCase()
  for (let open = lower.indexOf('<script', at); open !== -1; open = lower.indexOf('<script', at)) {
    const start = text.indexOf('>', open) + 1
    const end = lower.indexOf('</script', start)
    if (!start || end < 0) break
    keep(start, end)
  }
  return { text: out + blank(text.slice(at)), lines }
}

/** Folder of the repository and its last commit, or an Error with one sentence. */
function openRepository(cwd) {
  const noFolder = 'Here is only the data of git (a bare repository or a .git folder), not a working folder with files to measure.'
  if (!existsSync(cwd)) throw new Error('This folder does not exist.')
  let root
  try {
    root = runGit(cwd, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, '')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('git is not installed or not in the PATH.')
    if (/dubious ownership/.test(error.stderr ?? '')) throw new Error('git refuses to read this repository because it belongs to another user (see safe.directory in the git documentation).')
    throw new Error(/must be run in a work tree/.test(error.stderr ?? '') ? noFolder : 'This folder is not inside a git repository.')
  }
  if (!root) throw new Error(noFolder)
  // Before anything is read from the history: an older git could start what the configuration of the repository names.
  if (isPartial(root) && !canStayOffline(root)) throw new Error('This is a partial clone, and this git does not know the option --no-lazy-fetch that keeps it from downloading: update git (2.45 or newer), or make a full clone.')
  let commit
  let measuredAt
  try {
    [commit, measuredAt] = runGit(root, ['log', '-1', '--format=%H %cI', 'HEAD']).trim().split(' ')
  } catch {
    throw new Error('This git repository has no commit yet.')
  }
  if (Number.isNaN(Date.parse(measuredAt))) throw new Error('The last commit has a date that cannot be right, so no period can be measured.')
  return { root, commit, measuredAt }
}

/** Whether the configuration says that objects are missing here and come from somewhere else. */
function isPartial(root) {
  try {
    return runGit(root, ['config', '--name-only', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$']) !== ''
  } catch (error) {
    if (error.status === 1) return false
    throw error
  }
}

/** A git that does not know GIT_NO_LAZY_FETCH ignores it in silence, but it refuses the option of that name. A few older ones know only the variable: they are refused too. */
function canStayOffline(root) {
  try { return Boolean(runGit(root, ['--no-lazy-fetch', 'version'])) } catch { return false }
}

/** Commits of the `days` up to the last commit: how many, and which of them (by number) touched each path. */
function historyOf(root, measuredAt, days) {
  const since = new Date(Math.max(0, Date.parse(measuredAt) - days * 86_400_000)).toISOString()
  // -O/dev/null: no order file of the user, which could be missing.
  // No path filter: git takes several seconds longer to apply one than to list everything.
  const out = runGit(root, ['log', '--first-parent', '-m', '--no-renames', `--since=${since}`, '-O/dev/null', '--name-only', '-z', '--format=%x01', 'HEAD'])
  const touchedBy = new Map()
  let commits = 0
  for (const entry of out.split('\0')) {
    const path = entry.replace(/^\n/, '')
    if (path === '\x01') commits++
    else if (path && !touchedBy.get(path)?.push(commits)) touchedBy.set(path, [commits])
  }
  return { commits, touchedBy }
}

/** What the attributes of git say: `foreign` is generated or vendored, `ident` has its own number written into it, `filtered` is stored in another form. */
function attributed(root, paths) {
  const found = { foreign: new Set(), ident: new Set(), filtered: new Set() }
  if (!paths.length) return found
  const out = runGit(root, ['check-attr', '-z', '--stdin', 'linguist-generated', 'linguist-vendored', 'ident', 'filter', 'working-tree-encoding'], paths.join('\0') + '\0').split('\0')
  for (let i = 0; i + 2 < out.length; i += 3) {
    const [path, name, value] = out.slice(i, i + 3)
    if (value === 'unspecified' || value === 'unset' || value === 'false') continue
    if (name === 'ident') found.ident.add(path)
    else if (!name.startsWith('linguist')) found.filtered.add(path)
    else if (value === 'set' || value === 'true') found.foreign.add(path)
  }
  return found
}

// Only in the first lines, and only as a comment.
const GENERATED_HEAD = /(?:^|\n)\s*(?:\/\/|\/?\*|#|<!--)[^\n]{0,200}(?:@generated|auto-?generated|automatically generated|generated (?:by|from|file|code)|do not (?:edit|modify)|copied from (?:https?:|node_modules))/i

/** Whether git would store these bytes as `id`; line ends that git changes on Windows do not count. git itself is not asked: for that it could start a program that the repository names. */
function isStoredAs(id, file, ident) {
  const bytes = ident ? Buffer.from(file.toString('latin1').replace(/\$Id:[^$\n]*\$/g, '$$Id$$'), 'latin1') : file
  const hash = (content) => createHash(id.length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
  return hash(bytes) === id || hash(Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')) === id
}

/**
 * Every tracked file that is there: `sources` with their text and role, and `others()` with the remaining texts, read one at a time.
 * Role: `code`; `test`; `aside` (examples, documentation, stories); `out` (generated, vendored, fixtures, ignored: only what they load counts).
 */
export function scan({ cwd = process.cwd(), days = 30, ignore = [] } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 99_999) throw new Error('days must be a whole number from 1 to 99999.')
  const { root, commit, measuredAt } = openRepository(cwd)
  const notes = []
  const shallow = runGit(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true'
  if (shallow) notes.push(WORDS.en.shallow)
  let history = { commits: null, touchedBy: new Map() }
  try { if (!shallow) history = historyOf(root, measuredAt, days) } catch {
    throw new Error('git could not read the history: part of it is missing here (a clone made with "--filter=tree:0", for example). Make a full clone.')
  }
  const { commits, touchedBy } = history
  /** How many different commits touched at least one of the files. */
  const touched = (files) => new Set(files.flatMap((path) => touchedBy.get(path) ?? [])).size
  const changes = new Map([...touchedBy].map(([path, list]) => [path, list.length]))
  const stored = new Map(runGit(root, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry.slice(0, entry.indexOf('\t')).split(' ')[2]]))
  const modes = new Map()
  // Not in the working folder because the user asked git to leave them out (sparse checkout).
  const sparse = new Set()
  for (const entry of runGit(root, ['ls-files', '-s', '-t', '-z']).split('\0')) {
    const tab = entry.indexOf('\t')
    // A path with control characters could not be shown safely.
    // eslint-disable-next-line no-control-regex
    if (tab > 0 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(entry.slice(tab + 1))) {
      modes.set(entry.slice(tab + 1), entry.slice(2, 8))
      if (entry[0] === 'S') sparse.add(entry.slice(tab + 1))
    }
  }
  const submodules = [...modes].filter(([, mode]) => mode === '160000').length
  if (submodules) notes.push(`${submodules} git submodule${submodules > 1 ? 's were' : ' was'} left out: ${submodules > 1 ? 'they are repositories' : 'it is a repository'} of ${submodules > 1 ? 'their' : 'its'} own.`)
  // Mode 12: a symbolic link; what it points to is counted where it really is, or not ours.
  const paths = [...modes].filter(([, mode]) => mode.startsWith('100')).map(([path]) => path).sort()
  const real = realpathSync(root)
  const folders = new Map()
  /** A tracked folder can be a link by now: nothing outside the repository is read. */
  const inside = (folder) => {
    if (!folders.has(folder)) {
      let ok = false
      try { ok = realpathSync(folder) === real || realpathSync(folder).startsWith(real + sep) } catch { /* gone */ }
      folders.set(folder, ok)
    }
    return folders.get(folder)
  }
  let unread = 0
  const readBytes = (path) => {
    const file = join(root, path)
    try {
      const stat = lstatSync(file)
      if (!stat.isFile() || !inside(dirname(file))) return null
      if (stat.size > TOO_BIG * 5) { unread++; return null }
      return readFileSync(file)
    } catch { return null }
  }
  const decode = (bytes) => {
    const text = bytes?.toString('utf8') ?? null
    if (text?.slice(0, 8000).includes('\0')) { unread++; return null }
    return text?.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  }
  const read = (path) => decode(readBytes(path))
  const isSource = (path) => SOURCE.test(path) && !DECLARATION.test(path)
  const { foreign, ident, filtered } = attributed(root, paths.filter(isSource))
  const isIgnored = ignored(ignore)
  const tracked = new Set(paths)
  // Somebody else's code taken over with its licence; a package of ours has its package.json beside it.
  const licensed = new Set(paths.filter((path) => /\/LICEN[CS]E(?:\.\w+)?$/i.test(path) && !tracked.has(`${dirname(path)}/package.json`)).map((path) => dirname(path)))
  const sources = []
  let uncommitted = 0
  for (const path of paths) {
    if (!isSource(path)) continue
    const bytes = readBytes(path)
    const raw = decode(bytes)
    if (raw === null) {
      if (!sparse.has(path) && !existsSync(join(root, path))) uncommitted++
      continue
    }
    const { text, lines } = scriptPart(path, raw)
    const minified = raw.length > 5000 && raw.length > lineCount(raw) * 200
    const out = isIgnored(path) || foreign.has(path) || FOREIGN.test(path) || FIXTURE.test(path) || licensed.has(dirname(path)) || minified || GENERATED_HEAD.test(raw.slice(0, 1000))
    const role = out ? 'out' : TEST.test(path) ? 'test' : ASIDE.test(path) ? 'aside' : 'code'
    if (!out && !filtered.has(path) && !isStoredAs(stored.get(path) ?? '', bytes, ident.has(path))) uncommitted++
    // Nothing to learn from a minified file, and its one line is slow to read.
    sources.push({ path, role, lines, text: minified ? '' : text, raw: minified ? '' : raw })
  }
  if (unread) notes.push(`${unread} source file${unread > 1 ? 's' : ''} could not be read as UTF-8 text and ${unread > 1 ? 'were' : 'was'} left out.`)
  const leftOut = [...sparse].filter((path) => !existsSync(join(root, path))).length
  if (leftOut) notes.push(`${leftOut} file${leftOut > 1 ? 's are' : ' is'} not in this sparse checkout and ${leftOut > 1 ? 'were' : 'was'} not measured, so unused files are not looked for.`)
  if (uncommitted) notes.push(`${uncommitted} source file${uncommitted > 1 ? 's' : ''} in the working folder ${uncommitted > 1 ? 'differ' : 'differs'} from the commit; what was measured is the working folder.`)
  const ours = new Set(sources.map((source) => source.path))
  // Never all at once: data beside the code can be larger than the memory.
  function* others() {
    for (const path of paths) {
      if (ours.has(path) || BINARY.test(path)) continue
      let size = Infinity
      try { size = lstatSync(join(root, path)).size } catch { /* gone */ }
      const text = size < TOO_BIG ? read(path) : null
      if (text !== null) yield { path, text }
    }
  }
  return { root, commit, measuredAt, days, commits, changes, touched, uncommitted, leftOut, sources, others, read, paths, notes }
}
