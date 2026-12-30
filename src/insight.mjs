// The import graph and what tests reach: pure functions of the texts that scan.mjs read. Nothing is imported or run.
import { posix } from 'node:path'
import { matcher, SOURCE } from './scan.mjs'

const { dirname, join, normalize } = posix

const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|await|yield))$/

/**
 * The same text with comments, and the insides of strings, templates and regular expressions, as spaces: a search in it
 * finds code only, and every place in it is the same place in the original. One pass, without going back.
 */
export function mask(text, keepStrings = false) {
  const out = []
  // For each open `${`: how many braces are open inside it.
  const templates = []
  let from = 0
  const blank = (start, end) => {
    if (end <= start) return
    out.push(text.slice(from, start), text.slice(start, end).replace(/[^\n]+/g, (row) => ' '.repeat(row.length)))
    from = end
  }
  const template = (start) => {
    let i = start
    while (i < text.length && text[i] !== '`' && !(text[i] === '$' && text[i + 1] === '{')) i += text[i] === '\\' ? 2 : 1
    i = Math.min(i, text.length)
    if (!keepStrings) blank(start, i)
    if (text[i] === '$') { templates.push(0); return i + 2 }
    return i + 1
  }
  for (let i = 0; i < text.length;) {
    const char = text[i]
    if (char === '/' && text[i + 1] === '/') {
      let end = text.indexOf('\n', i)
      if (end < 0) end = text.length
      blank(i, end)
      i = end
    } else if (char === '/' && text[i + 1] === '*') {
      let end = text.indexOf('*/', i + 2)
      end = end < 0 ? text.length : end + 2
      blank(i, end)
      i = end
    } else if (char === '"' || char === "'") {
      let end = i + 1
      while (end < text.length && text[end] !== char && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1
      end = Math.min(end, text.length)
      // An apostrophe in the text of a page is no string: it would end at the line.
      if (text[end] === char && !keepStrings) blank(i + 1, end)
      i = text[end] === char ? end + 1 : i + 1
    } else if (char === '`') i = template(i + 1)
    else if (char === '{' && templates.length) { templates[templates.length - 1]++; i++ } else if (char === '}' && templates.length) {
      if (templates.at(-1) > 0) { templates[templates.length - 1]--; i++ } else { templates.pop(); i = template(i + 1) }
    } else if (char === '/' && REGEX_BEFORE.test(text.slice(Math.max(0, i - 12), i).trimEnd())) {
      let end = i + 1
      let set = false
      while (end < text.length && text[end] !== '\n' && (set || text[end] !== '/')) {
        if (text[end] === '[') set = true
        else if (text[end] === ']') set = false
        end += text[end] === '\\' ? 2 : 1
      }
      if (text[end] === '/') { blank(i + 1, end); i = end + 1 } else i++
    } else i++
  }
  out.push(text.slice(from))
  return out.join('')
}

/** JSON with comments and trailing commas; null when it cannot be read. */
export function readJson(text) {
  if (!text) return null
  try { return JSON.parse(text) } catch { /* comments, perhaps */ }
  try {
    const bare = mask(text, true)
    const code = mask(text)
    let out = ''
    let from = 0
    for (const { index } of code.matchAll(/,(?=\s*[}\]])/g)) { out += bare.slice(from, index); from = index + 1 }
    return JSON.parse(out + bare.slice(from))
  } catch { return null }
}

