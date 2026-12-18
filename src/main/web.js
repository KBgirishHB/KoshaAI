// Opt-in internet access: web search (DuckDuckGo, no key) and page reading.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KoshaAI-desktop'

const decode = s =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function isHttp(url) {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

async function search(query) {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(12000),
  })
  if (!res.ok) throw new Error(`Search failed: ${res.status}`)
  const html = await res.text()
  const results = []
  const link = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  const snippet = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g
  const snippets = [...html.matchAll(snippet)].map(m => decode(m[1]))
  let m
  let i = 0
  while ((m = link.exec(html)) && results.length < 5) {
    let url = m[1].replace(/&amp;/g, '&')
    const redirect = url.match(/[?&]uddg=([^&]+)/)
    if (redirect) url = decodeURIComponent(redirect[1])
    if (url.startsWith('//')) url = `https:${url}`
    if (isHttp(url)) results.push({ title: decode(m[2]), url, snippet: snippets[i] || '' })
    i += 1
  }
  return results
}

async function readPage(url) {
  if (!isHttp(url)) throw new Error('Only http and https pages can be read.')
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) })
  if (!res.ok) throw new Error(`Page failed: ${res.status}`)
  const type = res.headers.get('content-type') || ''
  if (!/text|json|xml/.test(type)) throw new Error('Page is not text.')
  const html = (await res.text()).slice(0, 1_500_000)
  const text = decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(nav|footer|header|noscript|svg)[\s\S]*?<\/\1>/gi, ' '),
  )
  return text.slice(0, 3000)
}

module.exports = { search, readPage }
