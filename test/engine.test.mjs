import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { measure } from '../src/index.mjs'
import { importsOf, mask, readJson, resolver } from '../src/insight.mjs'
import { matcher } from '../src/scan.mjs'
import { taskText } from '../src/task.mjs'
import { WORDS } from '../src/words.mjs'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'codebase-next-')))
after(() => rmSync(temp, { recursive: true, force: true }))
let made = 0
const posix = { skip: process.platform === 'win32' && 'needs a shell' }

function git(cwd, ...args) {
  const date = '2024-05-01T12:00:00Z'
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
}

function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'object' && !Buffer.isBuffer(text) ? JSON.stringify(text) : text)
  }
}

/** A repository of these files; `touch` is changed in that many further commits. */
function repository(files, touch = [], times = 4) {
  const root = join(temp, `r${++made}`)
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  put(root, files)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'first')
  for (let i = 0; i < times && touch.length; i++) {
    for (const path of touch) writeFileSync(join(root, path), `${files[path]}\n// change ${i}\n`)
    git(root, 'commit', '-qam', `change ${i}`)
  }
  return root
}

/** Code of `lines` lines that decides something, different for each name. */
const body = (name, lines = 60) => [`export function ${name}(value) {`, ...Array.from({ length: lines }, (_, i) => `  if (value === ${i}) return '${name}${i}'`), '  return null', '}', ''].join('\n')
const ideas = (root, kind, options) => measure({ cwd: root, ...options }).ideas.filter((idea) => idea.kind === kind)
const suggested = (root) => ideas(root, 'test').flatMap((idea) => idea.files.map((file) => file.path))

test('a report keeps the contract', () => {
  const root = repository({ 'package.json': { name: 'shop' }, 'src/a.js': body('a', 400) }, ['src/a.js'])
  const report = measure({ cwd: join(root, 'src') })
  assert.equal(report.name, 'shop')
  assert.equal(report.commit, git(root, 'rev-parse', 'HEAD').trim())
  assert.deepEqual([report.schema, report.days, report.commits, report.longFile], [1, 30, 5, 800])
  assert.deepEqual(report.total, { files: 1, lines: 405, testedLines: 0, longFiles: 0 })
  assert.deepEqual(report.ideas, [{ id: 'test:busy:src', kind: 'test', touched: 5, about: 'busy', part: 'src', files: [{ path: 'src/a.js', lines: 405, changes: 5 }], effort: 'medium' }])
  assert.match(report.notes.join(), /No tests were found/)
})

test('only handwritten source files count', () => {
  const root = repository({
    'src/a.ts': 'export const a = 1\n', 'src/types.d.ts': 'declare const x: 1\n', 'src/api.generated.ts': 'export const b = 1\n', 'src/head.ts': '// This file was automatically generated.\nexport const c = 1\n',
    'vendor/lib.js': 'x()\n', 'lib/external/map.js': 'x()\n', 'src/__fixtures__/bad.js': 'import x from\n', 'src/big.js': `x("${'a'.repeat(9000)}")\n`, 'taken/LICENSE': 'MIT', 'taken/code.js': 'x()\n', 'old/x.js': 'x()\n',
    'marked/x.js': 'x()\n', '.gitattributes': 'marked/** linguist-generated\n',
    'src/Page.vue': '<template>\n  <p>Hi</p>\n</template>\n<script setup>\nimport { a } from "./a"\na()\n</script>\n', 'src/a.test.ts': 'import "./a"\n',
  })
  assert.deepEqual(measure({ cwd: root, ignore: ['old/'] }).total, { files: 2, lines: 3, testedLines: 1, longFiles: 0 })
})

test('globs', () => {
  const cases = [['**/*.ts', 'a/b/c.ts', true], ['**/*.ts', 'c.ts', true], ['src/*.ts', 'src/a/b.ts', false], ['src/**', 'src/a/b.ts', true], ['*.{js,ts}', 'a.ts', true], ['a?c', 'abc', true], ['a/**/b/*.js', 'a/x/y/b/c.js', true], ['a.c', 'abc', false]]
  for (const [glob, path, expected] of cases) assert.equal(matcher(glob)(path), expected, `${glob} ${path}`)
  assert.equal(matcher(`${'*a'.repeat(40)}b`)('a'.repeat(4000)), false)
})

test('imports are read from code, not from comments and strings', () => {
  const read = (text) => importsOf(text, mask(text)).found.map(({ spec, kind, type }) => `${kind}${type ? ' type' : ''} ${spec}`)
  assert.deepEqual(read(`
import a, { b as c } from './a'
import type { T } from './t'
import { type U } from './u'
import './side.css'
export * from './e'
// import x from './no1'
/* import x from './no2' */
const s = "import x from './no3'", r = /['"\`]/, t = \`import y from './no4' \${require('./in')}\`
const lazy = () => import(/* chunk */ './lazy')
const cjs = require('./cjs')
const all = import.meta.glob(['./pages/*.ts', '!./pages/x.ts'])
const url = new URL('./w.js', import.meta.url)
const one = import(\`./lang/\${name}.js\`)`).sort(), ['export ./e', 'glob ./lang/*.js', 'glob ./pages/*.ts', 'lazy ./lazy', 'lazy ./w.js', 'static ./a', 'static ./cjs', 'static ./in', 'static ./side.css', 'static type ./t', 'static type ./u'].sort())
  assert.deepEqual(readJson('{ // c\n "a": ["b//c", 1,], /* d */ }'), { a: ['b//c', 1] })
})

