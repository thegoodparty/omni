// design.md helpers shared by build.mjs and canvas.mjs: front matter, sections, and a
// small Markdown to HTML for lists, tables, headings and inline code, bold and links.
export const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )
export const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(
      /\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener">$1</a>',
    )
export const md = (text) => {
  const html = []
  let list = null
  let para = []
  const flush = () => {
    if (para.length) html.push(`<p>${inline(para.join(' '))}</p>`)
    para = []
    if (list) html.push(`</${list}>`)
    list = null
  }
  const lines = text.replace(/<!--[\s\S]*?-->/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const item = line.match(/^\s*(?:([-*])|(\d+)\.)\s+(.*)$/)
    if (/^\s*\|/.test(line)) {
      flush()
      const rows = []
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++])
      i--
      const cells = (r) =>
        r
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim())
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r))
      html.push(
        '<table>' +
          body
            .map(
              (r, n) =>
                `<tr>${cells(r)
                  .map((c) =>
                    n ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`,
                  )
                  .join('')}</tr>`,
            )
            .join('') +
          '</table>',
      )
    } else if (/^###\s/.test(line)) {
      flush()
      html.push(`<h3>${inline(line.replace(/^###\s+/, ''))}</h3>`)
    } else if (item) {
      if (para.length) {
        html.push(`<p>${inline(para.join(' '))}</p>`)
        para = []
      }
      const kind = item[1] ? 'ul' : 'ol'
      if (list !== kind) {
        if (list) html.push(`</${list}>`)
        html.push(`<${kind}>`)
        list = kind
      }
      html.push(`<li>${inline(item[3])}</li>`)
    } else if (!line.trim()) {
      flush()
    } else if (list && /^\s+\S/.test(line)) {
      html[html.length - 1] = html[html.length - 1].replace(
        /<\/li>$/,
        ` ${inline(line.trim())}</li>`,
      )
    } else {
      if (list) {
        html.push(`</${list}>`)
        list = null
      }
      para.push(line.trim())
    }
  }
  flush()
  return html.join('\n')
}
export const frontMatter = (design) =>
  Object.fromEntries(
    (design.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '')
      .split('\n')
      .map((l) => l.match(/^(\w+):\s*(.*)$/))
      .filter(Boolean)
      .map((m) => [m[1], m[2].trim()]),
  )
export const sectionsOf = (design) =>
  [
    ...design
      .replace(/^---\n[\s\S]*?\n---/, '')
      .matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm),
  ].map((m) => ({
    title: m[1].trim(),
    body: m[2].trim(),
  }))
