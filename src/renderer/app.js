/* global kosha, renderMarkdown */
const $ = id => document.getElementById(id)
const call = (channel, ...args) => kosha.call(channel, ...args)

const RECENT_MESSAGES = 24 // how many recent messages are sent in full
const SUMMARIZE_AFTER = 30 // unsummarized messages before older ones are summarized
const KEEP_AFTER_SUMMARY = 12

const state = {
  info: null,
  settings: null,
  sessions: [],
  current: null,
  groups: [], // [{ provider, label, models, error }]
  stream: null, // { requestId, message, body }
}

const uid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
const gb = bytes => (bytes ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : '')

function showNotice(text) {
  const el = $('notice')
  el.textContent = text
  el.hidden = !text
  clearTimeout(showNotice.timer)
  if (text) showNotice.timer = setTimeout(() => (el.hidden = true), 8000)
}

// ---------- sessions ----------

function blankSession() {
  return {
    id: uid(),
    title: 'New chat',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    model: state.settings.lastModel,
    isWebOn: false,
    isMemoryOn: true,
    isPinned: false,
    summary: '',
    summarizedCount: 0,
    messages: [],
  }
}

async function saveCurrent() {
  const s = state.current
  if (!s || s.messages.length === 0) return
  s.updatedAt = Date.now()
  await call('sessions:save', s)
  await refreshSessions()
}

async function refreshSessions() {
  state.sessions = await call('sessions:list')
  renderSessions()
}

function renderSessions() {
  const query = $('search').value.trim().toLowerCase()
  const list = $('sessions')
  list.textContent = ''
  for (const s of state.sessions) {
    if (query && !`${s.title} ${s.preview}`.toLowerCase().includes(query)) continue
    const li = document.createElement('li')
    if (state.current && s.id === state.current.id) li.className = 'active'
    const name = document.createElement('span')
    name.textContent = s.title
    const pin = button('★', 'Pin', async () => {
      const full = await call('sessions:get', s.id)
      full.isPinned = !full.isPinned
      await call('sessions:save', full)
      if (state.current?.id === s.id) state.current.isPinned = full.isPinned
      await refreshSessions()
    })
    if (s.isPinned) pin.className = 'on'
    const exp = button('⤓', 'Export as Markdown', () => call('sessions:export', s.id).catch(e => showNotice(e.message)))
    const del = button('✕', 'Delete chat', async () => {
      if (!confirm(`Delete "${s.title}"? This cannot be undone.`)) return
      await call('sessions:delete', s.id)
      if (state.current?.id === s.id) newChat()
      await refreshSessions()
    })
    li.append(name, pin, exp, del)
    li.addEventListener('click', () => openSession(s.id))
    list.append(li)
  }
}

function button(text, label, onClick) {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.title = label
  b.setAttribute('aria-label', label)
  b.addEventListener('click', event => {
    event.stopPropagation()
    onClick()
  })
  return b
}

function newChat() {
  if (state.stream) return
  state.current = blankSession()
  showSession()
}

async function openSession(id) {
  if (state.stream) return
  const s = await call('sessions:get', id)
  if (!s) return
  state.current = s
  showSession()
}

function showSession() {
  const s = state.current
  $('title').value = s.title
  $('web').checked = s.isWebOn
  $('mem').checked = s.isMemoryOn
  selectModel(s.model)
  renderMessages()
  renderSessions()
  $('input').focus()
}

// ---------- models ----------

async function loadModels() {
  state.groups = await call('models:list')
  const select = $('model')
  select.textContent = ''
  let count = 0
  for (const group of state.groups) {
    const og = document.createElement('optgroup')
    og.label = group.error ? `${group.label} (unavailable)` : group.label
    for (const m of group.models) {
      const opt = document.createElement('option')
      opt.value = `${group.provider}::${m.id}`
      opt.textContent = m.detail ? `${m.id}  (${m.detail})` : m.id
      og.append(opt)
      count += 1
    }
    select.append(og)
  }
  if (count === 0) {
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = 'No models found'
    select.append(opt)
  }
  selectModel(state.current?.model || state.settings.lastModel)
  updateStatus()
}

function selectModel(model) {
  const select = $('model')
  const value = model ? `${model.provider}::${model.id}` : ''
  if (value && [...select.options].some(o => o.value === value)) select.value = value
  else if (select.options.length) select.selectedIndex = 0
  const picked = pickedModel()
  if (state.current) state.current.model = picked
  $('gpu').hidden = !picked || picked.provider !== 'ollama'
}

