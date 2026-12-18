// A small, dependency-free Markdown renderer. All text is HTML-escaped first,
// so model output can never inject markup.
;(function () {
  const esc = s =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

  function inline(text) {
    let out = esc(text)
    const codes = []
    out = out.replace(/`([^`\n]+)`/g, (_m, code) => {
      codes.push(`<code>${code}</code>`)
      return `\u0000${codes.length - 1}\u0000`
    })
    out = out
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>')
    return out.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)])
  }

  function blocks(text) {
    const html = []
    let list = null
    let para = []
    const flushPara = () => {
      if (para.length) html.push(`<p>${para.map(inline).join('<br>')}</p>`)
      para = []
    }
    const flushList = () => {
      if (list) html.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`)
      list = null
    }
    for (const line of text.split('\n')) {
      const heading = line.match(/^(#{1,4})\s+(.*)$/)
      const bullet = line.match(/^\s*[-*]\s+(.*)$/)
      const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/)
      if (heading) {
        flushPara()
        flushList()
        const level = Math.min(heading[1].length + 2, 6)
        html.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      } else if (bullet || numbered) {
        flushPara()
        const tag = bullet ? 'ul' : 'ol'
        if (list && list.tag !== tag) flushList()
        if (!list) list = { tag, items: [] }
        list.items.push((bullet || numbered)[1])
      } else if (line.trim() === '') {
        flushPara()
        flushList()
      } else {
        flushList()
        para.push(line)
      }
    }
    flushPara()
    flushList()
    return html.join('')
  }

  window.renderMarkdown = function (source) {
    const parts = String(source).split(/```/)
    let html = ''
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        const newline = part.indexOf('\n')
        const lang = newline >= 0 ? part.slice(0, newline).trim() : ''
        const code = newline >= 0 ? part.slice(newline + 1) : part
        html += `<pre><button class="copy" type="button">Copy</button><code data-lang="${esc(lang)}">${esc(code.replace(/\n$/, ''))}</code></pre>`
      } else {
        html += blocks(part)
      }
    })
    return html
  }
})()
