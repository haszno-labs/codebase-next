// The first screen, for a terminal.
import { clean, placesOf, WORDS, wordsFor } from './words.mjs'

const length = (text) => [...text].length

/** Words onto lines of at most `width`; a word longer than that stays whole. */
function wrap(text, width, indent) {
  const lines = []
  for (const word of text.split(' ')) {
    const last = lines.at(-1)
    if (last !== undefined && length(`${indent}${last} ${word}`) <= width) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines.map((line) => indent + line)
}

/** A path too long for the line loses its middle: the folder and the file name still show. */
function fit(text, width) {
  const chars = [...text]
  if (chars.length <= width || width < 12) return text
  const head = Math.floor((width - 1) / 3)
  return `${chars.slice(0, head).join('')}…${chars.slice(head + 1 - width).join('')}`
}

/**
 * @param {import('./index.d.ts').Report} report
 * @param {{ lang?: 'en' | 'hu', width?: number, color?: boolean, command?: string, flags?: string }} [options]
 */
export function screen(report, { lang = 'en', width = 80, color = false, command = 'npx codebase-next', flags = '' } = {}) {
  const words = wordsFor(lang)
  const paint = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text)
  const [bold, dim, accent] = [paint(1), paint(2), paint('1;36')]
  const out = [...wrap(`${clean(report.name)} · codebase-next`, width, '').map(dim), ...wrap(words.warning, width, '').map(dim)]
  // Said first, because it changes what the ideas are worth, and so not again below.
  if (report.commits === null) out.push('', ...wrap(words.shallow, width, ''))
  const others = report.notes.filter((note) => note !== WORDS.en.shallow)
  const notes = () => (others.length ? ['', ...wrap(words.notes, width, ''), ...others.flatMap((note) => wrap(clean(note), width, '  '))] : [])
  const [first, ...rest] = report.ideas
  if (!first) return [...out, '', ...wrap(words.nothing(report), width, ''), ...wrap(words.measured(report), width, ''), ...notes(), ''].join('\n')

  out.push('', accent(words.startHere.toUpperCase()))
  out.push(...wrap(`1. ${words.title(first, clean)}`, width, '').map(bold))
  out.push(...wrap(words.reason(first, report), width, '   '))
  const places = placesOf(first, clean)
  out.push(...places.slice(0, 4).map((place) => `     ${fit(place, width - 5)}`))
  if (places.length > 4) out.push(`     ${words.more(places.length - 4)}`)
  out.push(...wrap(`${words.doneWhen}: ${words.done(first, clean)}`, width, '   '))

  if (rest.length) out.push('', accent(words.then.toUpperCase()))
  rest.forEach((idea, i) => {
    const number = `${i + 2}. `
    const title = words.title(idea, clean)
    const facts = `${words.work(idea)}, ${words.touched(idea, report)}`
    if (length(`${number}${title} · ${facts}`) <= width) out.push(`${number}${title}${dim(` · ${facts}`)}`)
    else out.push(number + fit(title, width - number.length), ...wrap(facts, width, '   ').map(dim))
  })

  out.push(...notes(), '')
  const n = report.ideas.length > 1 ? 2 : 1
  const commands = [`${command} ${n}${flags}`, `${command} ${n} --copy${flags}`]
  words.next(...commands).forEach((line, i) => {
    // On a narrow terminal the explanation goes under the command, which stays whole.
    out.push(...(length(line) <= width ? [line] : [commands[i], ...wrap(line.slice(commands[i].length).trim(), width, '   ')]))
  })
  return [...out, ''].join('\n')
}