function pickedModel() {
  const value = $('model').value
  if (!value) return null
  const at = value.indexOf('::')
  return { provider: value.slice(0, at), id: value.slice(at + 2) }
}

// ---------- messages ----------

function renderMessages() {
  const box = $('messages')
  box.textContent = ''
  const s = state.current
  if (s.messages.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    const problems = state.groups.filter(g => g.error)
    empty.innerHTML = '<h2>What would you like to explore?</h2><p>Your chats and memory stay on this machine.</p>'
    for (const g of problems) {
      const p = document.createElement('p')
      p.textContent =
        g.provider === 'ollama'
          ? 'Ollama is not reachable. Start Ollama, then open Models to refresh.'
          : `${g.label}: ${g.error}`
      empty.append(p)
    }
    box.append(empty)
    return
  }
  s.messages.forEach((m, i) => box.append(messageEl(m, i)))
  box.scrollTop = box.scrollHeight
}

function messageEl(m, index) {
  const wrap = document.createElement('div')
  wrap.className = `msg ${m.role}${m.isError ? ' error' : ''}`
  const who = document.createElement('div')
  who.className = 'who'
  const name = document.createElement('span')
  name.textContent = m.role === 'user' ? 'You' : m.model || 'Assistant'
  who.append(name)
  who.append(button('Copy', 'Copy message', () => navigator.clipboard.writeText(m.content)))
  const isLast = index === state.current.messages.length - 1
  if (m.role === 'assistant' && isLast) who.append(button('Regenerate', 'Regenerate reply', regenerate))
  const body = document.createElement('div')
  body.className = 'body'
  fillBody(body, m)
  wrap.append(who, body)
  return wrap
}

function fillBody(body, m) {
  if (m.role === 'user' || m.isError) body.textContent = m.content
  else body.innerHTML = renderMarkdown(m.content || '…')
  if (m.sources?.length) {
    const src = document.createElement('div')
    src.className = 'sources'
    src.append('Sources: ')
    for (const s of m.sources) {
      const a = document.createElement('a')
      a.href = s.url
      a.target = '_blank'
      a.rel = 'noreferrer'
      a.textContent = s.title || s.url
      src.append(a)
    }
    body.append(src)
  }
}

// ---------- sending ----------