test('a specifier leads to its source file', () => {
  const files = {
    'package.json': JSON.stringify({ workspaces: ['packages/*'] }), 'tsconfig.base.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@ui/*": ["packages/ui/src/*"], } } } // base',
    'apps/web/tsconfig.json': '{ "extends": "../../tsconfig.base.json" }', 'apps/web/package.json': JSON.stringify({ name: 'web', imports: { '#lib/*': './lib/*.js' } }),
    'packages/ui/package.json': JSON.stringify({ name: '@acme/ui', exports: { '.': { import: './dist/index.mjs' }, './icons/*': './dist/icons/*.js' } }), 'packages/cjs/package.json': JSON.stringify({ name: 'cjs', main: 'lib/main.js' }),
  }
  const code = ['apps/web/src/a.ts', 'apps/web/src/b/index.tsx', 'apps/web/lib/x.ts', 'packages/ui/src/index.ts', 'packages/ui/src/icons/star.tsx', 'packages/cjs/lib/main.js']
  const { resolve } = resolver(new Set(code), [...Object.keys(files), ...code], (path) => files[path] ?? '')
  const from = 'apps/web/src/a.ts'
  const cases = { './b': code[1], './b/index.js': code[1], '../src/a.js': code[0], '#lib/x': code[2], '@acme/ui': code[3], '@acme/ui/icons/star': code[4], '@ui/icons/star': code[4], cjs: code[5], '@/b': code[1], react: undefined, '../../../../../etc/passwd': undefined }
  for (const [spec, path] of Object.entries(cases)) assert.equal(resolve(from, spec), path, spec)
})

test('what tests reach is not called untested', () => {
  const files = {
    'package.json': {}, 'src/index.js': "export * from './cart'\n", 'src/cart.js': `import { deep } from './deep'\n${body('cart', 400)}deep()\n`, 'src/deep.js': body('deep', 400), 'src/billing.js': body('billing', 400),
    'src/orders.js': `${body('orders', 400)}app.get('/orders/:id', orders)\n`, 'src/other.js': `${body('other', 400)}app.get('/other/:id', other)\n`,
    'test/cart.test.js': "import { cart } from '../src'\ncart(1)\nawait request('/api/orders/7')\n",
  }
  const root = repository(files, ['src/cart.js', 'src/deep.js', 'src/billing.js', 'src/orders.js', 'src/other.js'])
  assert.deepEqual(suggested(root).sort(), ['src/billing.js', 'src/other.js'])
  assert.equal(ideas(root, 'test')[0].about, 'money')
})

test('a test that reads a page runs the scripts of that page', () => {
  const page = '<script defer src="/js/shown.js?v=1"></script><script src="beside.js"></script><script src="https://example.com/js/other.js"></script>'
  const files = { 'package.json': { name: 'x' }, 'public/js/shown.js': body('shown', 400), 'public/beside.js': body('beside', 400), 'public/js/other.js': body('other', 400), 'public/index.html': page, 'test/page.test.js': "import { readFileSync } from 'node:fs'\nreadFileSync('public/index.html', 'utf8')\n" }
  assert.deepEqual(suggested(repository(files, ['public/js/shown.js', 'public/beside.js', 'public/js/other.js'])), ['public/js/other.js'])
})

test('browser tests run the program they open', () => {
  const root = repository({ 'package.json': {}, 'src/main.js': "import './page'\n", 'src/page.js': body('page', 400), 'e2e/start.spec.js': "await page.goto('/')\n" }, ['src/page.js'])
  assert.deepEqual(suggested(root), [])
})

test('a circle names the import that holds it together; types join none', () => {
  const ring = { 'package.json': {}, 'src/a.ts': "import { b } from './b'\nexport const a = () => b()\n", 'src/b.ts': "import { c } from './c'\nexport const b = () => c()\n", 'src/c.ts': "import { d } from './d'\nexport const c = () => d()\n", 'src/d.ts': "import { a } from './a'\nexport const d = () => a()\n" }
  const [idea] = ideas(repository(ring, ['src/a.ts']), 'cycle')
  assert.deepEqual([idea.size, idea.left, idea.cut.length, idea.effort], [4, 1, 1, 'small'])
  const typed = { ...ring, 'src/a.ts': `${ring['src/a.ts']}export interface A { x: 1 }\n`, 'src/d.ts': "import { A } from './a'\nexport const d = (x: A) => x\n" }
  assert.equal(measure({ cwd: repository(typed) }).cycles.count, 0)
})

