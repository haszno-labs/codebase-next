// One idea as a task for an AI agent. Every name from the repository is quoted, so it stays a name.
import { clean, quote, wordsFor } from './words.mjs'

function whereOf(idea, report, words) {
  const list = (rows) => rows.map((row) => `- ${row}`)
  const task = words.task
  if (idea.kind === 'split') {
    return [...list([task.file(idea.file, report, quote)]), '', task.blocks, ...list(idea.blocks.map((block) => task.block(block, quote)))]
  }
  if (idea.kind === 'cycle') return [task.cutsTitle, ...list(idea.cut.map((cut) => task.cut(cut, quote)))]
  if (idea.kind === 'same') return list(idea.places.map((place) => task.place(place, quote)))
  return list(idea.files.map((file) => task.file(file, report, quote)))
}

/** @type {import('./index.d.ts').taskText} */
export function taskText(idea, report, lang = 'en') {
  const words = wordsFor(lang)
  const task = words.task
  return [
    task.heading(words.title(idea, quote)),
    '',
    task.origin(quote(report.name), clean(report.commit.slice(0, 10)), clean(report.measuredAt.slice(0, 10)), report.uncommitted),
    '',
    `## ${task.where}`,
    ...whereOf(idea, report, words),
    '',
    `## ${task.why}`,
    `${task.because[idea.kind](idea, report)} ${words.reason(idea, report)}`,
    '',
    `## ${task.how}`,
    ...[task.always[0], ...task.steps[idea.kind]].map((step, i) => `${i + 1}. ${step}`),
    '',
    `## ${task.rules}`,
    ...task.always.slice(1).map((rule) => `- ${rule}`),
    '',
    `## ${words.doneWhen}`,
    words.done(idea, quote),
    '',
  ].join('\n')
}