async function buildSystem(session, userText, sources) {
  const parts = []
  if (state.settings.systemPrompt.trim()) parts.push(state.settings.systemPrompt.trim())
  if (state.settings.memoryEnabled && session.isMemoryOn) {
    const memory = await call('memory:list')
    if (memory.length) {
      parts.push(`Things the user asked you to remember:\n${memory.map(m => `- ${m.text}`).join('\n')}`)
    }
  }
  if (session.summary) parts.push(`Summary of the earlier part of this conversation:\n${session.summary}`)
  if (session.isWebOn) {
    try {
      $('statusLeft').textContent = 'Searching the web…'
      const results = await call('web:search', userText.slice(0, 300))
      const pages = await Promise.all(
        results.slice(0, 2).map(r => call('web:read', r.url).catch(() => '')),
      )
      if (results.length) {
        sources.push(...results.map(r => ({ title: r.title, url: r.url })))
        parts.push(
          'Web search results for the user\'s latest message. Use them if relevant and cite the URL you used.\n' +
            results
              .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}${pages[i] ? `\nPage text: ${pages[i]}` : ''}`)
              .join('\n\n'),
        )
      }
    } catch (err) {
      showNotice(`Web search failed: ${err.message}`)
    }
  }
  return parts.join('\n\n')
}

async function send(text) {
  const s = state.current
  const model = pickedModel()
  if (!model) return showNotice('No model is available. Start Ollama or add a provider in Settings.')
  if (state.stream) return

  const remember = text.match(/^\/remember\s+(.+)/is)
  if (remember) {
    await call('memory:add', remember[1])
    return showNotice('Saved to memory.')
  }

  s.model = model
  s.messages.push({ role: 'user', content: text })
  if (s.title === 'New chat') {
    s.title = text.replace(/\s+/g, ' ').slice(0, 48)
    $('title').value = s.title
  }
  await reply()
}

async function regenerate() {
  const s = state.current
  if (state.stream || s.messages.at(-1)?.role !== 'assistant') return
  s.messages.pop()
  await reply()
}

async function reply() {
  const s = state.current
  const model = pickedModel()
  const lastUser = [...s.messages].reverse().find(m => m.role === 'user')
  const sources = []
  const message = { role: 'assistant', content: '', model: model.id }
  s.messages.push(message)
  renderMessages()
  const body = $('messages').lastElementChild.querySelector('.body')
  const requestId = uid()
  state.stream = { requestId, message, body }
  setBusy(true)

  const system = await buildSystem(s, lastUser?.content || '', sources)
  const history = s.messages
    .slice(0, -1)
    .slice(s.summarizedCount)
    .slice(-RECENT_MESSAGES)
    .filter(m => !m.isError)
    .map(m => ({ role: m.role, content: m.content }))
  if (sources.length) message.sources = sources
  $('statusLeft').textContent = `${model.id} is thinking…`

  try {
    await call('chat:start', {
      requestId,
      providerId: model.provider,
      model: model.id,
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...history],
      options: {
        temperature: Number(state.settings.temperature),
        contextLength: Number(state.settings.contextLength) || 0,
        gpuMode: state.settings.gpuMode,
      },
    })
  } catch (err) {
    finish({ type: 'error', text: err.message })
  }
}

let frame = 0
function onChatEvent(event) {
  const stream = state.stream
  if (!stream || event.requestId !== stream.requestId) return
  if (event.type === 'delta') {
    stream.message.content += event.text
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!state.stream) return
        const box = $('messages')
        const isAtBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80
        fillBody(stream.body, stream.message)
        if (isAtBottom) box.scrollTop = box.scrollHeight
      })
    }
  } else if (event.type === 'notice') {
    showNotice(event.text)
  } else {
    finish(event)
  }
}

async function finish(event) {
  const stream = state.stream
  if (!stream) return
  state.stream = null
  setBusy(false)
  const s = state.current
  if (event.type === 'error') {
    if (stream.message.content) stream.message.content += `\n\n[Stopped by an error: ${event.text}]`
    else Object.assign(stream.message, { content: event.text, isError: true })
  } else if (!stream.message.content) {
    s.messages.pop() // stopped before anything arrived
  }
  const tps = event.stats?.tokensPerSecond
  state.lastSpeed = tps ? `${tps.toFixed(1)} tokens/s` : ''
  renderMessages()
  await saveCurrent()
  updateStatus()
  summarizeIfLong(s)
}

// Keeps long chats inside the model's context: older messages are folded
// into a running summary that is sent in place of them.
async function summarizeIfLong(s) {
  if (s.messages.length - s.summarizedCount <= SUMMARIZE_AFTER || !s.model) return
  const upTo = s.messages.length - KEEP_AFTER_SUMMARY
  const older = s.messages
    .slice(s.summarizedCount, upTo)
    .filter(m => !m.isError)
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1500)}`)
    .join('\n')
  try {
    const summary = await call('chat:complete', {
      providerId: s.model.provider,
      model: s.model.id,
      messages: [
        {
          role: 'user',
          content:
            'Summarize this conversation in under 200 words, keeping names, decisions, facts and open questions.' +
            (s.summary ? `\n\nEarlier summary:\n${s.summary}` : '') +
            `\n\nConversation:\n${older}`,
        },
      ],
      options: { temperature: 0.2, gpuMode: state.settings.gpuMode },
    })
    if (summary.trim()) {
      s.summary = summary.trim()
      s.summarizedCount = upTo
      await call('sessions:save', s)
    }
  } catch {
    // The chat still works without a summary; it is tried again next time.
  }
}

function setBusy(isBusy) {
  $('send').textContent = isBusy ? 'Stop' : 'Send'
  $('model').disabled = isBusy
}

// ---------- status bar ----------

async function updateStatus() {
  if (state.stream) return
  const model = pickedModel()
  let left = model ? `${state.info.presets[model.provider].label} · ${model.id}` : 'No model selected'
  let right = state.lastSpeed || ''
  if (state.settings.providers.ollama.enabled) {
    try {
      const loaded = await call('ollama:ps')
      if (loaded.length) {
        right = [
          ...loaded.map(m => `${m.name}: ${m.gpuPercent}% GPU / ${100 - m.gpuPercent}% CPU, ${gb(m.size)}`),
          right,
        ].filter(Boolean).join('   ·   ')
      }
    } catch {
      left += '   ·   Ollama not running'
    }
  }
  if (state.stream) return
  $('statusLeft').textContent = left
  $('statusRight').textContent = right
}

// ---------- dialogs ----------

async function openSettings() {
  const s = state.settings
  const keys = await call('keys:status')
  $('setTheme').value = s.theme
  $('setTemp').value = s.temperature
  $('setCtx').value = s.contextLength
  $('setMem').checked = s.memoryEnabled
  $('setSystem').value = s.systemPrompt
  $('dataDir').textContent = state.info.dataDir
  $('keyHint').textContent = keys.isEncrypted
    ? 'API keys are encrypted with your operating system account and stored only on this machine.'
    : 'Warning: OS encryption is not available here, so API keys would be stored unencrypted.'
  const list = $('providerList')
  list.textContent = ''
  for (const [id, preset] of Object.entries(state.info.presets)) {
    const row = document.createElement('div')
    row.className = 'provider'
    row.dataset.id = id
    const label = document.createElement('label')
    label.className = 'toggle'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = s.providers[id].enabled
    label.append(box, ` ${preset.label}`)
    const url = document.createElement('input')
    url.value = s.providers[id].baseUrl
    url.setAttribute('aria-label', `${preset.label} address`)
    const key = document.createElement('input')
    key.type = 'password'
    key.placeholder = keys.status[id] ? 'Key saved (type to replace)' : preset.needsKey ? 'API key' : 'API key (optional)'
    key.setAttribute('aria-label', `${preset.label} API key`)
    key.hidden = id === 'ollama'
    row.append(label, url, key)
    list.append(row)
  }
  $('dlgSettings').showModal()
}

async function saveSettings() {
  const providers = {}
  for (const row of $('providerList').children) {
    const [box, url, key] = row.querySelectorAll('input')
    providers[row.dataset.id] = { enabled: box.checked, baseUrl: url.value.trim() }
    if (key.value.trim()) await call('keys:set', row.dataset.id, key.value.trim())
  }
  state.settings = await call('settings:set', {
    theme: $('setTheme').value,
    temperature: Number($('setTemp').value) || 0,
    contextLength: Number($('setCtx').value) || 0,
    memoryEnabled: $('setMem').checked,
    systemPrompt: $('setSystem').value,
    providers,
  })
  document.documentElement.dataset.theme = state.settings.theme
  $('dlgSettings').close()
  await loadModels()
  renderMessages()
}

async function openModels() {
  $('dlgModels').showModal()
  $('hardware').textContent = 'Checking hardware…'
  refreshModelLists()
  try {
    const hw = await call('hardware:info')
    const gpus = hw.gpus.map(g => (g.vramMb ? `${g.name} (${(g.vramMb / 1024).toFixed(0)} GB VRAM)` : g.name)).join(', ')
    $('hardware').textContent = `${hw.cpu}, ${hw.cores} threads · ${hw.ramGb} GB RAM · GPU: ${gpus || 'none detected'}`
  } catch {
    $('hardware').textContent = 'Hardware details are not available.'
  }
}

async function refreshModelLists() {
  await loadModels()
  const installed = $('installedList')
  installed.textContent = ''
  const ollama = state.groups.find(g => g.provider === 'ollama')
  if (!ollama || ollama.error) {
    installed.textContent = 'Ollama is not reachable. Check that it is running and enabled in Settings.'
  } else if (ollama.models.length === 0) {
    installed.textContent = 'No models installed yet. Download one below.'
  } else {
    for (const m of ollama.models) {
      const row = document.createElement('div')
      const name = document.createElement('span')
      name.innerHTML = '<b></b> <small></small>'
      name.firstChild.textContent = m.id
      name.lastChild.textContent = [m.detail, gb(m.size)].filter(Boolean).join(' · ')
      row.append(name, button('Delete', `Delete ${m.id}`, async () => {
        if (!confirm(`Delete ${m.id} from Ollama? You would need to download it again.`)) return
        await call('ollama:delete', m.id).catch(e => showNotice(e.message))
        refreshModelLists()
      }))
      installed.append(row)
    }
  }
  const loaded = $('loadedList')
  loaded.textContent = ''
  try {
    const ps = await call('ollama:ps')
    if (ps.length === 0) loaded.textContent = 'No model is loaded right now.'
    for (const m of ps) {
      const row = document.createElement('div')
      row.textContent = `${m.name}: ${m.gpuPercent}% GPU / ${100 - m.gpuPercent}% CPU, ${gb(m.size)}`
      loaded.append(row)
    }
  } catch {
    loaded.textContent = 'Not available.'
  }
}

async function pullModel() {
  const name = $('pullName').value.trim()
  if (!name) return
  $('pullBtn').disabled = true
  $('pullStatus').textContent = `Starting download of ${name}…`
  try {
    await call('ollama:pull', name)
    $('pullStatus').textContent = `${name} is ready.`
    $('pullName').value = ''
    await refreshModelLists()
  } catch (err) {
    $('pullStatus').textContent = `Download failed: ${err.message}`
  }
  $('pullBtn').disabled = false
}

async function openMemory() {
  $('dlgMemory').showModal()
  renderMemory(await call('memory:list'))
}

function renderMemory(items) {
  const list = $('memoryList')
  list.textContent = items.length ? '' : 'Nothing saved yet.'
  for (const m of items) {
    const row = document.createElement('div')
    const text = document.createElement('span')
    text.textContent = m.text
    row.append(text, button('Forget', 'Forget this fact', async () => renderMemory(await call('memory:remove', m.id))))
    list.append(row)
  }
}

// ---------- wiring ----------

function wire() {
  $('newChat').addEventListener('click', newChat)
  $('search').addEventListener('input', renderSessions)
  $('openSettings').addEventListener('click', openSettings)
  $('openModels').addEventListener('click', openModels)
  $('openMemory').addEventListener('click', openMemory)
  $('saveSettings').addEventListener('click', () => saveSettings().catch(e => showNotice(e.message)))
  $('cancelSettings').addEventListener('click', () => $('dlgSettings').close())
  $('closeModels').addEventListener('click', () => $('dlgModels').close())
  $('closeMemory').addEventListener('click', () => $('dlgMemory').close())
  $('openData').addEventListener('click', () => call('app:openDataDir'))
  $('pullBtn').addEventListener('click', pullModel)
  $('memoryAdd').addEventListener('click', async () => {
    const text = $('memoryText').value.trim()
    if (!text) return
    $('memoryText').value = ''
    renderMemory(await call('memory:add', text))
  })

  $('title').addEventListener('change', () => {
    state.current.title = $('title').value.trim() || 'New chat'
    saveCurrent()
  })
  $('model').addEventListener('change', async () => {
    const model = pickedModel()
    state.current.model = model
    $('gpu').hidden = !model || model.provider !== 'ollama'
    state.settings = await call('settings:set', { lastModel: model })
    saveCurrent()
    updateStatus()
  })
  $('gpu').addEventListener('change', async () => {
    state.settings = await call('settings:set', { gpuMode: $('gpu').value })
    showNotice('Processor mode applies the next time the model loads.')
  })
  $('web').addEventListener('change', () => {
    state.current.isWebOn = $('web').checked
    saveCurrent()
  })
  $('mem').addEventListener('change', () => {
    state.current.isMemoryOn = $('mem').checked
    saveCurrent()
  })

  const input = $('input')
  const grow = () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`
  }
  input.addEventListener('input', grow)
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      $('composer').requestSubmit()
    }
  })
  $('composer').addEventListener('submit', event => {
    event.preventDefault()
    if (state.stream) return call('chat:stop', state.stream.requestId)
    const text = input.value.trim()
    if (!text) return
    input.value = ''
    grow()
    send(text).catch(e => showNotice(e.message))
  })

  $('messages').addEventListener('click', event => {
    if (!event.target.classList.contains('copy')) return
    navigator.clipboard.writeText(event.target.nextElementSibling.textContent)
    event.target.textContent = 'Copied'
    setTimeout(() => (event.target.textContent = 'Copy'), 1200)
  })

  kosha.on('chat:event', onChatEvent)
  kosha.on('ollama:pullProgress', p => {
    $('pullStatus').textContent = `${p.name}: ${p.status}${p.percent !== undefined ? ` ${p.percent}%` : ''}`
  })
}

async function init() {
  state.info = await call('app:info')
  state.settings = await call('settings:get')
  document.documentElement.dataset.theme = state.settings.theme
  $('gpu').value = state.settings.gpuMode
  wire()
  state.current = blankSession()
  await loadModels()
  await refreshSessions()
  showSession()
  setInterval(updateStatus, 6000)
}

init().catch(err => showNotice(`KoshaAI could not start: ${err.message}`))