test('a long file names its largest pieces, also in classes and with tabs', () => {
  const method = (name, lines) => [`\t${name}(value) {`, ...Array.from({ length: lines }, (_, i) => `\t\tif (value > ${i}) return ${i}`), '\t}'].join('\n')
  const root = repository({ 'package.json': {}, 'src/big.js': `export class Big {\n${method('open', 440)}\n${method('close', 400)}\n${method('stop', 100)}\n}\n` }, ['src/big.js'])
  assert.deepEqual(ideas(root, 'split')[0].blocks, [{ name: 'open', line: 2, lines: 442 }, { name: 'close', line: 444, lines: 402 }, { name: 'stop', line: 846, lines: 102 }])
})

/** Lines of a function called `head`, `lines` long with its first and last line. */
const block = (head, lines, end = '}') => [head, ...Array.from({ length: lines - 2 }, (_, i) => `  if (value > ${i}) go(${i})`), end].join('\n')
const within = (head, parts, end = '}') => [head, ...parts.map((part) => part.replace(/^/gm, '  ')), end].join('\n')
/** The blocks of the split idea for this one file as „name line lines”; null without an idea. */
const blocks = (path, text) => {
  const root = repository({ 'package.json': {}, [path]: `${text}\n` }, [path])
  return ideas(root, 'split')[0]?.blocks.map(({ name, line, lines }) => `${name} ${line} ${lines}`) ?? null
}

test('a block that is most of the file is never listed: its members are, however it is written', () => {
  const four = (open, close) => [block(`load${open}`, 400, close), block(`save${open}`, 300, close), block(`drop${open}`, 200, close)]
  const methods = four('(value) {', '},')
  const deep = ['load 3 400', 'save 403 300', 'drop 703 200']
  const flat = ['load 2 400', 'save 402 300', 'drop 702 200']
  const cases = {
    'src/a.js': [within('const store = {', [within('actions: {', methods, '},')]), deep],
    'src/b.js': [within("export const useStore = defineStore('x', {", [within('actions: {', methods, '},')], '})'), deep],
    'src/c.js': [within('const api = {', methods), flat],
    'src/d.ts': [within('export const appRouter = router({', four(': procedure.input(z.string()).mutation(async ({ value }) => {', '}),'), '})'), flat],
    'src/e.js': [within('module.exports = exports = {', four(': function (value) {', '},')), flat],
    'src/f.ts': [within('export const useStore = create<State>()(', [within('devtools((set, get) => ({', four(': async (value) => {', '},'), '})),')], ')'), deep],
    'src/g.js': [within('( function () {', [within("Vue.component('x', {", [within('methods: {', methods, '},')], '} );')], '}() );'), ['load 4 400', 'save 404 300', 'drop 704 200']],
    'src/h.ts': [within('export abstract class Big<T> extends Base<T> {', four(' = async (value: T): Promise<void> => {', '}')), flat],
    'src/i.js': [within('const api = {', four('(value) {', '},').map((part) => part.replace(/^(\w+)/, "'$1-it'"))), ['load-it 2 400', 'save-it 402 300', 'drop-it 702 200']],
    'src/j.js': [within('export function make(value)\n{', [within('return {', methods)]), ['load 4 400', 'save 404 300', 'drop 704 200']],
  }
  for (const [path, [text, expected]] of Object.entries(cases)) assert.deepEqual(blocks(path, text), expected, text.slice(0, 60))
})

test('a Vue file names its methods and what setup holds, not its data', () => {
  const page = (script) => `<template>\n  <p>Hi</p>\n</template>\n<script>\n${script}\n</script>\n`
  const parts = [block('data() {', 100, '},'), block('setup() {', 40, '},'), within('computed: {', [block('sum() {', 150, '},')], '},'), within('methods: {', [block('load() {', 400, '},'), block('save() {', 200, '},')], '},')]
  assert.deepEqual(blocks('src/Page.vue', page(within('export default {', parts))), ['load 299 400', 'save 699 200', 'sum 147 150'])
  const setup = within('export default defineComponent({', [within('setup(props) {', [block('function load(value) {', 400), block('const save = (value) => {', 403)], '},')], '})')
  assert.deepEqual(blocks('src/Setup.vue', page(setup.replace(/^/gm, '  '))), ['save 407 403', 'load 7 400'])
})

test('what a framework calls by its name is not offered, but update and create are', () => {
  const methods = ['componentDidMount', 'render', 'mounted', 'update', 'create'].map((name, i) => block(`${name}() {`, 150 + i))
  assert.deepEqual(blocks('src/Page.js', within('export class Big {', [...methods, block('load() {', 160)])).map((one) => one.split(' ')[0]), ['load', 'create', 'update'])
})

test('a wide gap, a long comment and a long word of a script cost no more than their length', { timeout: 20_000 }, () => {
  const started = Date.now()
  measure({ cwd: repository({ 'package.json': { scripts: { build: `make ${'/'.repeat(1_000_000)}` } }, 'src/a.js': body('a', 10) }) })
  for (const gap of [' '.repeat(100_000), `/*${'x'.repeat(100_000)}*/`]) blocks('src/gap.js', within('export class Big {', [block(`one${gap}two() {`, 450), block('load() {', 460)]))
  assert.ok(Date.now() - started < 10_000, `${Date.now() - started} ms`)
})

