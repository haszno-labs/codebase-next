// What to improve next, with the places to start at. Pure functions of what scan.mjs and insight.mjs hand over.
// A wrong suggestion is worse than none, so each rule leaves out what it is unsure of.
import { cycles } from './insight.mjs'
import { matcher, SOURCE } from './scan.mjs'

const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
/** The words of a path: src/orders/refundOrder.ts → src, orders, refund, order, ts. */
const words = (path) => path.split(/[^\p{L}\p{N}]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/u).map((word) => word.toLowerCase())
// Not „order” or „credits”: too often they are the order of a list and the names under a film.
const MONEY = /^(pay|payments?|payouts?|payroll|paywall|carts?|baskets?|prices?|pricing|refunds?|invoic(es?|ing)|billing|tax(es)?|vat|discounts?|coupons?|money)$/
const LOGIN = /^(auth|oauth2?|authentication|login|logout|signin|signup|password|passkeys?)$/
// Alone these are as often a GraphQL subscription, a git checkout or the session of an editor: they count beside a word that is sure.
const PERHAPS = /^(subscriptions?|checkouts?|sessions?|charges?|purchases?|donations?)$/
const PROVIDER = /^(stripe|paypal|braintree|adyen|klarna|mollie)$/
function aboutOf(path) {
  const all = words(path)
  const has = (pattern) => all.some((word) => pattern.test(word))
  if (has(MONEY) || (has(PERHAPS) && has(PROVIDER))) return 'money'
  return has(LOGIN) ? 'login' : 'busy'
}

const lineCache = new WeakMap()
function linesOf(file) {
  return lineCache.get(file) ?? lineCache.set(file, file.text.split('\n')).get(file)
}

/** A schema, a table of texts or of metadata: hardly any line decides or does anything. */
function isList(file) {
  const rows = linesOf(file).filter((row) => row.trim())
  return rows.filter((row) => LOGIC.test(row)).length < rows.length * 0.06
}

