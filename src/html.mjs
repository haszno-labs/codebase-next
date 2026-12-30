// The report as one page: everything is inside it, nothing is loaded.
import { taskText } from './task.mjs'
import { clean, placesOf, WORDS, wordsFor } from './words.mjs'

/** The first bytes of every page made here: only such a file is ever overwritten. */
export const MARK = '<!doctype html>\n<!-- made by codebase-next -->\n'

const html = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
/** Foreign or not: cleaned, then escaped. */
const safe = (text) => html(clean(text))

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f6f4;--card:#fff;--text:#16201d;--soft:#55635f;--line:#dbe1de;--accent:#0f6e63;--on:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#101514;--card:#19211f;--text:#e8edeb;--soft:#9fada9;--line:#2c3734;--accent:#5ccbb9;--on:#06201c}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:66rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .25rem}
h2{font-size:1.05rem;line-height:1.35;margin:0 0 .5rem}
p{margin:.5rem 0}
.soft,footer{color:var(--soft);font-size:.9rem}
article{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1rem;display:flex;flex-direction:column;min-width:0}
.first{border:2px solid var(--accent);padding:1.25rem;margin:1.5rem 0 1rem}
.first h2{font-size:1.6rem}
.label{color:var(--accent);font-weight:700;font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;margin:0 0 .5rem}
.cards{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(19rem,100%),1fr))}
ul{margin:.5rem 0;padding:0;list-style:none;font:.82rem/1.6 ui-monospace,monospace}
.actions{margin-top:auto;padding-top:.5rem}
button{font:inherit;font-weight:600;min-height:44px;padding:0 1.1rem;border-radius:8px;border:0;background:var(--accent);color:var(--on);cursor:pointer}
summary{cursor:pointer;color:var(--soft);min-height:44px;display:flex;align-items:center;gap:.4rem}
summary::before{content:'▸'}
details[open] summary::before{content:'▾'}
pre{white-space:pre-wrap;font:.8rem/1.5 ui-monospace,monospace;background:var(--bg);padding:.75rem;border-radius:8px;margin:0}
footer{margin-top:2rem}
@media print{:root{--bg:#fff;--card:#fff;--text:#000;--soft:#333;--line:#999;--accent:#000}
main{padding:0;max-width:none}.actions{display:none}.cards{display:block}article{break-inside:avoid;margin-bottom:.75rem}}
`

// The texts to copy are read from the page itself: nothing from the repository is ever part of the script.
const SCRIPT = `
for (const button of document.querySelectorAll('button')) button.onclick = async () => {
  const card = button.closest('article'), pre = card.querySelector('pre')
  let ok = true
  try { await navigator.clipboard.writeText(pre.textContent) } catch {
    card.querySelector('details').open = true
    getSelection().selectAllChildren(pre)
    ok = document.execCommand('copy')
  }
  button.textContent = ok ? button.dataset.copied : button.dataset.failed
  setTimeout(() => { button.textContent = button.dataset.copy }, 4000)
}
`

/** @param {import('./index.d.ts').Report} report @param {'en' | 'hu'} [lang] */
export function htmlReport(report, lang = 'en') {
  const words = wordsFor(lang)
  const page = words.html
  const card = (idea, i) => {
    const places = placesOf(idea, clean)
    const rows = places.slice(0, 4).map((place) => `<li>${html(place)}</li>`)
    if (places.length > 4) rows.push(`<li>${html(words.more(places.length - 4))}</li>`)
    return `<article${i ? '' : ' class="first"'}>
${i ? '' : `<p class="label">${html(words.startHere)}</p>\n`}<h2>${i + 1}. ${safe(words.title(idea, clean))}</h2>
<p>${html(words.reason(idea, report))}</p>
<ul>${rows.join('')}</ul>
<p><strong>${html(words.doneWhen)}:</strong> ${safe(words.done(idea, clean))}</p>
<div class="actions">
<button type="button" data-copy="${html(page.copy)}" data-copied="${html(page.copied)}" data-failed="${html(page.failed)}" aria-live="polite">${html(page.copy)}</button>
<details><summary>${html(page.show)}</summary><pre>${html(taskText(idea, report, lang))}</pre></details>
</div>
</article>`
  }
  const [first, ...rest] = report.ideas
  const notes = report.notes.filter((note) => note !== WORDS.en.shallow)
  const title = safe(page.title(report.name))
  return `${MARK}<html lang="${lang === 'hu' ? 'hu' : 'en'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="soft">${safe(page.at(report.commit.slice(0, 10), report.measuredAt.slice(0, 10)))}<br>${html(words.measured(report))}</p>
${report.commits === null ? `<p>${html(words.shallow)}</p>\n` : ''}${first ? card(first, 0) : `<p>${html(words.nothing(report))}</p>`}
${rest.length ? `<div class="cards">\n${rest.map((idea, i) => card(idea, i + 1)).join('\n')}\n</div>` : ''}
${notes.length ? `<p class="soft">${html(words.notes)}<br>${notes.map(safe).join('<br>')}</p>` : ''}
<footer>${html(page.footer)}</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`
}