test('without a block that is worth moving there is no split idea', () => {
  const rows = (lines) => Array.from({ length: lines }, (_, i) => `if (value > ${i}) go(${i})`).join('\n')
  // One function without pieces; one helper of 41 lines in 1,000; the constructor with the name of the file; a table in an object.
  assert.equal(blocks('src/a.js', within('export function run(value) {', [rows(990)])), null)
  assert.equal(blocks('src/b.js', `${block('function help(value) {', 41)}\n${rows(960)}`), null)
  assert.equal(blocks('src/big.Surface.js', `${block('big.Surface = function (value) {', 300)}\n${rows(700)}`), null)
  assert.equal(blocks('src/d.js', `${within('export default {', [within('names: {', [Array.from({ length: 300 }, (_, i) => `a${i}: ${i},`).join('\n')], '},')])}\n${rows(700)}`), null)
})

test('the same lines are found once, but not between versions kept side by side', () => {
  const root = repository({ 'package.json': {}, 'src/one.js': body('same'), 'src/two.js': body('same'), 'src/v1/x.js': body('old'), 'src/v2/x.js': body('old') }, ['src/one.js', 'src/v1/x.js'])
  assert.deepEqual(ideas(root, 'same').map((idea) => idea.places), [[{ path: 'src/one.js', line: 1 }, { path: 'src/two.js', line: 1 }]])
})

test('unused is only what nothing can load', () => {
  const code = Object.fromEntries(['src/lonely-part.js', 'src/named-part.js', 'src/pages/about-us.js', 'src/themes/dark-one.js', 'src/started-part.js', 'scripts/by-hand.js', 'src/used-part.js'].map((path, i) => [path, body(`part${i}`)]))
  const used = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/loaded${i}.js`, 'export {}\n']))
  const root = repository({
    ...code, 'package.json': { private: true, scripts: { start: 'node src/started-part.js' } }, 'README.md': 'See named-part.', ...used, 'src/index.js': `${Object.keys(used).map((path) => `import './${path.slice(4)}'\n`).join('')}import './used-part.js'\nimport { readdirSync } from 'node:fs'\nreaddirSync('src/themes')\n`,
  })
  assert.deepEqual(ideas(root, 'unused').flatMap((idea) => idea.files.map((file) => file.path)), ['src/lonely-part.js'])
  const nuxt = repository({ ...code, 'package.json': { private: true, dependencies: { nuxt: '4' } } })
  assert.deepEqual(ideas(nuxt, 'unused'), [])
})

test('folders that are no usable repository give one sentence', () => {
  const bare = join(temp, 'plain')
  mkdirSync(bare)
  assert.throws(() => measure({ cwd: bare }), /^Error: This folder is not inside a git repository\.$/)
  assert.throws(() => measure({ cwd: join(temp, 'missing') }), /does not exist/)
  git(bare, 'init', '-q')
  assert.throws(() => measure({ cwd: bare }), /no commit yet/)
  git(temp, 'init', '-q', '--bare', 'bare.git')
  for (const folder of ['bare.git', 'plain/.git']) assert.throws(() => measure({ cwd: join(temp, folder) }), /^Error: Here is only the data of git/)
})

test('a shallow clone, a submodule, a link out of the repository and odd files', () => {
  const source = repository({ 'a.js': body('a') }, ['a.js'])
  const clone = join(temp, 'shallow')
  git(temp, 'clone', '-q', '--depth', '1', pathToFileURL(source).href, clone)
  const report = measure({ cwd: clone })
  assert.equal(report.commits, null)
  assert.match(report.notes[0], /shallow clone/)
  assert.deepEqual(report.ideas, [])

  const root = repository({ 'src/a.js': 'a()\n', 'src/latin.js': Buffer.from('// \xe9\nb()\n', 'latin1'), 'src/wide.js': Buffer.from('\ufeffc()\n', 'utf16le'), '-n.js': 'd()\n' })
  put(temp, { 'outside/secret.js': 'secret()\n' })
  symlinkSync(join(temp, 'outside'), join(root, 'linked'))
  symlinkSync(join(temp, 'outside/secret.js'), join(root, 'src/secret.js'))
  git(root, 'add', '-A')
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${git(root, 'rev-parse', 'HEAD').trim()},sub`)
  git(root, 'commit', '-qm', 'odd')
  const odd = measure({ cwd: root })
  assert.equal(odd.total.files, 3)
  assert.match(odd.notes.join('\n'), /1 git submodule was left out/)
  assert.match(odd.notes.join('\n'), /1 source file could not be read as UTF-8/)
  assert.equal(git(root, 'status', '--porcelain', '--ignore-submodules'), '')
})

