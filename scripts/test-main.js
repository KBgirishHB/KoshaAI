// Tests the main-process logic (storage, Ollama and OpenAI-compatible
// streaming, Markdown rendering) in plain Node, with Electron stubbed and
// fake local servers. Run with: npm test
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const Module = require('module')
const os = require('os')
const path = require('path')

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'koshaai-test-'))
const fakeElectron = {
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from(`x${s}`),
    decryptString: b => b.toString().slice(1),
  },
}
const realLoad = Module._load
Module._load = (request, ...rest) => (request === 'electron' ? fakeElectron : realLoad(request, ...rest))

const store = require('../src/main/store')
const providers = require('../src/main/providers')

const seen = {}
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => (body += c))
  req.on('end', () => {
    const isJson = /json/.test(req.headers['content-type'] || '')
    seen[req.url] = { body: body && isJson ? JSON.parse(body) : null, auth: req.headers.authorization }
    if (req.url === '/api/tags') {
      return res.end(JSON.stringify({ models: [{ name: 'fake:1b', size: 5, details: { parameter_size: '1B' } }] }))
    }
    if (req.url === '/api/show') {
      return res.end(JSON.stringify({ capabilities: ['completion', 'vision'], model_info: { 'fake.context_length': 8192 } }))
    }
    if (req.url === '/api/ps') {
      return res.end(JSON.stringify({ models: [{ name: 'fake:1b', size: 100, size_vram: 40 }] }))
    }
    if (req.url === '/api/chat') {
      if (seen[req.url].body.options.num_gpu === 999) {
        res.statusCode = 500
        return res.end(JSON.stringify({ error: 'CUDA out of memory' }))
      }
      res.write('{"message":{"content":"Hel')
      res.write('lo"},"done":false}\n{"message":{"content":" there"},"done":false}\n')
      return res.end('{"done":true,"eval_count":10,"eval_duration":2000000000}\n')
    }
    if (req.url === '/v1/audio/transcriptions') {
      seen[req.url] = { isForm: /multipart\/form-data/.test(req.headers['content-type']), hasModel: body.includes('whisper-1'), auth: req.headers.authorization }
      return res.end(JSON.stringify({ text: ' hello from the mic ' }))
    }
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }] }))
    if (req.url === '/v1/chat/completions') {
      res.write('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n')
      res.write('data: {"choices":[{"delta":{"content":" you"}}]}\n\ndata: [DONE]\n\n')
      return res.end()
    }
    res.statusCode = 404
    res.end('{}')
  })
})

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  store.ensureDirs()

  // settings and keys
  const settings = store.getSettings()
  assert.equal(settings.providers.ollama.enabled, true)
  settings.providers.ollama.baseUrl = base
  settings.providers.custom = { enabled: true, baseUrl: `${base}/v1` }
  store.setSettings({ providers: settings.providers })
  store.setKey('custom', 'secret-key')
  assert.equal(store.getKey('custom'), 'secret-key')
  assert.ok(!fs.readFileSync(path.join(userData, 'data', 'keys.json'), 'utf8').includes('secret-key'))
  assert.equal(store.keyStatus().status.custom, true)

  // sessions and memory
  store.saveSession({ id: 's1', title: 'One', updatedAt: 1, messages: [{ role: 'user', content: 'apple' }] })
  store.saveSession({ id: 's2', title: 'Two', updatedAt: 2, isPinned: false, messages: [] })
  assert.deepEqual(store.listSessions().map(s => s.id), ['s2', 's1'])
  assert.equal(store.getSession('s1').title, 'One')
  store.deleteSession('s2')
  assert.equal(store.listSessions().length, 1)
  assert.deepEqual(store.searchSessions('APPLE').map(h => h.id), ['s1'])
  assert.equal(store.searchSessions('pear').length, 0)
  assert.ok(store.getSettings().prompts.some(p => p.cmd === 'summarize'))

  // model advisor: task detection, auto-pick and pull suggestions
  const A = require('../src/renderer/advisor.js').KoshaAdvisor
  assert.equal(A.classifyTask('fix this python bug'), 'code')
  assert.equal(A.classifyTask('hello', true), 'vision')
  assert.equal(A.classifyTask('solve 3x + 4 = 19 step by step'), 'reasoning')
  assert.equal(A.classifyTask('draft an email to my manager about leave next week please'), 'writing')
  assert.equal(A.classifyTask('hi there'), 'quick')
  const hw = { vramMb: 8192, ramGb: 16 }
  const installed = [
    { id: 'llama3.2:3b', size: 2.0e9, detail: '3.2B' },
    { id: 'qwen2.5-coder:7b', size: 4.7e9, detail: '7.6B' },
    { id: 'llama3.1:8b', size: 4.9e9, detail: '8.0B' },
    { id: 'gemma3:27b', size: 17e9, detail: '27B' },
    { id: 'nomic-embed-text', size: 2.7e8, detail: '137M' },
  ]
  assert.equal(A.pick('code', installed, hw).model.id, 'qwen2.5-coder:7b')
  assert.equal(A.pick('quick', installed, hw).model.id, 'llama3.2:3b')
  assert.equal(A.pick('writing', installed, hw).model.id, 'llama3.1:8b') // the 27B model does not fit the GPU
  assert.equal(A.pick('vision', installed, hw).model.id, 'gemma3:27b') // the only one that reads images
  assert.equal(A.pick('vision', installed.slice(0, 3), hw), null)
  assert.equal(A.pick('reasoning', installed, hw).isSpecialist, false)
  assert.equal(A.fit(17e9, hw), 'mixed')
  assert.equal(A.fit(40e9, hw), 'no')
  assert.equal(A.suggest('code', ['qwen2.5-coder:7b'], hw).fit, 'gpu')
  assert.equal(A.suggest('vision', [], hw).name, 'llava:7b') // the largest vision model that fits 8 GB
  assert.ok(A.recommend('', [], hw).every(c => c.fitLabel !== undefined))
  store.addMemory('likes tea')
  store.addMemory('likes tea')
  assert.equal(store.getMemory().length, 1)
  assert.equal(store.removeMemory(store.getMemory()[0].id).length, 0)

  // Ollama
  assert.deepEqual(await providers.listModels('ollama'), [
    { id: 'fake:1b', size: 5, detail: '1B', capabilities: ['completion', 'vision'], contextLength: 8192 },
  ])
  await providers.chatStream({
    providerId: 'ollama', model: 'fake:1b', onDelta() {},
    messages: [{ role: 'user', content: 'look', images: ['data:image/png;base64,QUJD'] }],
  })
  assert.deepEqual(seen['/api/chat'].body.messages, [{ role: 'user', content: 'look', images: ['QUJD'] }])
  assert.equal((await providers.ollamaPs())[0].gpuPercent, 40)
  let text = ''
  const stats = await providers.chatStream({
    providerId: 'ollama', model: 'fake:1b', messages: [{ role: 'user', content: 'hi' }],
    options: { gpuMode: 'cpu', temperature: 0.5, contextLength: 4096 }, onDelta: t => (text += t),
  })
  assert.equal(text, 'Hello there')
  assert.equal(stats.tokensPerSecond, 5)
  assert.deepEqual(seen['/api/chat'].body.options, { temperature: 0.5, num_ctx: 4096, num_gpu: 0 })
  await assert.rejects(
    providers.chatStream({ providerId: 'ollama', model: 'fake:1b', messages: [], options: { gpuMode: 'gpu' }, onDelta() {} }),
    /CUDA out of memory/,
  )

  // OpenAI-compatible
  assert.deepEqual(await providers.listModels('custom'), [{ id: 'a' }, { id: 'b' }])
  assert.equal(await providers.complete({ providerId: 'custom', model: 'a', messages: [{ role: 'user', content: 'hi' }] }), 'Hi you')
  assert.equal(seen['/v1/chat/completions'].auth, 'Bearer secret-key')

  // speech-to-text and interview storage
  assert.equal(await providers.transcribe({ providerId: 'custom', model: 'whisper-1', bytes: new Uint8Array([1, 2, 3]), mime: 'audio/webm' }), 'hello from the mic')
  assert.deepEqual(seen['/v1/audio/transcriptions'], { isForm: true, hasModel: true, auth: 'Bearer secret-key' })
  await assert.rejects(providers.transcribe({ providerId: 'ollama', bytes: new Uint8Array(1) }), /OpenAI-compatible/)
  assert.equal(store.getInterview(), null)
  store.saveInterview({ id: 'i1', questions: [{ question: 'Q?' }] })
  assert.equal(store.getInterview().id, 'i1')

  // interview helpers: question parsing, scoring and the report
  const iv = require('../src/renderer/interview.js')
  const setup = { jd: 'Build APIs', resume: 'Five years of Node', topics: 'APIs', level: 'L3 (senior)', count: 3 }
  assert.ok(iv.ivQuestionPrompt(setup).includes('exactly 3 interview questions'))
  assert.deepEqual(
    iv.ivParseQuestions('<think>hmm</think>Sure:\n```json\n[{"question":"Why APIs?","topic":"APIs","type":"technical"},"What is REST?"]\n```', 5).map(q => q.question),
    ['Why APIs?', 'What is REST?'],
  )
  assert.deepEqual(
    iv.ivParseQuestions('Here are your questions:\n1. How do you version an API?\n2) What would you do if latency doubled?\n- short?', 2).map(q => q.question),
    ['How do you version an API?', 'What would you do if latency doubled?'],
  )
  assert.equal(iv.ivParseScore('**Score: 7.5/10**'), 7.5)
  assert.equal(iv.ivParseScore('Score: **8 out of 10**'), 8)
  assert.equal(iv.ivParseScore('no number here'), null)
  assert.ok(iv.ivFeedbackPrompt(setup, { question: 'Q?', answer: '' }).includes('they skipped it'))
  const report = iv.ivReportMarkdown({ setup, summary: 'Ready.', questions: [{ question: 'Q?', answer: 'A', feedback: 'Good', score: 6 }, { question: 'R?' }] })
  assert.ok(report.includes('Average score: 6.0/10') && report.includes('(skipped)'))

  // Markdown renderer escapes HTML and renders code
  global.window = {}
  require('../src/renderer/markdown.js')
  const html = global.window.renderMarkdown('# T\n<script>x</script> **b** `c`\n- one\n```js\na<b\n```')
  assert.ok(!html.includes('<script>') && html.includes('&lt;script&gt;'))
  assert.ok(html.includes('<strong>b</strong>') && html.includes('<code>c</code>') && html.includes('<li>one</li>'))
  assert.ok(html.includes('<pre>') && html.includes('a&lt;b'))

  console.log('All main-process tests passed.')
}

main()
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => {
    server.close()
    fs.rmSync(userData, { recursive: true, force: true })
  })