/** Types and re-exports only: nothing in it can be run. */
const isTypesOnly = (file) => !/^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|enum)\b|^[ \t]*[\w$]+(?:\.[\w$]+)*\(|^(?:export\s+default|module\.exports)\b/m.test(file.code)

/** Texts per language: lists, not logic, and alike on purpose. */
const isTexts = (path) => /(?:^|\/)(?:i18n|locales?|translations?|langs?|languages?|messages)\//i.test(path)

/** Tools around the program, not the program: scripts, configs, migrations, seeds. */
const isTool = (path) => /(?:^|\/)(?:scripts?|tools?|tooling|bin|migrations?|seeds?|seeders?|config|configs|mocks?|checks?)\/|(?:^|\/)[\w-]*(?:config|mock|seed)s?\.|\.config\.|(?:^|\/)(?:gulpfile|gruntfile|build|release|publish)\.[a-z]+$/i.test(path)

/** Pictures drawn in code: a test would only repeat the drawing. */
function isDrawing(file) {
  if (words(file.path).some((word) => /^(visuals?|scenes?|illustrations?|icons?|art|drawings?)$/.test(word))) return true
  return (file.text.match(/<(path|circle|rect|ellipse|polygon|line|g)\b/g)?.length ?? 0) > linesOf(file).length * 0.15
}

// A mistake in these costs money or lets somebody in: the same risk counts three times. Not more, or a page that hardly
// ever changes pushes out the long file everybody edits.
const weightOf = (idea) => (idea.about === 'money' || idea.about === 'login' ? 3 : 1)
// About 100 lines changed 15 times. Below that a test helps less than anything else on the list.
const WORTH = 1500

/** Folder that stands for one part of the product: apps/web/src/pages/cart, src/orders, packages/ui. */
function partOf(path, packageOf) {
  const home = packageOf(path)
  const dirs = path.slice(home === '.' ? 0 : home.length + 1).split('/').slice(0, -1)
  const deep = /^(?:src|app|lib|source|server|client)$/.test(dirs[0]) ? (/^(?:pages|components|modules|features|routes|app|lib|server|client)$/.test(dirs[1] ?? '') ? 3 : 2) : 1
  return [...(home === '.' ? [] : [home]), ...dirs.slice(0, deep)].join('/') || '/'
}

/** Up to 4 untested files of one part, the riskiest (changes × size) first. */
function testIdeas({ code, run, changes, touched, longFile, packageOf }) {
  const groups = new Map()
  for (const file of code) {
    const { path, lines } = file
    const risk = (changes.get(path) ?? 0) * lines
    if (run.has(path) || !risk || lines < 40 || isTool(path) || isTexts(path)) continue
    if (isTypesOnly(file) || /metadata|(?:^|[/.-])(?:texts?|copy|constants?|types?|schema)\.[a-z]+$/i.test(path) || isList(file) || isDrawing(file)) continue
    const key = `${aboutOf(path)}:${partOf(path, packageOf)}`
    if (!groups.get(key)?.push({ path, lines, risk })) groups.set(key, [{ path, lines, risk }])
  }
  return [...groups].map(([key, rows]) => {
    const [about, part] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
    const files = rows.sort((a, b) => b.risk - a.risk || byPath(a.path, b.path)).slice(0, 4)
    return { about, part, files, score: files.reduce((sum, file) => sum + file.risk, 0) * weightOf({ about }) }
  }).filter((idea) => idea.score >= WORTH).sort((a, b) => b.score - a.score || byPath(a.part, b.part))
    .map(({ about, part, files: rows }) => {
      const files = rows.map(({ path, lines }) => ({ path, lines, changes: changes.get(path) }))
      const lines = files.reduce((sum, file) => sum + file.lines, 0)
      return {
        id: `test:${about}:${part}`, kind: 'test', touched: touched(files.map((file) => file.path)), about, part, files,
        effort: files.length === 1 && lines <= 200 ? 'small' : lines <= longFile ? 'medium' : 'large',
      }
    })
}

const DECLARES = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|namespace|(?:abstract\s+)?class)\s+([\w$]+)/
const ASSIGNS = /^[\w$.]+\.([\w$]+)\s*=\s*(?:async\s+)?(?:function\b|\()/
/** In a class or an object: name(…) {, name: …, name = …, 'a name': … Each optional part brings its own spaces, or a wide gap takes minutes. */
const MEMBER = /^(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*(?:\*\s*)?(#?[\w$]+|'[^']*'|"[^"]*")(?:\s*[?!])?(?:\s*<[^()\n]{0,200}>)?\s*[(:=]/
/** Members that only hold values, or that cannot stand elsewhere: a framework calls them by their name. */
const FIXED = /^(?:constructor|super|data|state|props|render|before(?:Create|Mount|Update|Unmount|Destroy)|created|mounted|updated|unmounted|destroyed|(?:de)?activated|(?:UNSAFE_)?component(?:Will|Did)\w+|shouldComponentUpdate|get(?:DerivedState|SnapshotBefore)\w+)$/

/** What stands between the lines after `opener`: the members of a class or an object, statements, or the parts of an expression. */
function insideOf(opener) {
  if (/(?:^|[\s(=])class\b(?!\s*[:=(.,])/.test(opener)) return 'members'
  if (!opener.endsWith('{')) return 'parts'
  return /(?:[([,:?=|&]|\b(?:default|return))\s*\{$/.test(opener) && !/^(?:case\b|default\s*:)/.test(opener) ? 'members' : 'statements'
}

/**
 * The largest functions, classes and constants: where a split can start. Never what the file is there for (more than half of it,
 * or the one with its name): the pieces inside are looked at instead.
 */
function blocksOf(file) {
  const own = file.path.slice(file.path.lastIndexOf('/') + 1).replace(SOURCE, '').split('.').pop()
  const rows = linesOf(file)
  const code = file.code.split('\n')
  const blocks = []
  const look = (from, to, kind, depth) => {
    // How deep the pieces stand: the least of all lines.
    let indent = null
    for (let i = from; i < to; i++) {
      const space = /^[ \t]*(?=[\w$#@*('"])/.exec(code[i])?.[0]
      if (space !== undefined && (indent === null || space.length < indent.length)) indent = space
    }
    if (indent === null || depth > 12) return
    const at = (i) => (code[i].startsWith(indent) ? code[i].slice(indent.length).trimEnd() : '')
    for (let i = from; i < to; i++) {
      const first = at(i)
      if (!/^[\w$#*('"]/.test(first)) continue
      // It goes on over deeper lines, and over a closing line that opens something new: „}) {”.
      const openers = [i]
      let end = i
      for (let next = i + 1; next < to; next++) {
        const row = at(next)
        if (!row) continue
        if (/^\s/.test(row)) { end = next; continue }
        if (!/^[)\]}>{]/.test(row)) break
        end = next
        openers.push(next)
        if (!/(?:[([{,:?]|=>|[&|=])$/.test(row)) break
      }
      const lines = end - i + 1
      const within = () => openers.forEach((start, n) => {
        const row = at(start)
        look(start + 1, openers[n + 1] ?? end + 1, insideOf(row === '{' && n ? `${at(openers[n - 1])} {` : row), depth + 1)
      })
      const start = i
      i = end
      if (lines < 25) continue
      if (lines > file.lines / 2) { within(); continue }
      if (kind === 'members') {
        const name = MEMBER.exec(first)?.[1]
        // actions: { … } and the like only group what is worth moving.
        if (/[:=]\s*\{$/.test(first) || name === 'setup') within()
        else if (name && !FIXED.test(name) && code.slice(start, end + 1).some((row) => LOGIC.test(row))) blocks.push({ name: /^['"]/.test(name) ? rows[start].slice(rows[start].search(/['"]/) + 1).slice(0, name.length - 2) : name, line: start + 1, lines })
      } else if (kind === 'statements') {
        let name = (DECLARES.exec(first) ?? ASSIGNS.exec(first))?.[1]
        // router.post('/orders', …): the address is its name.
        if (!name && /^[\w$.]+\(\s*(?:['"`]|$)/.test(first)) name = /^\s*(?:[\w$.]+\(\s*)?(['"`])([^'"`]{1,80})\1/.exec(first.endsWith('(') ? rows[start + 1] ?? '' : rows[start])?.[2]
        if (name === own) within()
        else if (name) blocks.push({ name, line: start + 1, lines })
        else if (!depth && /^(?:export\s+default|module\.exports)\b/.test(first)) within()
      }
    }
  }
  look(0, rows.length, 'statements', 0)
  return blocks.sort((a, b) => b.lines - a.lines || a.line - b.line).slice(0, 4)
}

function splitIdeas({ code, changes, longFile }) {
  return code.filter((file) => file.lines > longFile && changes.get(file.path) >= 3 && !isTexts(file.path) && !isList(file))
    .sort((a, b) => b.lines * changes.get(b.path) - a.lines * changes.get(a.path) || byPath(a.path, b.path))
    .flatMap((file) => {
      const blocks = blocksOf(file)
      // Without blocks that make a difference there is no place to start at.
      if (blocks.reduce((sum, block) => sum + block.lines, 0) < file.lines / 8) return []
      const { path, lines } = file
      return [{ id: `split:${path}`, kind: 'split', touched: changes.get(path), effort: lines > 1500 ? 'large' : 'medium', file: { path, lines, changes: changes.get(path) }, blocks }]
    })
}

// Steps from file to file that the search in all circles together may take: about a second.
const STEPS = 10_000_000

/** For a circle of more than 3 files: the up to 2 imports whose removal shrinks it most. */
function cycleIdeas({ loads, mayLoad, passesOn, circles, touched, notes }) {
  // The same circle with the imports that the compiler perhaps keeps: an import must hold both together.
  const wide = new Map(cycles(mayLoad).flatMap((group) => group.map((path) => [path, group])))
  const within = (graph, group) => {
    const inside = new Set(group)
    return new Map(group.map((from) => [from, new Set([...graph.get(from)].filter((to) => inside.has(to)).sort(byPath))]))
  }
  const budget = { steps: STEPS }
  const largest = (graph) => cycles(graph)[0]?.length ?? 1
  return circles.filter((circle) => circle.length > 3).slice(0, 3).flatMap((circle) => {
    const sure = within(loads, circle)
    const inner = within(mayLoad, wide.get(circle[0]))
    const cut = []
    const { length: size } = wide.get(circle[0])
    let left = size
    while (cut.length < 2 && left > 1) {
      const group = cycles(inner)[0]
      if (!group) break
      const holding = holdingEdges(group, inner, budget)
      // Each of them is tried with a walk through the whole circle.
      budget.steps -= holding.length * group.reduce((sum, path) => sum + 1 + inner.get(path).size, 0)
      if (budget.steps < 0) {
        notes.push(`A circle of ${size} files that import each other is too large to look for the import that holds it together.`)
        break
      }
      let best = null
      for (const [from, to] of holding) {
        // What an index file passes on is its purpose: it is no import to remove.
        if (passesOn.get(from)?.has(to) || !sure.get(from)?.has(to)) continue
        inner.get(from).delete(to)
        const rest = largest(inner)
        inner.get(from).add(to)
        if (!best || rest < best.size) best = { from, to, size: rest }
      }
      // In a tightly knit circle one import alone may change next to nothing: then there is no advice to give.
      if (!best || best.size > group.length * 0.8) break
      sure.get(best.from).delete(best.to)
      if (largest(sure) > circle.length * 0.8) break
      inner.get(best.from).delete(best.to)
      cut.push({ from: best.from, to: best.to })
      left = best.size
    }
    return cut.length ? [{ id: `cycle:${circle[0]}`, kind: 'cycle', touched: touched(circle), effort: cut.length === 1 ? 'small' : 'medium', size, left, cut }] : []
  })
}

/** The imports without which the group is no longer one circle: only those on a path tree to or from one file can be. Stops when `budget.steps` are used up. */
function holdingEdges(group, graph, budget) {
  const inside = new Set(group)
  const back = new Map(group.map((path) => [path, new Set()]))
  for (const from of group) for (const to of graph.get(from)) back.get(to)?.add(from)
  const tree = (next, turn) => {
    const seen = new Set([group[0]])
    const edges = []
    for (const at of seen) for (const to of next.get(at)) if (inside.has(to) && !seen.has(to)) { seen.add(to); edges.push(turn ? [to, at] : [at, to]) }
    return edges
  }
  const unique = new Map([...tree(graph, false), ...tree(back, true)].map((edge) => [edge.join('\n'), edge]))
  return [...unique.values()].filter(([from, to]) => {
    const seen = new Set([from])
    for (const at of seen) {
      budget.steps -= graph.get(at).size
      if (budget.steps < 0) return false
      for (const next of graph.get(at)) {
        if (at === from && next === to) continue
        if (next === to) return false
        if (inside.has(next)) seen.add(next)
      }
    }
    return true
  })
}

const SAME = 40

/** Two versions kept side by side (v1/ and v2/, legacy/, two themes of one component) are alike on purpose. */
function areVariants(a, b) {
  const [left, right] = [a.split('/'), b.split('/')]
  if (/(?:^|[/._-])(?:v\d+|legacy|old|deprecated|classic|next|compat)(?=[/._-])/i.test(a) !== /(?:^|[/._-])(?:v\d+|legacy|old|deprecated|classic|next|compat)(?=[/._-])/i.test(b)) return true
  const version = (parts) => parts.join('/').match(/(?:^|[/._-])v\d+(?=[/._-])/gi)?.join() ?? ''
  if (version(left) !== version(right)) return true
  return left.at(-1) === right.at(-1) && left.length === right.length && left.filter((part, i) => part !== right[i]).length === 1 && left.length > 3
}

const LOGIC = /\b(?:if|for|while|switch|return|await|catch|throw)\b|=>|\bfunction\b| \? /

/** The lines that carry the code, trimmed, with where they were. */
function codeLines(file) {
  const out = []
  let comment = false
  let importing = false
  linesOf(file).forEach((row, i) => {
    const text = row.trim()
    if (comment) { comment = !text.includes('*/'); return }
    if (importing) { importing = !/['"];?$/.test(text); return }
    if (text.startsWith('/*')) { comment = !text.includes('*/'); return }
    if (!text || text.startsWith('//')) return
    if (/^(import\b(?!\()|export\s+(type\s+)?[{*])/.test(text)) { importing = /^(import|export)[^'"]*\{[^}]*$/.test(text); return }
    out.push({ text, line: i + 1 })
  })
  return out
}

/** 40 or more equal lines in two files of the same package: between packages that cannot import each other a copy is deliberate. */
function sameIdeas({ code, touched, packageOf }) {
  const numbers = new Map()
  const rows = code.filter((file) => file.lines >= SAME && !isTexts(file.path) && !/(?:^|\/)(?:public|static|migrations?|examples?|templates?|demos?)\//.test(file.path))
    .sort((a, b) => byPath(a.path, b.path))
    .map((file) => {
      const kept = codeLines(file)
      const ids = kept.map(({ text }) => numbers.get(text) ?? numbers.set(text, numbers.size).get(text))
      return { path: file.path, place: packageOf(file.path), kept, ids }
    })
  // One table for each package: the hash of 40 lines → where it was first, as one number. There can be millions, so no objects.
  const tables = new Map()
  const found = new Map()
  for (const [index, row] of rows.entries()) {
    const windows = tables.get(row.place) ?? tables.set(row.place, new Map()).get(row.place)
    // For each other file, up to which line this one was compared with it, whatever came of it: no line is compared again and again.
    const compared = new Map()
    // A rolling hash of each 40 lines; equal windows are then compared line by line.
    let hash = 0
    let drop = 1
    for (let i = 0; i < SAME - 1; i++) drop = Math.imul(drop, 31)
    for (let i = 0; i < row.ids.length; i++) {
      if (i >= SAME) hash = (hash - Math.imul(row.ids[i - SAME], drop)) | 0
      hash = (Math.imul(hash, 31) + row.ids[i]) | 0
      const start = i - SAME + 1
      if (start < 0) continue
      const first = windows.get(hash)
      if (first === undefined) { windows.set(hash, index * 2 ** 24 + start); continue }
      const other = rows[Math.floor(first / 2 ** 24)]
      const begin = first % 2 ** 24
      if (other === row) continue
      if (!compared.has(other)) compared.set(other, areVariants(other.path, row.path) ? Infinity : 0)
      if (start + SAME <= compared.get(other)) continue
      let from = 0
      while (from < SAME && row.ids[start + from] === other.ids[begin + from]) from++
      if (from < SAME) continue
      let length = SAME
      while (start + length < row.ids.length && begin + length < other.ids.length && row.ids[start + length] === other.ids[begin + length]) length++
      compared.set(other, start + length)
      // Lines of brackets alone repeat in any two long files.
      if (new Set(row.ids.slice(start, start + length)).size < 15) continue
      // Two tables of values are alike without being the same code.
      if (row.kept.slice(start, start + length).filter(({ text }) => LOGIC.test(text)).length < length * 0.08) continue
      const pair = `${other.path}+${row.path}`
      if (length > (found.get(pair)?.lines ?? 0)) {
        found.set(pair, { lines: length, places: [{ path: other.path, line: other.kept[begin].line }, { path: row.path, line: row.kept[start].line }] })
      }
    }
  }
  return [...found.values()].sort((a, b) => b.lines - a.lines || byPath(a.places[0].path, b.places[0].path))
    .map(({ lines, places }) => ({ id: `same:${places[0].path}+${places[1].path}`, kind: 'same', touched: touched(places.map(({ path }) => path)), effort: lines < 100 ? 'small' : lines < 300 ? 'medium' : 'large', lines, places }))
}

/**
 * Started or loaded from outside, so no file has to name them: servers, workers, functions, configs, and the folders that
 * frameworks read (Next.js, Remix, SvelteKit, Nuxt, Astro, Expo Router, Storybook, serverless functions, queues).
 */
const ENTRY = /(?:^|\/)(?:index|main|app|server|client|worker|cli|run|cron|sw|service-?worker|setup|start|bootstrap|preload|middleware|proxy|instrumentation[\w-]*|root|routes|page|layout|route|template|loading|error|global-error|not-found|default|forbidden|unauthorized|(?:apple-)?icon\d*|opengraph-image|twitter-image|sitemap|robots|manifest|entry[\w.-]*|hooks[\w.-]*|globals?|polyfills?|_\w+|\+[\w.-]+|\$[\w.-]+|\[[^/]*|\d[\w.-]*|[\w.-]*(?:config|rc|setup|worker|plugin|\.server|\.client|\.edge))\.[a-z]+$|(?:^|\/)(?:pages|api|routes|functions|lambdas?|handlers?|netlify|supabase|workers?|jobs?|crons?|tasks?|triggers?|commands?|events?|listeners?|subscribers?|plugins?|modules?|middlewares?|loaders?|migrations?|seeds?|entities|models|content|collections|blocks|schemas?|registry|public|static|assets|bin|scripts?|tools?|config|types|typings|\.[\w-]+)\//i

/** Files of these are found by their place, and named by tags that are put together from folder names. */
const BY_FOLDER = /^(?:nuxt|nuxt3|@nuxt\/.+|unplugin-auto-import|unplugin-vue-components|vite-plugin-pages|unplugin-vue-router|ember-source|ember-cli|gatsby|@redwoodjs\/.+|@angular\/core|@nestjs\/core|docusaurus|@docusaurus\/core|vitepress|vuepress|sanity|payload|@strapi\/strapi|moleculer|egg|umi|expo-router|quasar|adonis|@adonisjs\/core|sails|meteor.*)$/

const READS_FOLDER = /\b(?:readdir|readdirSync|opendir|opendirSync|glob|globSync|globby|fg|fg\.sync|fastGlob|walk|walkSync|walkdir|require\.context|import\.meta\.glob)\s*(?:<[^()\n]{0,100}>)?\(/

/** Configs whose globs name what to look at, not what to load. */
const ONLY_CHECKS = /(?:^|\/)(?:tailwind|postcss|eslint|oxlint|prettier|vitest|jest|biome|lint-staged|knip|stylelint|babel)[\w.-]*$/

/** Files of 40 lines or more that nothing loads and whose name appears in no other file. */
function unusedIdeas({ sources, code, mentions, readers, perhaps, packageOf, manifests, source, changes, others, leftOut }) {
  // One of the files that are not here may load it.
  if (leftOut) return []
  // What an import already shows needs no search.
  const imported = new Set([...mentions.values()].flatMap((targets) => [...targets]))
  const byFolder = new Map()
  // Where no file loads another, or no package.json says what this is, every file may be a program of its own.
  const ours = new Set(code.map((file) => file.path))
  const linked = new Set([...imported].filter((path) => ours.has(path)).map(packageOf))
  /** Everything in the package is found by its place, or other programs may load any file of it. */
  const isOpen = (home) => {
    if (!byFolder.has(home)) {
      const json = manifests.get(home) ?? {}
      const names = [json, manifests.get('.') ?? {}].flatMap((one) => [one.dependencies, one.devDependencies].flatMap((list) => Object.keys(list ?? {})))
      const published = json.private !== true && Boolean(json.name) && /[1-9]/.test(json.version ?? '') && !json.exports && Boolean(json.main ?? json.module ?? json.files ?? json.bin)
      byFolder.set(home, published || !manifests.has(home) || !linked.has(home) || names.some((name) => BY_FOLDER.test(name)))
    }
    return byFolder.get(home)
  }
  const started = new Set()
  const patterns = []
  const inHome = (home, glob) => {
    const matches = matcher(home === '.' ? glob : `${home}/${glob}`)
    return (path) => packageOf(path) === home && matches(path)
  }
  for (const [home, json] of manifests) {
    const strings = []
    const walk = (value, depth) => {
      if (typeof value === 'string') strings.push(value)
      else if (value && typeof value === 'object' && depth < 12) for (const one of Object.values(value)) walk(one, depth + 1)
    }
    for (const key of ['main', 'module', 'browser', 'types', 'source', 'bin', 'exports', 'imports', 'files']) walk(json[key], 0)
    for (const one of strings) {
      const path = source(home, one)
      if (path) started.add(path)
      // dist/*.js is made from src/*.ts: which folder that is, is not known, so the whole package is.
      if (one.includes('*') && !/\.(?:css|scss|json|md|d\.ts|map|svg)$/.test(one)) patterns.push(inHome(home, `${/^\.?\/?(?:dist|build|lib|out|esm|cjs)\//.test(one) ? '' : one.replace(/^\.\//, '').replace(/\*.*$/s, '')}**`))
    }
    for (const script of Object.values(json.scripts ?? {})) {
      if (typeof script !== 'string' || /\b(?:\w*lint|prettier|biome|format|tsc|vitest|jest|mocha|rimraf|rm|cpy|cp)\b/.test(script)) continue
      for (const word of script.split(/[\s"'=]+/)) {
        const folder = /^[\w./-]+(?=\*)/.exec(word)?.[0]
        if (folder?.includes('/', 1)) patterns.push(inHome(home, `${folder.replace(/^\.\//, '')}**`))
      }
    }
  }
  /** Folders whose files are read by a name made at run time: every folder that such a file mentions. */
  const readFolders = new Map()
  for (const file of sources) {
    if (!readers.has(file.path) && !READS_FOLDER.test(file.code) && (!/\.config\.[mc]?[jt]s$/.test(file.path) || ONLY_CHECKS.test(file.path))) continue
    const home = packageOf(file.path)
    const names = readFolders.get(home) ?? readFolders.set(home, new Set()).get(home)
    if (/\b(?:__dirname|import\.meta)\b|['"]\.\/?['"]/.test(file.text)) names.add(file.path.split('/').at(-2) ?? '')
    for (const [string] of file.text.matchAll(/(?<=(['"`]))[^'"`\n]{2,300}(?=\1)/g)) {
      // „a/b/**/*.ts” and „../a/b” read b; „a/b.ts” names a file, and an import does so too.
      const folder = string.replace(/[*{].*$/s, '').split('/').filter(Boolean).pop()
      if (folder && /^[\w@.()-]+$/.test(folder) && !SOURCE.test(folder)) names.add(folder)
    }
  }
  const isRead = (path) => {
    const home = packageOf(path)
    const folders = path.slice(home === '.' ? 0 : home.length + 1).split('/').slice(0, -1)
    return [home, '.'].some((one) => folders.some((name) => readFolders.get(one)?.has(name)))
  }
  /** Only of these is it known which files of app/ they start. */
  const readsApp = (path) => /(?:^|\/)app\//.test(path) && ![packageOf(path), '.'].some((home) => ['next', 'react-router', '@remix-run/react'].some((name) => Object.hasOwn(manifests.get(home)?.dependencies ?? {}, name)))
  const lonely = code.filter(({ path }) => !imported.has(path) && !perhaps.has(path) && !started.has(path))
  /** Several files of one folder that nothing imports: something loads that folder by a rule not known here. */
  const inFolder = new Map()
  const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1)
  const count = (map, path) => map.set(folderOf(path), (map.get(folderOf(path)) ?? 0) + 1)
  const siblings = new Map()
  for (const { path } of lonely) count(inFolder, path)
  for (const { path } of code) count(siblings, path)
  let left = lonely.flatMap((file) => {
    const { path } = file
    if (file.lines < 40 || ENTRY.test(path) || readsApp(path) || isTexts(path) || isTool(path) || file.raw.startsWith('#!')) return []
    // A program that nothing is taken from is started by hand.
    if (!/\bexport\b|\bexports\b/.test(file.code) && !/\.(?:vue|svelte|astro)$/.test(path)) return []
    if ((inFolder.get(folderOf(path)) > 2 && inFolder.get(folderOf(path)) > siblings.get(folderOf(path)) / 4) || isOpen(packageOf(path)) || patterns.some((matches) => matches(path)) || isRead(path)) return []
    const stem = path.split('/').pop().replace(SOURCE, '')
    return [{ file, names: new Set([stem, stem.replace(/\.[\w-]+$/, ''), stem.replace(/(?<=[a-z0-9])(?=[A-Z])/g, '-').toLowerCase(), stem.replace(/-(\w)/g, (all, letter) => letter.toUpperCase()), stem.replace(/(?:^|-)(\w)/g, (all, letter) => letter.toUpperCase())]) }]
  })
  // One pass over the words of all texts: a search per file took half a minute.
  // „x”, „x.js” and „/x'” all name x; „x-y” and „xy” do not.
  const search = (all) => {
    if (!left.length) return
    const wanted = new Map()
    for (const { file, names } of left) for (const name of names) wanted.set(name, [...(wanted.get(name) ?? []), file])
    const named = new Set()
    for (const { path, text, raw = text } of all) {
      if (named.size === left.length) break
      const see = (word) => { for (const file of wanted.get(word) ?? []) if (file.path !== path) named.add(file) }
      for (const [word] of raw.matchAll(/[\w$.-]+/g)) {
        see(word)
        // Each beginning and end at a dot: x.test, ./x.js, lib.x.
        if (word.length < 200 && word.includes('.')) {
          const parts = word.split('.')
          for (let i = 0; i < parts.length; i++) for (let end = i + 1; end <= parts.length; end++) see(parts.slice(i, end).join('.'))
        }
      }
    }
    left = left.filter(({ file }) => !named.has(file))
  }
  search(sources)
  if (left.length) search(others())
  const dead = left.map(({ file }) => file).sort((a, b) => b.lines - a.lines || byPath(a.path, b.path)).slice(0, 4)
  if (!dead.length) return []
  return [{ id: `unused:${dead.map((file) => file.path).sort(byPath).join('+')}`, kind: 'unused', touched: 0, effort: 'small', files: dead.map(({ path, lines }) => ({ path, lines, changes: changes.get(path) ?? 0 })) }]
}

const filesOf = (idea) => (idea.files ?? (idea.file ? [idea.file] : idea.places ?? idea.cut.flatMap(({ from, to }) => [{ path: from }, { path: to }]))).map((file) => file.path)

const WORK = { small: 1, medium: 2, large: 4 }
/** What comes first: the work of the measured days that this makes safer or easier, for the effort it takes. */
const worthOf = (idea) => (idea.touched * weightOf(idea)) / WORK[idea.effort]

/** Without the history: how many lines an idea is about. */
function linesIn(idea, { byPath: files, circles }) {
  const paths = idea.kind === 'cycle' ? circles.find((circle) => circle.includes(idea.cut[0].from)) : filesOf(idea)
  return idea.lines ?? paths.reduce((sum, path) => sum + files.get(path).lines, 0)
}

/** At most 9, the most useful first: at most 3 of a kind, no file in two of them, none about code nobody works on. */
export function codebaseIdeas(input) {
  const known = input.commits !== null
  const order = known ? worthOf : (idea) => linesIn(idea, input)
  const all = [testIdeas, splitIdeas, cycleIdeas, sameIdeas, unusedIdeas].flatMap((find) => find(input))
    // A file nothing loads is in the way without being changed; everything else only pays where people work.
    .filter((idea) => !known || idea.kind === 'unused' || idea.touched >= 3)
    .sort((a, b) => order(b) - order(a) || byPath(a.id, b.id))
  const used = new Set()
  const count = {}
  return all.filter((idea) => {
    const paths = filesOf(idea)
    if (count[idea.kind] === 3 || paths.some((path) => used.has(path))) return false
    count[idea.kind] = (count[idea.kind] ?? 0) + 1
    for (const path of paths) used.add(path)
    return true
  }).slice(0, 9)
}