test('long lines cost no more than their length', { timeout: 20_000 }, () => {
  const long = 1_000_000
  const hard = ['import '.repeat(long / 7), `import${' '.repeat(long)}`, '/*'.repeat(long / 2), '`${'.repeat(long / 3), 'a.'.repeat(long / 2), '('.repeat(long), "'".repeat(long), 'a/'.repeat(long / 2)]
  const root = repository({ 'package.json': {}, 'src/one-line.js': `x("${'a'.repeat(5_000_000)}")`, ...Object.fromEntries(hard.flatMap((text, i) => [[`src/hard${i}.js`, `${text}\n${'x()\n'.repeat(6000)}`], [`test/hard${i}.test.js`, `import 'node:fs'\n${text}\n${'x()\n'.repeat(6000)}`]])) })
  const started = Date.now()
  measure({ cwd: root })
  assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`)
})

test('commits are counted once, however many of the files they touch', () => {
  const root = repository({ 'package.json': {}, 'src/a.js': body('a', 400), 'src/b.js': body('b', 400) }, ['src/a.js', 'src/b.js'])
  writeFileSync(join(root, 'src/b.js'), body('b', 401))
  git(root, 'commit', '-qam', 'only b')
  const [idea] = ideas(root, 'test')
  assert.deepEqual([idea.touched, idea.files.map((file) => file.changes).sort()], [6, [5, 6]])
})

test('money is payments and prices, not every order', () => {
  const about = (path) => ideas(repository({ 'package.json': {}, [path]: body('x', 400) }, [path]), 'test')[0].about
  for (const path of ['payments/charge.ts', 'src/checkout/refund.ts', 'stripe/charge.ts', 'paypal/session.ts', 'billing/subscription.ts', 'src/cart-total.ts', 'src/HTMLPrice.ts', 'src/tax.ts', 'src/refundItem.ts']) assert.equal(about(path), 'money', path)
  for (const path of ['table/sort-order.ts', 'film/credits.ts', 'src/syntax.ts', 'src/cartoon.ts', 'graphql/subscriptions/message.ts', 'git/checkout.ts', 'git/checkout-session.ts', 'editor/session.ts', 'table/stripe.ts', 'src/checkoutForm.ts']) assert.equal(about(path), 'busy', path)
  for (const path of ['auth/session.ts', 'login/form.ts', 'src/oauth2/token.ts', 'src/authentication.ts']) assert.equal(about(path), 'login', path)
})

test('without history: circles, copies and unused files, the largest first', () => {
  const ring = Object.fromEntries([0, 1, 2, 3].map((i) => [`src/ring${i}.js`, `import './ring${(i + 1) % 4}.js'\n${body(`ring${i}`, 10)}`]))
  const source = repository({ 'package.json': {}, ...ring, 'src/one.js': body('same', 200), 'src/two.js': body('same', 200), 'src/alone.js': body('alone', 400) }, ['src/alone.js'])
  const clone = join(temp, 'shallow-ideas')
  git(temp, 'clone', '-q', '--depth', '1', pathToFileURL(source).href, clone)
  const report = measure({ cwd: clone })
  assert.deepEqual(report.ideas.map((idea) => idea.kind), ['same', 'cycle'])
  assert.equal(report.notes[0], WORDS.en.shallow)
})

test('a file that a test takes as text or address is not run by it', () => {
  for (const options of ["{ as: 'raw' }", "{ query: '?raw', import: 'default', eager: true }", "{ eager: true, query: 'raw' }", "{ query: { raw: true } }", "{ as: 'url' }"]) {
    for (const pattern of ["'../src/*.js'", "['../src/*.js', '!../src/x.js']"]) {
      const text = `const all = import.meta.glob(${pattern}, ${options})`
      assert.deepEqual(importsOf(text, mask(text)).found.map(({ kind, type }) => [kind, type]), [['glob', true]], text)
    }
  }
  const runs = "import.meta.glob('./*.js', { eager: true })\nimport raw from './a.js?raw'"
  assert.deepEqual(importsOf(runs, mask(runs)).found.map(({ spec, type }) => [spec, Boolean(type)]), [['./a.js?raw', true], ['./*.js', false]])
  const root = repository({ 'package.json': {}, 'src/a.js': body('a', 400), 'test/a.test.js': "const all = import.meta.glob('../src/*.js', { as: 'raw' })\n" }, ['src/a.js'])
  assert.equal(measure({ cwd: root }).total.testedLines, 0)
})

test('a pattern that names no folder or file is unknown, not every file', () => {
  const files = { 'package.json': {}, 'src/a.js': body('a', 400), 'src/b.js': body('b', 400) }
  const tested = (load) => measure({ cwd: repository({ ...files, 'test/all.test.js': `for (const file of list) ${load}\n` }, ['src/a.js']) })
  for (const load of ['require(`${root}/${file}`)', 'await import(`../${folder}/${file}.js`)', 'require.resolve(`${file}`)']) {
    const report = tested(load)
    assert.equal(report.total.testedLines, 0, load)
    assert.equal(report.ideas[0]?.kind, 'test', load)
  }
  for (const load of ['require(`../src/${file}`)', "import.meta.glob('/**/*.js')"]) assert.ok(tested(load).total.testedLines > 800, load)
  // The folders above a package do not name anything either.
  const inside = Object.fromEntries(Object.entries(files).map(([path, text]) => [`packages/web/${path}`, text]))
  const report = measure({ cwd: repository({ 'package.json': { workspaces: ['packages/*'] }, ...inside, 'packages/web/test/all.test.js': 'for (const file of list) require(`../${folder}/${file}.js`)\n' }, ['packages/web/src/a.js']) })
  assert.equal(report.total.testedLines, 0)
  // One name after ../ is a file of the folder above, for a test and for the code that loads it.
  const above = measure({ cwd: repository({ 'package.json': {}, 'src/a.js': files['src/a.js'], 'src/b.js': files['src/b.js'], 'src/__tests__/all.test.js': 'for (const file of list) require(`../${file}.js`)\n' }, ['src/a.js']) })
  assert.deepEqual([above.total.testedLines > 800, above.ideas], [true, []])
  const plugins = repository({ 'package.json': {}, 'src/a.js': files['src/a.js'], 'src/b.js': files['src/b.js'], 'src/core/load.js': 'export const load = (name) => import(`../${name}.js`)\n' })
  assert.deepEqual(ideas(plugins, 'unused'), [])
})

test('what a name made at run time could load is not called unused', () => {
  const link = { 'package.json': {}, 'src/main.js': "import './used.js'\n", 'src/used.js': 'used()\n' }
  const places = [
    ['./${folder}/${name}.js', 'src/core/red/alpha.js', 'src/core/blue/beta.js', true],
    ['../${folder}/${name}.js', 'src/red/alpha.js', 'src/blue/beta.js', false],
    ['./../${folder}/${name}.js', 'src/red/alpha.js', 'src/blue/beta.js', false],
    ['../../${name}', 'alpha.js', 'beta.js', true],
  ]
  for (const home of ['', 'packages/web/']) {
    const put = (files) => Object.fromEntries(Object.entries(files).map(([path, text]) => [home + path, text]))
    const top = home ? { 'package.json': { workspaces: ['packages/*'] } } : {}
    for (const [spec, one, two, sure] of places) {
      const both = { [one]: body('alpha', 63), [two]: body('beta', 63) }
      const load = (path) => repository({ ...top, ...put({ ...link, ...both, [path]: `export const load = (folder, name) => import(\`${spec}\`)\n` }) })
      assert.deepEqual(ideas(load('src/core/load.js'), 'unused'), [], home + spec)
      assert.equal(measure({ cwd: load('src/core/all.test.js') }).total.testedLines > 100, sure, home + spec)
    }
    // TypeScript for Node writes .js for a .ts file.
    for (const [spec, one, two, sure] of places.slice(0, 2)) {
      const both = { [one.replace(/js$/, 'ts')]: body('alpha', 63), [two.replace(/js$/, 'ts')]: body('beta', 63) }
      const load = (path) => repository({ ...top, ...put({ ...link, ...both, [path]: `export const load = (folder: string, name: string) => import(\`${spec}\`)\n` }) })
      assert.deepEqual(ideas(load('src/core/load.ts'), 'unused'), [], `${home}${spec} .ts`)
      assert.equal(measure({ cwd: load('src/core/all.test.ts') }).total.testedLines > 100, sure, `${home}${spec} .ts`)
    }
    // The name itself can hold a folder.
    for (const [path, spec] of [['tools/run.js', '../${FOLDER + "/" + name}'], ['tools/deep/run.js', '../../${FOLDER + "/" + name}'], ['run.js', './${FOLDER + "/" + name}']]) {
      const root = repository({ ...top, ...put({ ...link, 'src/red/alpha.js': body('alpha', 63), 'src/red/beta.js': body('beta', 63), [path]: `const FOLDER = 'src/red'\nexport const load = (name) => import(\`${spec}\`)\n` }) })
      assert.deepEqual(ideas(root, 'unused'), [], home + path)
    }
    // A loader does not keep itself alive, and a real glob means only what it says.
    const self = { 'src/red/alpha.js': `${body('alpha', 63)}export const load = (folder, name) => import(\`../\${folder}/\${name}.js\`)\n` }
    assert.equal(ideas(repository({ ...top, ...put({ ...link, ...self }) }), 'unused').length, 1, home)
    const glob = { 'src/core/red/alpha.ts': body('alpha', 63), 'src/core/all.test.ts': "import.meta.glob('./red/*.js', { eager: true })\n" }
    assert.equal(measure({ cwd: repository({ ...top, ...put({ ...link, ...glob }) }) }).total.testedLines, 0, home)
    // Without such a file nothing loads them.
    const alone = ideas(repository({ ...top, ...put({ ...link, 'src/red/alpha.js': body('alpha', 63) }) }), 'unused')
    assert.equal(alone.length, 1, home)
  }
})