const WORD = /(?<![\w$]|(?<!\.\.)\.)(import|export|require)(?![\w$])/g
const CALLED = /\b(?:new\s+(?:URL|Worker|SharedWorker)|importActual|requireActual|import\.meta\.glob(?:Eager)?|require\.context|require\.resolve|import\.meta\.resolve)\b(?:<[^()\n]{0,200}>)?\s*\(/g

/** Asked for as text or as an address, a file is not run. */
const AS_TEXT = /\?(?:raw|url)\b/
const GLOB_AS_TEXT = /\b(?:as\s*:\s*['"`](?:raw|url)|query\s*:\s*(?:['"`]\??(?:raw|url)\b|\{\s*(?:raw|url)\s*:))/

/**
 * What a file loads: { spec, kind, type?, names?, from }. kind: `static` (as soon as it runs), `export` (passed on), `lazy` (later),
 * `glob` (a pattern; `open`: with parts made at run time). type: not run by this, only named (a type, or a file read as text). names: [name there, name here][]; undefined for a default, namespace or bare import. `dynamic`: loads something whose name is made at run time.
 */
export function importsOf(text, code, raw = text) {
  const found = []
  let dynamic = false
  /** The string that starts at `at`, with `*` for each part made at run time. */
  const stringAt = (at) => {
    const quote = code[at]
    if (quote !== '"' && quote !== "'" && quote !== '`') return null
    const length = code.slice(at + 1, at + 1001).indexOf(quote)
    if (length < 0) return null
    const end = at + 1 + length
    const spec = text.slice(at + 1, end)
    const open = quote === '`' && spec.includes('${')
    return { spec: open ? spec.replace(/\$\{[^{}]*\}/g, '*') : spec, end: end + 1, open }
  }
  const skip = (at) => { while (/\s/.test(code[at] ?? '')) at++; return at }
  // Each is looked for once, not again from every word: a file can have a million of them.
  const line = { start: 0, end: -1 }
  const stop = { at: -1, tried: 0 }
  for (const match of code.matchAll(WORD)) {
    const word = match[1]
    const after = match.index + word.length
    const next = skip(after)
    if (word !== 'export' && code[next] === '(') {
      const at = skip(next + 1)
      const string = stringAt(at)
      const follows = string && code[skip(string.end)]
      if (!string || (follows !== ')' && follows !== ',') || (string.open && string.spec.includes('${'))) { dynamic = true; continue }
      // A require at the start of a line runs with the file, one inside a function later.
      while (line.end < match.index) {
        line.start = line.end + 1
        line.end = code.indexOf('\n', line.start)
        if (line.end < 0) line.end = code.length
      }
      const first = word === 'require' && /\S/.test(code[line.start])
      found.push({ spec: string.spec, kind: string.open ? 'glob' : first ? 'static' : 'lazy', open: string.open })
      continue
    }
    if (word === 'require' || code[next] === '.') continue
    // Everything up to the first quote: only names, braces and `from` may stand there.
    if (stop.at < after) {
      const found = /['"`;()=]/g
      found.lastIndex = after
      stop.at = found.exec(code)?.index ?? code.length
      stop.tried = 0
    }
    const string = stop.at - after > 20_000 || !/['"]/.test(code[stop.at] ?? '') ? null : stringAt(stop.at)
    if (!string) continue
    let clause = code.slice(after, stop.at).trim()
    if (clause && !clause.endsWith('from')) continue
    clause = clause.slice(0, -4).trim()
    if (word === 'export' && !/^(?:type\s{0,99})?[{*]/.test(clause)) continue
    const open = clause.indexOf('{')
    const close = clause.indexOf('}')
    if (open < 0 ? close >= 0 : close !== clause.length - 1) continue
    // One string belongs to one import: more words than this in front of it are no code.
    if (stop.tried++ > 5) continue
    let typed = /^type\b\s*[^\s,]/.test(clause)
    const names = open < 0 ? undefined : clause.slice(open + 1, close).split(',').map((name) => name.trim()).filter(Boolean)
    // The default or the namespace: „React”, „*asReact”.
    const others = (open < 0 ? clause : clause.slice(0, open)).slice(typed ? 4 : 0).replace(/[\s,]/g, '')
    if (/[^\w$*]/.test(others)) continue
    typed ||= Boolean(!others && names?.length && names.every((name) => name.startsWith('type ')))
    found.push({
      spec: string.spec, kind: word === 'import' ? 'static' : 'export', type: typed, from: match.index, to: string.end,
      ...(others ? { others } : {}),
      names: names?.filter((name) => !name.startsWith('type ')).map((name) => name.split(/\s+as\s+/)).map(([there, here]) => [there, here ?? there]),
    })
  }
  for (const match of code.matchAll(CALLED)) {
    const glob = /glob|context/.test(match[0])
    let at = skip(match.index + match[0].length)
    if (code[at] === '[') at = skip(at + 1)
    const before = found.length
    for (let n = 0; n < 50; n++) {
      const string = stringAt(at)
      if (!string) break
      if (/context/.test(match[0])) { found.push({ spec: `${string.spec.replace(/\/$/, '')}/**/*`, kind: 'glob', open: string.open }); break }
      if (!string.spec.startsWith('!')) found.push({ spec: string.spec, kind: glob || string.open ? 'glob' : 'lazy', open: string.open })
      at = skip(string.end)
      if (!glob || code[at] !== ',') break
      at = skip(at + 1)
    }
    const close = code.indexOf(')', at)
    if (glob && GLOB_AS_TEXT.test(text.slice(at, Math.min(close < 0 ? at : close, at + 1000)))) for (const item of found.slice(before)) item.type = true
  }
  // Markup can load too: {#await import('./x.svelte')}. A comment there does no harm: a later import joins no circle.
  if (raw !== text) for (const match of raw.matchAll(/\bimport\(\s{0,20}(['"])([^'"\n]{1,300})\1/g)) found.push({ spec: match[2], kind: 'lazy' })
  for (const item of found) if (AS_TEXT.test(item.spec)) item.type = true
  return { found, dynamic }
}

const ENDINGS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro', '.svelte.ts', '.svelte.js', '.native.tsx', '.native.ts', '.ios.tsx', '.ios.ts', '.android.tsx', '.web.tsx', '.web.ts', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mts', '/index.mjs', '/index.cjs', '/index.vue']
const COMPILED = { '.js': ['.ts', '.tsx', '.jsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }

/** All strings of an exports or imports entry, whatever its conditions; the ones for source code first. */
function targetsOf(entry) {
  const strings = []
  const walk = (value, depth) => {
    if (typeof value === 'string') strings.push(value)
    else if (Array.isArray(value) && depth < 10) for (const item of value) walk(item, depth + 1)
    else if (value && typeof value === 'object' && depth < 10) for (const key of Object.keys(value).sort((a, b) => /source|src|dev/.test(b) - /source|src|dev/.test(a))) walk(value[key], depth + 1)
  }
  walk(entry, 0)
  return strings
}

/** The value a pattern with at most one `*` keeps from `text`; null when it does not match. */
function starOf(pattern, text) {
  const star = pattern.indexOf('*')
  if (star < 0) return pattern === text ? '' : null
  const [head, tail] = [pattern.slice(0, star), pattern.slice(star + 1)]
  return text.length >= head.length + tail.length && text.startsWith(head) && text.endsWith(tail) ? text.slice(head.length, text.length - tail.length) : null
}

/** Finds the file that a specifier means. `read` gives the text of a tracked file. */
export function resolver(files, paths, read) {
  const all = new Set(paths)
  const manifests = new Map()
  const configs = new Map()
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (name === 'package.json') {
      const json = readJson(read(path))
      if (json && typeof json === 'object') manifests.set(dirname(path), json)
    } else if (/^[tj]sconfig[\w.-]*\.json$/.test(name)) configs.set(path, null)
  }
  /** The folder itself and those above it, up to the root ('.'). */
  const above = (path) => {
    const folders = []
    for (let folder = dirname(path); ; folder = dirname(folder)) {
      folders.push(folder)
      if (folder === '.' || folder === '/') return folders
    }
  }
  const packageOf = (path) => above(path).find((folder) => manifests.has(folder)) ?? '.'
  const byName = new Map()
  for (const folder of [...manifests.keys()].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))) {
    const { name } = manifests.get(folder)
    if (typeof name === 'string' && !byName.has(name)) byName.set(name, folder)
  }

  // What a path can be without its ending: most specifiers lead nowhere here, and that is seen at one look.
  const bases = new Set([...files].flatMap((path) => ENDINGS.filter((end) => path.endsWith(end)).map((end) => path.slice(0, path.length - end.length))))
  const file = (base) => {
    const path = normalize(base)
    if (path.startsWith('..')) return undefined
    const bare = path.replace(/\/$/, '')
    if (bases.has(bare)) for (const end of ENDINGS) if (files.has(bare + end)) return bare + end
    const ending = /\.[mc]?jsx?$/.exec(bare)?.[0]
    for (const end of COMPILED[ending] ?? []) if (files.has(bare.slice(0, -ending.length) + end)) return bare.slice(0, -ending.length) + end
    return undefined
  }
  /** The source file behind a published path: dist/esm/x.d.ts comes from src/x.ts. */
  const source = (folder, target) => {
    const direct = file(join(folder, target))
    if (direct) return direct
    const bare = target.replace(/^\.?\//, '').replace(/(?:\.d)?\.[mc]?[jt]sx?$/, '')
    const parts = bare.split('/')
    const built = parts.findIndex((part) => !/^(?:dist|build|lib|out|output|esm|cjs|es|umd|module|types|commonjs|node|browser|_?esm\w*|_?cjs\w*)$/.test(part))
    const rest = parts.slice(built < 0 ? parts.length - 1 : built).join('/')
    for (const head of ['src', '', 'lib', 'source']) {
      const path = file(join(folder, head, rest)) ?? file(join(folder, head, rest.replace(/\.(?:esm|cjs|prod|common|umd|browser|node)(?:[.-][\w-]+)*$/, '')))
      if (path) return path
    }
    return undefined
  }
  const inPackage = (folder, rest) => {
    const json = manifests.get(folder)
    const key = rest ? `./${rest}` : '.'
    const { exports } = json
    if (exports && typeof exports === 'object' && !Array.isArray(exports)) {
      const entries = Object.keys(exports).some((name) => name.startsWith('.')) ? exports : { '.': exports }
      const keys = Object.keys(entries).sort((a, b) => b.length - a.length)
      for (const pattern of keys) {
        const star = starOf(pattern, key)
        if (star === null) continue
        for (const target of targetsOf(entries[pattern])) {
          const path = source(folder, target.replaceAll('*', star))
          if (path) return path
        }
      }
    }
    if (rest) return source(folder, rest)
    for (const target of [json.source, typeof exports === 'string' ? exports : null, json.module, json.main, json.types, 'src/index', 'index', 'src/main']) {
      const path = typeof target === 'string' && source(folder, target)
      if (path) return path
    }
    return undefined
  }

  /** baseUrl and paths of a tsconfig, with what it extends and refers to. */
  const configOf = (path, seen = new Set()) => {
    if (!configs.has(path) || seen.has(path)) return []
    if (configs.get(path)) return configs.get(path)
    seen.add(path)
    const json = readJson(read(path)) ?? {}
    const near = (value) => {
      if (typeof value !== 'string') return []
      const base = value.startsWith('.') ? join(dirname(path), value) : null
      if (base) return [base, `${base}.json`, `${base}/tsconfig.json`].filter((one) => configs.has(one)).slice(0, 1)
      const [scope, name] = value.split('/')
      const owner = value.startsWith('@') ? `${scope}/${name}` : scope
      const folder = byName.get(owner)
      const rest = value.slice(owner.length + 1)
      return folder ? [join(folder, rest || 'tsconfig.json'), join(folder, `${rest}.json`)].filter((one) => configs.has(one)).slice(0, 1) : []
    }
    const own = json.compilerOptions ?? {}
    const parents = [json.extends].flat().flatMap(near).flatMap((one) => configOf(one, seen))
    const others = (Array.isArray(json.references) ? json.references : []).flatMap((one) => near(one?.path)).flatMap((one) => configOf(one, seen))
    const base = typeof own.baseUrl === 'string' ? join(dirname(path), own.baseUrl) : null
    const rules = own.paths && typeof own.paths === 'object'
      ? Object.entries(own.paths).map(([pattern, targets]) => ({ pattern, targets: [targets].flat().filter((one) => typeof one === 'string').map((one) => join(base ?? parents.find((rule) => rule.base)?.base ?? dirname(path), one)) }))
      : []
    const result = [...rules.sort((a, b) => b.pattern.length - a.pattern.length), ...(base ? [{ base }] : []), ...parents, ...others]
    configs.set(path, result)
    return result
  }
  const rulesFor = new Map()
  const rulesOf = (path) => {
    const folder = dirname(path)
    if (!rulesFor.has(folder)) rulesFor.set(folder, above(path).flatMap((one) => ['tsconfig.json', 'jsconfig.json', 'tsconfig.app.json', 'tsconfig.base.json'].flatMap((name) => configOf(normalize(join(one, name))))))
    return rulesFor.get(folder)
  }

  /** For an alias set in a tool's config, which is code and not run: the only file whose path ends like the specifier. */
  const endings = new Map()
  for (const path of files) {
    const parts = path.replace(SOURCE, '').replace(/\/index$/, '').split('/')
    for (let i = Math.max(1, parts.length - 6); i < parts.length; i++) {
      const end = parts.slice(i).join('/')
      if (!endings.get(end)?.push(path)) endings.set(end, [path])
    }
  }
  const byEnding = (from, spec) => {
    const bare = spec.replace(/\.[mc]?[jt]sx?$/, '').replace(/\/index$/, '')
    const parts = bare.split('/').filter((part) => part && part !== '.' && part !== '..')
    const home = packageOf(from)
    for (const tail of [parts, parts.slice(1)]) {
      if (tail.length < (tail === parts ? 2 : 1)) continue
      const found = endings.get(tail.join('/')) ?? []
      const near = found.filter((path) => packageOf(path) === home)
      if (near.length === 1) return near[0]
      if (!near.length && found.length === 1 && tail.length > 1) return found[0]
    }
    return undefined
  }

  const cache = new Map()
  const find = (from, spec) => {
    if (/^\.{1,2}(?:\/|$)/.test(spec)) return file(join(dirname(from), spec))
    if (/^(?:[a-z][a-z+.-]+:|\/\/)/i.test(spec)) return undefined
    const home = packageOf(from)
    if (spec.startsWith('/')) return file(join(home, spec)) ?? file(join(home, 'public', spec)) ?? file(spec.slice(1))
    for (const rule of rulesOf(from)) {
      if (rule.base) {
        const path = file(join(rule.base, spec))
        if (path) return path
        continue
      }
      const star = starOf(rule.pattern, spec)
      if (star === null) continue
      for (const target of rule.targets) {
        const path = file(target.replaceAll('*', star)) ?? (manifests.has(target) ? inPackage(target, '') : undefined)
        if (path) return path
      }
    }
    if (spec.startsWith('#')) {
      for (const folder of above(from)) {
        const { imports } = manifests.get(folder) ?? {}
        if (!imports || typeof imports !== 'object') continue
        for (const pattern of Object.keys(imports).sort((a, b) => b.length - a.length)) {
          const star = starOf(pattern, spec)
          if (star === null) continue
          for (const target of targetsOf(imports[pattern])) {
            const path = source(folder, target.replaceAll('*', star))
            if (path) return path
          }
        }
      }
    }
    const parts = spec.split('/')
    const name = parts.slice(0, spec.startsWith('@') ? 2 : 1).join('/')
    if (byName.has(name)) return inPackage(byName.get(name), spec.slice(name.length + 1))
    // Aliases that frameworks and templates set by themselves.
    const alias = /^(?:@|~|~~|@@|\$lib|src|app)(?=\/|$)/.exec(spec)?.[0]
    if (alias) {
      const rest = spec.slice(alias.length + 1)
      const heads = alias === '$lib' ? ['src/lib'] : alias === 'src' || alias === 'app' ? [alias] : ['src', 'app', '']
      for (const folder of above(from).filter((one) => manifests.has(one) || one === '.')) {
        for (const head of heads) {
          const path = file(join(folder, head, rest))
          if (path) return path
        }
      }
    }
    if (above(from).some((folder) => { const json = manifests.get(folder) ?? {}; return [json.dependencies, json.devDependencies, json.peerDependencies, json.optionalDependencies].some((list) => list && Object.hasOwn(list, name)) })) return undefined
    return /^[@~$#]/.test(spec) || parts.length > 1 ? byEnding(from, spec) : undefined
  }
  const resolve = (from, spec) => {
    const clean = spec.replace(/[?!].*$/s, '').replace(/(?<=.)#.*$/s, '')
    if (!clean) return undefined
    const key = `${dirname(from)}\n${clean}`
    if (!cache.has(key)) cache.set(key, find(from, clean))
    return cache.get(key)
  }
  /** The files a pattern means. `sure`: false when it was made at run time and names no folder or file: these are then the ones it could mean, or none when that is any file. */
  const list = [...files]
  const expand = (from, pattern, open) => {
    const clean = pattern.replace(/\?.*$/s, '')
    let base
    if (/^\.{1,2}\//.test(clean)) base = join(dirname(from), clean)
    else if (clean.startsWith('/')) base = join(packageOf(from), clean)
    else {
      const star = clean.indexOf('*')
      const folder = clean.slice(0, clean.lastIndexOf('/', star))
      const rule = rulesOf(from).find((one) => one.pattern && starOf(one.pattern, `${folder}/x`) !== null)
      if (rule) base = rule.targets[0].replaceAll('*', starOf(rule.pattern, `${folder}/x`)).replace(/x$/, '') + clean.slice(folder.length + 1)
      else base = `**/${clean.replace(/^[@~$#][^/]*\//, '')}`
    }
    if (base.startsWith('..')) return { paths: [], sure: true }
    // „./*.js” and „../*.js” name a folder; „../*/*.js” could be any folder there.
    const rest = clean.replace(/^(?:\.\.?\/)+/, '')
    const said = /^(?:\.\/)*\.\.\//.test(clean) ? rest : base
    const sure = !open || (rest !== clean && !rest.includes('/')) || /[\p{L}\p{N}]/u.test(said.replace(/\.\w+$/, ''))
    if (!sure && base.startsWith('**')) return { paths: [], sure }
    const literal = base.slice(0, base.indexOf('*') < 0 ? base.length : base.indexOf('*'))
    // As in an import, x.js can stand for x.ts; a glob means only what it says.
    const ending = open ? /\.[mc]?jsx?$/.exec(base)?.[0] : undefined
    const matches = [base, ...(COMPILED[ending] ?? []).map((other) => base.slice(0, -ending.length) + other)].map((one) => matcher(one))
    const bare = matcher(`${base}.x`)
    return { paths: list.filter((path) => path.startsWith(literal) && (matches.some((match) => match(path)) || bare(path.replace(SOURCE, '.x')))), sure }
  }
  return { resolve, expand, packageOf, manifests, source, all }
}

/** Groups of files that need each other in a circle, the largest first (Tarjan, without recursion). */
export function cycles(graph) {
  const order = new Map()
  const low = new Map()
  const stack = []
  const open = new Set()
  const found = []
  const enter = (node) => {
    order.set(node, order.size)
    low.set(node, order.get(node))
    stack.push(node)
    open.add(node)
    return [node, (graph.get(node) ?? new Set())[Symbol.iterator]()]
  }
  for (const root of graph.keys()) {
    if (order.has(root)) continue
    const work = [enter(root)]
    while (work.length) {
      const [node, targets] = work.at(-1)
      const next = targets.next()
      if (!next.done) {
        if (!order.has(next.value)) work.push(enter(next.value))
        else if (open.has(next.value)) low.set(node, Math.min(low.get(node), order.get(next.value)))
        continue
      }
      work.pop()
      if (work.length) low.set(work.at(-1)[0], Math.min(low.get(work.at(-1)[0]), low.get(node)))
      if (low.get(node) !== order.get(node)) continue
      const group = []
      for (let member; member !== node;) {
        member = stack.pop()
        open.delete(member)
        group.push(member)
      }
      if (group.length > 1) found.push(group.sort())
    }
  }
  return found.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : 1))
}

/** Every file reached from `start`, itself included. */
export function reach(start, graph) {
  const all = new Set(start)
  for (const path of all) for (const target of graph.get(path) ?? []) all.add(target)
  return all
}

/**
 * Whether a name is only a type in the file it comes from, also when that file passes it on. With `enums` they count as types:
 * many builds put their values in place, so such an import is no safe proof of a circle.
 */
function typeFinder(byPath, passed) {
  const known = new Map()
  const declared = (path) => {
    if (!known.has(path)) {
      const code = byPath.get(path)?.code ?? ''
      const names = (pattern) => new Set([...code.matchAll(pattern)].map((match) => match[1]))
      known.set(path, {
        types: names(/\b(?:type|interface)\s+([\w$]+)/g),
        values: names(/\b(?:const|let|var|function\*?|class|namespace)\s+(?!enum\b)([\w$]+)/g),
        enums: names(/\benum\s+([\w$]+)/g),
        exportedTypes: new Set([...code.matchAll(/\bexport\s+type\s*\{([^{}]*)\}/g)].flatMap((match) => match[1].split(',').map((name) => name.trim().split(/\s+as\s+/).pop()))),
      })
    }
    return known.get(path)
  }
  const isType = (path, name, enums, depth = 0) => {
    if (depth > 8 || !byPath.has(path)) return false
    const { types, values, enums: numbered, exportedTypes } = declared(path)
    if (exportedTypes.has(name)) return true
    if (values.has(name)) return false
    if (numbered.has(name)) return enums
    if (types.has(name)) return true
    return (passed.get(path) ?? []).some(({ target, item }) => {
      if (item.names) {
        const pair = item.names.find(([, here]) => here === name)
        return pair ? item.type || isType(target, pair[0], enums, depth + 1) : false
      }
      return item.others === '*' && isType(target, name, enums, depth + 1)
    })
  }
  return isType
}

/**
 * In TypeScript an import whose names stand only where types stand is dropped by the compiler. `locals`: name → where its import is.
 * Returns the names that stand anywhere else. One pass over the code for all of them.
 */
function usedAsValues(code, locals) {
  const used = new Set()
  for (const { 0: word, index: at } of code.matchAll(/[\w$\u0080-\uffff]+/g)) {
    const own = locals.get(word)
    if (!own || used.has(word) || (at >= own.from && at < own.to)) continue
    const before = code.slice(Math.max(0, at - 40), at).trimEnd()
    if (!/(?:[\w$)\]?]\s*:|[\w$]<|[^|]\||[^&]&|\b(?:as|implements|satisfies|is|keyof|typeof)|\btype\s+[\w$]+\s*=)$/.test(before) || /\?[^:?]*:$/.test(before.replace(/\?:$/, ''))) used.add(word)
    if (used.size === locals.size) break
  }
  return used
}

/** The addresses of a file whose place in the folders is its address (Next.js, Remix, SvelteKit, Nuxt, Astro, Expo). */
export function addressOf(path) {
  const parts = path.replace(SOURCE, '').split('/')
  const at = parts.findIndex((part, i) => /^(?:app|pages|routes)$/.test(part) && i < parts.length - 1)
  if (at < 0) return null
  const last = parts.at(-1)
  let rest = parts.slice(at + 1)
  if (parts[at] === 'app' && /^routes$/.test(rest[0]) && rest.length > 1) rest = rest.slice(1)
  if (/^(?:page|route|index|\+page(?:\.server)?|\+server|_index)$/.test(last)) rest = rest.slice(0, -1)
  else if (/^(?:layout|template|loading|error|not-found|_layout|_app|_document|\+layout(?:\.server)?|\+error|\+page|_\w+)$/.test(last)) return null
  else if (parts[at] === 'app' && parts[at + 1] !== 'routes') return null
  return rest.flatMap((part) => (parts[at] === 'routes' || parts[at + 1] === 'routes' ? part.replace(/\+$/, '').split(/[.](?![^[]*\])/) : [part]))
    .filter((part) => part && part !== 'index' && part !== '_index' && !/^\(.*\)$|^_|^@/.test(part))
    .map((part) => (/^\[|^\$/.test(part) ? ':' : part))
}

const ROUTE = /\.(?:get|post|put|patch|delete|all|route|use|options|head)\(\s*(?=['"`])/g

/** Files whose addresses a test calls: the tests start the program, so no import shows it. */
function calledByAddress(sources) {
  const calls = new Map()
  for (const { role, text } of sources) {
    if (role !== 'test') continue
    for (const match of text.matchAll(/(['"`])(?:https?:\/\/[^/'"`\s]{1,100}|\$\{[^{}'"`\n]{1,100}\})?(\/[^'"`\s?#\\]{0,300})/g)) {
      const parts = match[2].replace(/\$\{[^{}]*\}?/g, '~').split('/').filter(Boolean)
      if (!calls.has(parts.length)) calls.set(parts.length, new Map())
      calls.get(parts.length).set(parts.join('/'), parts)
    }
  }
  if (!calls.size) return []
  const fits = (route, call) => route.every((part, i) => {
    const said = call[call.length - route.length + i]
    return part === said || part.startsWith(':') || said.startsWith('~')
  })
  const called = (route, whole) => {
    if (!route.length) return whole && calls.has(0)
    if (!route.some((part) => !part.startsWith(':'))) return false
    for (const [length, list] of calls) {
      if (length < route.length || (whole && length > route.length + 1)) continue
      for (const call of list.values()) if (fits(route, call)) return true
    }
    return false
  }
  return sources.filter((file) => {
    if (file.role !== 'code') return false
    const address = addressOf(file.path)
    if (address && called(address, true)) return true
    const seen = new Set()
    for (const match of file.code.matchAll(ROUTE)) {
      const at = match.index + match[0].length
      const end = file.code.indexOf(file.code[at], at + 1)
      const route = file.text.slice(at + 1, end)
      if (end < 0 || end - at > 300 || seen.has(route) || !/^[/\w:]/.test(route) || route.includes('*')) continue
      seen.add(route)
      if (called(route.replace(/\$\{[^{}]*\}/g, ':').split('/').filter(Boolean).map((part) => (part.startsWith('{') ? ':' : part)), false)) return true
    }
    return false
  }).map((file) => file.path)
}

/** Files a test reads or starts by their path: no import shows those either. */
function openedByTests({ sources, paths, read }, files, resolve) {
  const ends = new Map()
  for (const path of files) {
    const parts = path.split('/')
    // Endings with a folder in them: a bare file name is too easy to match by accident.
    for (let i = 0; i < parts.length - 1; i++) {
      const end = parts.slice(i).join('/')
      ends.set(end, ends.has(end) ? null : path)
    }
  }
  const opened = new Set()
  for (const { path, role, text } of sources) {
    if (role !== 'test' || !/['"](?:node:)?(?:fs|fs\/promises|child_process|worker_threads)['"]|\bexeca?\b|\bspawn|\bfork\b/.test(text)) continue
    // join(root, 'scripts', 'x.mjs') is one path.
    const joined = text.replace(/(['"])\s{0,10},\s{0,10}\1/g, '/')
    for (const [spec] of joined.matchAll(/(?<![\w@./-])[\w@.-]+(?:\/[\w@.-]+)*\.[mc]?[jt]sx?\b/g)) {
      const target = resolve(path, spec.startsWith('.') ? spec : `./${spec}`) ?? ends.get(spec.replace(/^(?:\.{1,2}\/)+/, ''))
      if (target && target !== path) opened.add(target)
    }
    // A page without a build: the test reads it, then every script that it names.
    for (const [spec] of joined.matchAll(/(?<![\w@./-])[\w@.-]+(?:\/[\w@.-]+)*\.html?\b/g)) {
      const end = spec.replace(/^(?:\.{1,2}\/)+/, '')
      const pages = paths.filter((one) => one === end || one.endsWith(`/${end}`))
      if (pages.length !== 1) continue
      for (const [, src] of (read(pages[0]) ?? '').matchAll(/<script\b[^>]{0,300}?\ssrc=["']([^"'?#]+)/gi)) {
        const target = src.startsWith('/') ? ends.get(src.slice(1)) : join(dirname(pages[0]), src)
        if (files.has(target)) opened.add(target)
      }
    }
  }
  return opened
}

/**
 * The graph of a scan. `loads`: what a file surely needs as soon as it runs; `mayLoad`: also imports that the compiler perhaps drops; `runs`: with later imports;
 * `mentions`: with types too. `tested`: called by a test directly; `run`: loaded while the tests run.
 */
export function analyse(scanned) {
  const { sources, paths, read } = scanned
  const files = new Set(sources.map((source) => source.path))
  const { resolve, expand, packageOf, manifests, source } = resolver(files, paths, read)
  const byPath = new Map()
  for (const file of sources) {
    file.code = mask(file.text)
    byPath.set(file.path, file)
  }
  // React Native takes x.ios.tsx or x.web.tsx where the code says ./x.
  const platforms = new Map()
  for (const path of files) {
    const plain = path.replace(/\.(?:ios|android|native|web|macos|windows)(?=\.[a-z]+$)/, '')
    if (plain === path) continue
    const main = files.has(plain) ? plain : resolve('.', `./${plain.replace(/\.[a-z]+$/, '')}`)
    if (main && main !== path) platforms.set(main, [...(platforms.get(main) ?? []), path])
  }
  const parsed = new Map()
  const passed = new Map()
  const readers = new Set()
  /** What a name made at run time could load: too little to call it tested, enough not to call it unused. */
  const perhaps = new Set()
  for (const file of sources) {
    const { found, dynamic } = importsOf(file.text, file.code, file.raw)
    // `../${name}` can hold a folder too: what this file mentions counts, however sure the pattern is.
    if (dynamic || found.some((item) => item.open)) readers.add(file.path)
    const items = found.flatMap((item) => {
      const { paths: targets, sure } = item.kind === 'glob' ? expand(file.path, item.spec, item.open) : { paths: [resolve(file.path, item.spec)], sure: true }
      if (!sure) {
        for (const path of targets) if (path !== file.path) perhaps.add(path)
        return []
      }
      return targets.filter((target) => target && target !== file.path).flatMap((target) => [{ target, item }, ...(platforms.get(target) ?? []).filter((other) => other !== file.path).map((other) => ({ target: other, item: { ...item, kind: 'lazy' } }))])
    })
    parsed.set(file.path, items)
    passed.set(file.path, items.filter(({ item }) => item.kind === 'export'))
  }
  const isType = typeFinder(byPath, passed)
  const loads = new Map()
  const mayLoad = new Map()
  const runs = new Map()
  const mentions = new Map()
  const exportsOn = new Map()
  for (const file of sources) {
    const typescript = /\.[mc]?tsx?$/.test(file.path)
    const localsOf = (item) => [...(item.names ?? []).map(([, here]) => here), ...(item.others ? [item.others.replace(/^.*\*as/, '')] : [])]
    const used = typescript ? usedAsValues(file.code, new Map(parsed.get(file.path).flatMap(({ item }) => (item.kind === 'static' && item.from !== undefined ? localsOf(item).map((local) => [local, item]) : [])))) : null
    const sets = [loads, runs, mentions, exportsOn, mayLoad].map((map) => map.set(file.path, new Set()).get(file.path))
    for (const { target, item } of parsed.get(file.path)) {
      sets[2].add(target)
      const real = item.names?.filter(([there]) => !isType(target, there, false))
      if (item.type || (item.names?.length && !real.length && !item.others)) continue
      sets[1].add(target)
      if (item.kind === 'export') sets[3].add(target)
      if (item.kind !== 'static' && item.kind !== 'export') continue
      sets[4].add(target)
      const sure = real?.filter(([there]) => !isType(target, there, true))
      if (item.names?.length && !sure.length && !item.others) continue
      const locals = localsOf({ ...item, names: sure })
      if (typescript && item.from !== undefined && item.kind === 'static' && locals.length && !locals.some((local) => used.has(local))) continue
      sets[0].add(target)
    }
  }
  const direct = new Set()
  for (const { path, role } of sources) if (role === 'test') for (const target of runs.get(path)) direct.add(target)
  // A test without imports finds its code in the page or the build. Its name says which: cart.test.js is about cart.js.
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1).replace(SOURCE, '')
  const named = new Map()
  for (const { path, role } of sources) if (role === 'code' && !named.get(nameOf(path))?.push(path)) named.set(nameOf(path), [path])
  for (const { path, role } of sources) {
    if (role !== 'test' || mentions.get(path).size) continue
    const same = named.get(nameOf(path).replace(/[._-](?:test|spec|e2e|cy)$/, '')) ?? []
    if (same.length === 1) direct.add(same[0])
  }
  const byAddress = calledByAddress(sources)
  for (const path of byAddress) direct.add(path)
  // A page that a test opens is shown inside the layouts of the folders above it.
  for (const { path } of sources) {
    if (/(?:^|\/)(?:\+?_?layout(?:\.server)?|_app|root|template)\.[a-z]+$/.test(path) && byAddress.some((one) => one.startsWith(`${dirname(path)}/`))) direct.add(path)
  }
  for (const path of openedByTests(scanned, files, resolve)) direct.add(path)
  // Tests from outside (a browser, a phone, a container) start the whole program.
  // How far they get is not visible: every program counts, and every page whose name a test mentions, with all they load.
  const started = new Set()
  if (paths.some((path) => /(?:^|\/)(?:_*e2e_*|[\w-]*e2e[\w-]*|cypress|playwright|maestro|\.maestro)\/|(?:^|\/)(?:playwright|cypress|wdio|detox)[\w.-]*\.[a-z]+$/i.test(path))) {
    const imported = new Set([...runs.values()].flatMap((targets) => [...targets]))
    const words = new Set(sources.filter(({ role }) => role === 'test').flatMap(({ text }) => text.match(/[\w-]+/g) ?? []))
    for (const { path, role } of sources) {
      const home = packageOf(path)
      const main = /^(?:src\/)?(?:main|index|app|server)(?:\.\w+)?\.[a-z]+$/i.test(home === '.' ? path : path.slice(home.length + 1))
      if (role !== 'code' || (imported.has(path) && !main)) continue
      const address = addressOf(path)
      const page = address?.filter((part) => part !== ':').pop()
      if (address ? !page || words.has(page) : !/(?:^|\/)(?:scripts?|tools?)\//.test(path)) started.add(path)
    }
  }
  const run = reach([...started, ...direct], runs)
  return { byPath, loads, mayLoad, runs, mentions, passesOn: exportsOn, readers, perhaps, tested: reach(direct, exportsOn), run, packageOf, manifests, source, resolve }
}
