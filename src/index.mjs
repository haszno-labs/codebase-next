// The public side: what index.d.ts promises.
import { basename } from 'node:path'
import { codebaseIdeas } from './ideas.mjs'
import { analyse, cycles, readJson } from './insight.mjs'
import { scan } from './scan.mjs'
import { UNSAFE, WORDS } from './words.mjs'

export { taskText } from './task.mjs'

/** Measures the repository. Reads files and git history only: nothing is changed, run or sent anywhere. */
export function measure({ cwd, days = 30, longFile = 800, ignore = [] } = {}) {
  const scanned = scan({ cwd, days, ignore })
  const { root, commit, measuredAt, commits, uncommitted, sources, notes, read } = scanned
  const graph = analyse(scanned)
  const code = sources.filter((file) => file.role === 'code')
  const linesOf = (files) => files.reduce((sum, file) => sum + file.lines, 0)
  // Only between files of ours: a generated list of all pages closes circles that nobody wrote.
  const between = (edges) => new Map(code.map(({ path }) => [path, new Set([...edges.get(path)].filter((to) => graph.byPath.get(to).role === 'code'))]))
  const loads = between(graph.loads)
  const mayLoad = between(graph.mayLoad)
  const circles = cycles(loads)
  const largest = circles.length ? cycles(mayLoad).find((circle) => circle.includes(circles[0][0])).length : 0
  const tests = sources.filter((file) => file.role === 'test').length
  const total = { files: code.length, lines: linesOf(code), testedLines: linesOf(code.filter((file) => graph.tested.has(file.path))), longFiles: code.filter((file) => file.lines > longFile).length }
  if (!code.length) notes.push('No JavaScript or TypeScript source files were found.')
  else if (!tests) notes.push('No tests were found.')
  else if (total.testedLines < total.lines / 200) notes.push(`There ${tests === 1 ? 'is 1 test file' : `are ${tests} test files`}, but imports lead from there to less than 1% of the code. Scripts that a page or a build puts together without imports are not seen, so more may be tested.`)
  if (commits !== null && commits < 5) notes.push(`Only ${commits} commit${commits === 1 ? '' : 's'} in the ${days} days before the last one, so little is known about which code changes often.`)
  const { name } = readJson(read('package.json')) ?? {}
  const ideas = codebaseIdeas({ ...scanned, ...graph, code, loads, mayLoad, circles, longFile, notes })
  return {
    schema: 1,
    warning: WORDS.en.warning,
    name: (typeof name === 'string' && name ? name : basename(root)).replace(UNSAFE, '').slice(0, 214),
    commit, measuredAt, uncommitted, days, commits, longFile,
    total,
    cycles: { count: circles.length, largest },
    ideas, notes,
  }
}