test('what git itself changes or leaves out is no difference from the commit', () => {
  const root = repository({
    'package.json': { private: true }, '.gitattributes': '*.js ident\n*.ts filter=own\n', 'src/a.js': '// $Id$\na()\n', 'src/b.js': '// $Id$\nb()\n', 'src/c.ts': 'c()\n', 'other/d.js': body('d'), 'other/e.js': 'e()\n',
  })
  put(root, { 'src/a.js': '// $Id: 0123456789012345678901234567890123456789 $\na()\n', 'src/c.ts': 'changed by the filter()\n' })
  assert.equal(measure({ cwd: root }).uncommitted, 0)
  put(root, { 'src/b.js': '// $Id$\nother()\n' })
  assert.equal(measure({ cwd: root }).uncommitted, 1)
  git(root, 'checkout', '-q', '--', '.')
  git(root, 'sparse-checkout', 'set', 'src')
  const report = measure({ cwd: root })
  assert.equal(existsSync(join(root, 'other')), false)
  assert.equal(report.uncommitted, 0)
  assert.match(report.notes.join(), /2 files are not in this sparse checkout and were not measured/)
})

test('in a sparse checkout no file is called unused: what loads it may be left out', () => {
  const root = repository({ 'package.json': { private: true }, 'src/index.js': "import './used.js'\n", 'src/used.js': 'x()\n', 'src/lonely-part.js': body('lonely'), 'other/page.js': "import '../src/lonely-part.js'\n", 'more/x.txt': 'x\n' })
  rmSync(join(root, 'other/page.js'))
  assert.equal(ideas(root, 'unused').length, 1)
  git(root, 'checkout', '-q', '--', '.')
  git(root, 'sparse-checkout', 'set', 'src')
  assert.equal(ideas(root, 'unused').length, 0)
})

test('settings of the user do not change the history', () => {
  const root = repository({ 'package.json': {}, 'src/a.js': body('a', 400) }, ['src/a.js'])
  const before = measure({ cwd: root }).ideas
  git(root, 'config', 'log.showRoot', 'false')
  git(root, 'config', 'diff.orderFile', '/missing/order')
  assert.equal(before[0].touched, 5)
  assert.deepEqual(measure({ cwd: root }).ideas, before)
})

test('git starts in a folder that can be entered, whoever the user is', posix, () => {
  const place = join(temp, 'home-test')
  put(place, { 'git.mjs': readFileSync(new URL('../src/git.mjs', import.meta.url), 'utf8'), 'closed/x': '' })
  const isRoot = process.getuid() === 0
  chmodSync(join(place, 'closed'), isRoot ? 0o700 : 0)
  if (isRoot) chmodSync(temp, 0o755)
  const { HOME, ...env } = process.env
  const start = (home) => execFileSync(process.execPath, ['--input-type=module', '-e', `import { safeFolder } from ${JSON.stringify(pathToFileURL(join(place, 'git.mjs')).href)}; console.log(safeFolder())`], { cwd: '/', encoding: 'utf8', env: home ? { ...env, HOME: home } : env, ...(isRoot ? { uid: 54321, gid: 54321 } : {}) }).trim()
  try {
    assert.equal(start(join(place, 'closed')), dirname(process.execPath))
    assert.equal(start(place), place)
    // Only root can become a user that the system does not know, who has no home at all.
    if (isRoot) assert.equal(start(), dirname(process.execPath))
  } finally { chmodSync(join(place, 'closed'), 0o700) }
})

test('files that differ from the commit are counted and said', () => {
  const root = repository({ 'package.json': {}, 'src/a.js': body('a', 400), 'src/b.js': 'b()\n', 'src/c.js': 'c()\n', 'src/d.js': 'd()\n' }, ['src/a.js'])
  assert.equal(measure({ cwd: root }).uncommitted, 0)
  put(root, { 'src/a.js': body('a', 500), 'src/b.js': 'b()\r\n', 'src/new.js': 'n()\n' })
  rmSync(join(root, 'src/d.js'))
  git(root, 'add', 'src/new.js')
  const report = measure({ cwd: root })
  assert.equal(report.uncommitted, 3)
  assert.match(report.notes.join(), /3 source files in the working folder differ/)
  assert.match(taskText(report.ideas[0], report), /3 source files differed/)
})

test('tests that import nothing: their name leads to the code, and otherwise a note says it', () => {
  const files = { 'package.json': {}, 'src/ui.Cart.js': body('cart', 400), 'src/ui.Other.js': body('other', 400) }
  const touch = ['src/ui.Cart.js', 'src/ui.Other.js']
  assert.deepEqual(suggested(repository({ ...files, 'tests/ui.Cart.test.js': 'QUnit.test("x", () => {})\n' }, touch)), ['src/ui.Other.js'])
  const unseen = measure({ cwd: repository({ ...files, 'tests/all.test.js': 'QUnit.test("x", () => {})\n' }, touch) })
  assert.match(unseen.notes.join(), /There is 1 test file, but imports lead from there to less than 1% of the code/)
})

test('a return is no block to move out', () => {
  const root = repository({ 'package.json': {}, 'src/big.js': `export function useBig() {\n${body('one', 395).trim().replace(/^/gm, '  ').replace('export ', '')}\n  return {\n${'    a: call(1),\n'.repeat(400)}  }\n}\n` }, ['src/big.js'])
  assert.deepEqual(ideas(root, 'split')[0].blocks.map((block) => block.name), ['one'])
})

test('odd values give one sentence or no harm', () => {
  const root = repository({ 'package.json': `{ "name": "deep", "exports": ${'['.repeat(20_000)}${']'.repeat(20_000)} }`, 'src/a.js': "import 'deep'\n" })
  assert.equal(measure({ cwd: root }).total.files, 1)
  for (const days of ['x', -1, 0, 1.5, NaN, 1e9]) assert.throws(() => measure({ cwd: root, days }), /^Error: days must be a whole number from 1 to 99999\.$/, String(days))
  assert.equal(measure({ cwd: root, days: 99_999 }).commits, 1)
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'late'], { cwd: root, env: { ...process.env, GIT_COMMITTER_DATE: '@300000000000 +0000' } })
  // Git for Windows turns this date into a possible one by itself.
  if (process.platform === 'win32') assert.equal(measure({ cwd: root }).total.files, 1)
  else assert.throws(() => measure({ cwd: root }), /^Error: The last commit has a date that cannot be right/)
})

/** Runs `action` with a program called git in `folder`, found through this PATH. */
function withGit(folder, script, path, action) {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'git'), `#!/bin/sh\n${script}\n`)
  chmodSync(join(folder, 'git'), 0o755)
  const before = process.env.PATH
  process.env.PATH = path
  try { return action() } finally { process.env.PATH = before }
}

test('no program is started from the measured folder', posix, () => {
  const root = repository({ 'package.json': {}, 'a.js': 'a()\n' })
  const mark = join(temp, 'started')
  withGit(root, `touch '${mark}'\nexit 1`, `.:${process.env.PATH}`, () => assert.equal(measure({ cwd: root }).total.files, 1))
  assert.equal(existsSync(mark), false)
  const home = process.env.HOME
  try {
    for (const wrong of ['', '.', '/missing/home']) {
      process.env.HOME = wrong
      withGit(root, `touch '${mark}'\nexit 1`, `.:${process.env.PATH}`, () => assert.equal(measure({ cwd: root }).total.files, 1))
    }
  } finally { if (home === undefined) delete process.env.HOME; else process.env.HOME = home }
  assert.equal(existsSync(mark), false)
})

test('a partial clone is refused when git cannot be kept from downloading', posix, () => {
  const root = repository({ 'package.json': {}, 'a.js': 'a()\n' })
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const log = join(temp, 'asked')
  const old = (action) => withGit(join(temp, 'old-git'), `echo "$@" >> '${log}'\ncase "$*" in *--no-lazy-fetch*) exit 129;; esac\nexec '${real}' "$@"`, `${join(temp, 'old-git')}:${process.env.PATH}`, action)
  const measured = () => measure({ cwd: root }).total.files
  assert.equal(old(measured), 1)
  for (const [key, value] of [['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.partialCloneFilter', 'blob:none']]) {
    git(root, 'config', key, value)
    rmSync(log, { force: true })
    assert.throws(() => old(measured), /^Error: This is a partial clone, and this git does not know the option[^\n]+$/, key)
    assert.doesNotMatch(readFileSync(log, 'utf8'), /\blog\b.*HEAD|ls-/)
    git(root, 'config', '--unset', key)
  }
})

test('large files and circles take no more than two seconds each', { timeout: 60_000 }, () => {
  const lines = "  'x',\n".repeat(20_000)
  const circle = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`src/f${i}.js`, [1, 2, 3].map((step) => `import './f${(i + step) % 6000}.js'\n`).join('')]))
  const cases = { lines: { 'src/a.js': lines, 'src/b.js': lines }, circle, imports: { 'src/a.js': 'import\n'.repeat(9_000_000 / 7) }, names: { 'src/b.ts': 'export {}\n', 'src/a.ts': Array.from({ length: 9_000_000 / 30 }, (_, i) => `import { a${i} } from './b'\n`).join('') } }
  for (const [name, files] of Object.entries(cases)) {
    const root = repository({ 'package.json': {}, ...files })
    const started = Date.now()
    const report = measure({ cwd: root })
    const took = Date.now() - started
    // Twice the promise, for a busy machine; before, each took 2 to 28 seconds or never ended.
    assert.ok(took < 4000, `${name}: ${took} ms`)
    if (name === 'circle') assert.match(report.notes.join(), /too large to look for/)
  }
})

test('a clone without the lists of its files gives one sentence', posix, () => {
  const root = repository({ 'package.json': {}, 'a.js': 'a()\n' })
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  withGit(join(temp, 'torn-git'), `case "$*" in *--name-only\\ -z*) echo missing >&2; exit 128;; esac\nexec '${real}' "$@"`, `${join(temp, 'torn-git')}:${process.env.PATH}`, () => {
    assert.throws(() => measure({ cwd: root }), /^Error: git could not read the history: part of it is missing here[^\n]+$/)
  })
})
