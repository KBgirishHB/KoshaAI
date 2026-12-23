/* global kosha, renderMarkdown, KoshaAdvisor */
const $ = id => document.getElementById(id)
const call = (channel, ...args) => kosha.call(channel, ...args)
const A = KoshaAdvisor

const RECENT_MESSAGES = 24 // how many recent messages are sent in full
const SUMMARIZE_AFTER = 30 // unsummarized messages before older ones are summarized
const KEEP_AFTER_SUMMARY = 12
const MAX_ATTACHMENTS = 6
const MAX_FILE_CHARS = 40000

const state = {
  info: null,
  settings: null,
  sessions: [],
  current: null,
  groups: [], // [{ provider, label, models, error }]
  streams: new Map(), // requestId -> { target, body, provider }
  hw: null, // { vramMb, ramGb } once known
  hits: null, // Map of chat id -> snippet while a search is active
  attachments: [], // files waiting to be sent with the next message
  editing: null, // { index } while an earlier message is being edited
  collapsed: new Set(), // folder names folded in the sidebar
  tipped: new Set(), // advice already shown, so it is not repeated
  autoNote: '',
  lastSpeed: '',
}

const uid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
const gb = bytes => (bytes ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : '')
const isBusy = () => state.streams.size > 0
const short = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

function showNotice(text, actions = []) {
  const el = $('notice')
  el.textContent = text
  for (const a of actions) {
    el.append(' ', button(a.label, a.label, () => {
      el.hidden = true
      a.run()
    }))
  }
  el.hidden = !text
  clearTimeout(showNotice.timer)
  if (text) showNotice.timer = setTimeout(() => (el.hidden = true), actions.length ? 20000 : 8000)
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

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

// ---------- sessions ----------

function blankSession() {
  return {
    id: uid(),
    title: 'New chat',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    model: state.settings.lastModel,
    isAutoModel: Boolean(state.settings.autoModel),
    compareModel: null,
    assistantId: '',
    folder: '',
    isWebOn: false,
    isMemoryOn: true,
    isPinned: false,
    summary: '',
    summarizedCount: 0,
    apiUsage: { in: 0, out: 0 },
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

// Changes a saved chat from the sidebar without opening it.
async function patchSession(id, patch) {
  const full = await call('sessions:get', id)
  if (!full) return
  Object.assign(full, patch)
  await call('sessions:save', full)
  if (state.current?.id === id) Object.assign(state.current, patch)
  await refreshSessions()
}

function sessionRow(s, snippet) {
  const li = el('li', state.current && s.id === state.current.id ? 'active' : '')
  const pin = button('★', s.isPinned ? 'Unpin' : 'Pin', () => patchSession(s.id, { isPinned: !s.isPinned }))
  if (s.isPinned) pin.className = 'on'
  const move = button('▤', 'Move to folder', () => openFolder(s))
  const exp = button('⤓', 'Export as Markdown', () => call('sessions:export', s.id).catch(e => showNotice(e.message)))
  const del = button('✕', 'Delete chat', async () => {
    if (!confirm(`Delete "${s.title}"? This cannot be undone.`)) return
    await call('sessions:delete', s.id)
    if (state.current?.id === s.id) newChat()
    await refreshSessions()
  })
  li.append(el('span', '', s.title), pin, move, exp, del)
  if (snippet) li.append(el('small', '', snippet))
  li.addEventListener('click', () => openSession(s.id))
  return li
}

function renderSessions() {
  const list = $('sessions')
  list.textContent = ''
  if (state.hits) {
    const found = state.sessions.filter(s => state.hits.has(s.id))
    list.append(el('li', 'section', found.length ? `${found.length} matching chats` : 'No chats match'))
    for (const s of found) list.append(sessionRow(s, state.hits.get(s.id)))
    return
  }
  const pinned = state.sessions.filter(s => s.isPinned)
  const rest = state.sessions.filter(s => !s.isPinned)
  const folders = [...new Set(rest.map(s => s.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const loose = rest.filter(s => !s.folder)
  const section = (name, items, isFoldable) => {
    const isClosed = isFoldable && state.collapsed.has(name)
    const head = el('li', 'section', `${isFoldable ? (isClosed ? '▸ ' : '▾ ') : ''}${name}${isFoldable ? `  (${items.length})` : ''}`)
    if (isFoldable) {
      head.classList.add('fold')
      head.addEventListener('click', () => {
        if (isClosed) state.collapsed.delete(name)
        else state.collapsed.add(name)
        renderSessions()
      })
    }
    list.append(head)
    if (!isClosed) for (const s of items) list.append(sessionRow(s))
  }
  if (pinned.length) section('Pinned', pinned, false)
  for (const f of folders) section(f, rest.filter(s => s.folder === f), true)
  if (loose.length && (pinned.length || folders.length)) section('Chats', loose, false)
  else for (const s of loose) list.append(sessionRow(s))
}

let searchTimer = 0
function onSearch() {
  clearTimeout(searchTimer)
  const query = $('search').value.trim()
  if (!query) {
    state.hits = null
    return renderSessions()
  }
  searchTimer = setTimeout(async () => {
    const hits = await call('sessions:search', query).catch(() => [])
    if ($('search').value.trim() !== query) return
    state.hits = new Map(hits.map(h => [h.id, h.snippet]))
    renderSessions()
  }, 200)
}

function openFolder(s) {
  state.folderFor = s.id
  $('folderName').value = s.folder || ''
  const options = $('folderOptions')
  options.textContent = ''
  for (const f of new Set(state.sessions.map(x => x.folder).filter(Boolean))) {
    const o = el('option')
    o.value = f
    options.append(o)
  }
  $('dlgFolder').showModal()
}

function newChat() {
  if (isBusy()) return
  state.current = blankSession()
  showSession()
}

async function openSession(id) {
  if (isBusy()) return
  const s = await call('sessions:get', id)
  if (!s) return
  state.current = { ...blankSession(), ...s }
  showSession()
}

function showSession() {
  const s = state.current
  state.editing = null
  state.attachments = []
  state.autoNote = ''
  $('title').value = s.title
  $('web').checked = s.isWebOn
  $('mem').checked = s.isMemoryOn
  $('auto').checked = s.isAutoModel
  fillAssistants()
  selectModel(s.model)
  selectCompare(s.compareModel)
  renderChips()
  renderMessages()
  renderSessions()
  updateMeter()
  $('input').focus()
}

// Copies the chat up to (not including) `count` messages into a new chat.
async function branch(count, label) {
  const s = state.current
  await saveCurrent()
  const copy = structuredClone(s)
  Object.assign(copy, {
    id: uid(),
    title: `${s.title} (${label})`.slice(0, 80),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    branchOf: s.id,
    isPinned: false,
    messages: copy.messages.slice(0, count),
  })
  if (copy.summarizedCount > count) Object.assign(copy, { summary: '', summarizedCount: 0 })
  state.current = copy
}

// ---------- models ----------

const modelValue = model => (model ? `${model.provider}::${model.id}` : '')
const parseModel = value => {
  if (!value) return null
  const at = value.indexOf('::')
  return { provider: value.slice(0, at), id: value.slice(at + 2) }
}
const localModels = () => state.groups.find(g => g.provider === 'ollama' && !g.error)?.models || []

function fillModelSelect(select, firstLabel) {
  select.textContent = ''
  if (firstLabel !== undefined) {
    const none = el('option', '', firstLabel)
    none.value = ''
    select.append(none)
  }
  let count = 0
  for (const group of state.groups) {
    const og = document.createElement('optgroup')
    og.label = group.error ? `${group.label} (unavailable)` : group.label
    for (const m of group.models) {
      if (A.traits(m).isEmbedding) continue
      const opt = el('option', '', m.detail ? `${m.id}  (${m.detail})` : m.id)
      opt.value = `${group.provider}::${m.id}`
      og.append(opt)
      count += 1
    }
    select.append(og)
  }
  return count
}

async function loadModels() {
  state.groups = await call('models:list')
  if (fillModelSelect($('model')) === 0) {
    const opt = el('option', '', 'No models found')
    opt.value = ''
    $('model').append(opt)
  }
  fillModelSelect($('compare'), 'Compare: off')
  fillModelSelect($('asModel'), 'Any model')
  selectModel(state.current?.model || state.settings.lastModel)
  selectCompare(state.current?.compareModel)
  updateStatus()
}

function selectModel(model) {
  const select = $('model')
  const value = modelValue(model)
  if (value && [...select.options].some(o => o.value === value)) select.value = value
  else if (select.options.length) select.selectedIndex = 0
  const picked = pickedModel()
  if (state.current) state.current.model = picked
  $('gpu').hidden = !picked || picked.provider !== 'ollama'
}

function selectCompare(model) {
  const select = $('compare')
  const value = modelValue(model)
  select.value = value && [...select.options].some(o => o.value === value) ? value : ''
  if (state.current) state.current.compareModel = parseModel(select.value)
}

const pickedModel = () => parseModel($('model').value)

// Offers to download the model that suits a task best on this machine.
function offerPull(task, isBlocking) {
  const key = `pull:${task}`
  if (state.tipped.has(key) && !isBlocking) return
  const c = A.suggest(task, localModels().map(m => m.id), state.hw)
  const need = A.TASKS[task].toLowerCase()
  if (!c) {
    if (isBlocking) showNotice(`No installed model can handle ${need}.`)
    return
  }
  state.tipped.add(key)
  const where = c.fitLabel ? `, ${c.fitLabel.toLowerCase()} here` : ''
  showNotice(
    isBlocking
      ? `No installed model can handle ${need}. Suggested: ${c.name} (about ${c.gb} GB${where}).`
      : `For ${need}, ${c.name} (about ${c.gb} GB${where}) would suit better than your installed models.`,
    [{
      label: `Pull ${c.name}`,
      run: () => {
        openModels()
        $('pullName').value = c.name
        pullModel()
      },
    }],
  )
}

// Decides which model answers this message. In Auto mode the best installed
// local model for the task is chosen; in manual mode the user's choice is
// kept and a tip is shown when something else would suit better.
function chooseModel(task) {
  const s = state.current
  const local = localModels()
  let model = pickedModel()
  state.autoNote = ''
  if (s.isAutoModel && local.length) {
    const best = A.pick(task, local, state.hw)
    if (!best) {
      offerPull(task, true)
      return null
    }
    model = { provider: 'ollama', id: best.model.id }
    selectModel(model)
    state.autoNote = `Auto chose ${best.model.id} for ${A.TASKS[task].toLowerCase()}`
    if (!best.isSpecialist) offerPull(task)
  } else if (model?.provider === 'ollama') {
    const info = local.find(m => m.id === model.id)
    const best = A.pick(task, local, state.hw)
    if (!info) return model
    const isMuchBetter = best && best.model.id !== info.id && best.score - A.score(task, info, state.hw) >= 15
    if (isMuchBetter && !state.tipped.has(`switch:${task}`)) {
      state.tipped.add(`switch:${task}`)
      showNotice(`Tip: ${best.model.id} suits ${A.TASKS[task].toLowerCase()} better than ${info.id}.`, [
        { label: 'Use it', run: () => { selectModel({ provider: 'ollama', id: best.model.id }); saveCurrent(); updateStatus() } },
        { label: 'Always pick for me', run: () => { $('auto').checked = true; $('auto').dispatchEvent(new Event('change')) } },
      ])
    } else if (!best || !best.isSpecialist) {
      offerPull(task, false)
    }
  }
  return model
}

// ---------- assistants and prompts ----------

const currentAssistant = () => state.settings.assistants.find(a => a.id === state.current?.assistantId) || null

function fillAssistants() {
  const select = $('assistant')
  select.textContent = ''
  const none = el('option', '', 'No assistant')
  none.value = ''
  select.append(none)
  for (const a of state.settings.assistants) {
    const opt = el('option', '', a.name)
    opt.value = a.id
    select.append(opt)
  }
  select.value = currentAssistant() ? state.current.assistantId : ''
}

function useAssistant(id) {
  const s = state.current
  s.assistantId = id
  $('assistant').value = id
  const a = currentAssistant()
  if (a?.model) {
    s.isAutoModel = false
    $('auto').checked = false
    selectModel(a.model)
  }
  saveCurrent()
  updateMeter()
}

// Turns "/summarize some text" into the saved prompt with the text filled in.
function expandPrompt(text) {
  const m = /^\/([\w-]+)\s*([\s\S]*)$/.exec(text)
  if (!m) return text
  const prompt = state.settings.prompts.find(p => p.cmd === m[1].toLowerCase())
  if (!prompt) return text
  return prompt.text.includes('{input}') ? prompt.text.replaceAll('{input}', m[2]) : `${prompt.text}\n\n${m[2]}`.trim()
}

let slashIndex = 0
function slashOptions() {
  const m = /^\/([\w-]*)$/.exec($('input').value)
  if (!m) return []
  const all = [{ cmd: 'remember', text: 'Save a fact to long-term memory' }, ...state.settings.prompts]
  return all.filter(p => p.cmd.startsWith(m[1].toLowerCase()))
}

function renderSlash() {
  const box = $('slash')
  const options = slashOptions()
  box.hidden = options.length === 0
  box.textContent = ''
  slashIndex = Math.min(slashIndex, Math.max(0, options.length - 1))
  options.forEach((p, i) => {
    const row = el('div', i === slashIndex ? 'on' : '')
    row.append(el('b', '', `/${p.cmd}`), el('small', '', p.text.replace(/\s+/g, ' ').slice(0, 70)))
    row.addEventListener('mousedown', event => {
      event.preventDefault()
      pickSlash(p.cmd)
    })
    box.append(row)
  })
}

function pickSlash(cmd) {
  const input = $('input')
  input.value = `/${cmd} `
  $('slash').hidden = true
  input.focus()
  updateMeter()
}

// ---------- attachments ----------

const readDataUrl = file =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

async function addFiles(files) {
  for (const f of files) {
    if (state.attachments.length >= MAX_ATTACHMENTS) {
      showNotice(`Up to ${MAX_ATTACHMENTS} attachments per message.`)
      break
    }
    const name = f.name || 'pasted image'
    try {
      if (f.type.startsWith('image/')) {
        if (f.size > 8 * 1024 * 1024) {
          showNotice(`${name} is larger than 8 MB.`)
          continue
        }
        state.attachments.push({ name, kind: 'image', dataUrl: await readDataUrl(f) })
      } else {
        if (f.size > 2 * 1024 * 1024) {
          showNotice(`${name} is larger than 2 MB.`)
          continue
        }
        const text = await f.text()
        if (text.includes('\u0000')) {
          showNotice(`${name} is not a text file. PDF and Office files are not supported yet.`)
          continue
        }
        if (text.length > MAX_FILE_CHARS) showNotice(`${name} is long, so only the first ${MAX_FILE_CHARS} characters are attached.`)
        state.attachments.push({ name, kind: 'text', text: text.slice(0, MAX_FILE_CHARS) })
      }
    } catch (err) {
      showNotice(`Could not read ${name}: ${err.message}`)
    }
  }
  renderChips()
  updateMeter()
}

function renderChips() {
  const box = $('chips')
  box.textContent = ''
  if (state.editing) {
    const chip = el('span', 'chip edit', 'Editing an earlier message. Sending keeps the original chat and continues in a branch.')
    chip.append(button('Cancel', 'Cancel editing', () => {
      state.editing = null
      state.attachments = []
      $('input').value = ''
      renderChips()
      updateMeter()
    }))
    box.append(chip)
  }
  state.attachments.forEach((a, i) => {
    const chip = el('span', 'chip')
    if (a.kind === 'image') {
      const img = el('img')
      img.src = a.dataUrl
      img.alt = ''
      chip.append(img)
    }
    chip.append(a.name, button('✕', `Remove ${a.name}`, () => {
      state.attachments.splice(i, 1)
      renderChips()
      updateMeter()
    }))
    box.append(chip)
  })
  box.hidden = box.childElementCount === 0
}

// The form a message takes when it is sent to a model.
function toWire(m) {
  let content = m.content || ''
  const images = []
  for (const a of m.attachments || []) {
    if (a.kind === 'image') images.push(a.dataUrl)
    else content += `\n\n[Attached file: ${a.name}]\n\`\`\`\n${a.text}\n\`\`\``
  }
  return images.length ? { role: m.role, content, images } : { role: m.role, content }
}

// ---------- messages ----------

const STARTERS = [
  'Explain how a neural network learns, in simple terms',
  'Write a Python function that removes duplicates from a list',
  'Draft a polite email asking for a deadline extension',
  'Give me a 3-day plan to learn the basics of SQL',
]

function renderMessages() {
  const box = $('messages')
  box.textContent = ''
  const s = state.current
  if (s.messages.length === 0) {
    const empty = el('div', 'empty')
    empty.append(el('h2', '', 'What would you like to explore?'), el('p', '', 'Your chats and memory stay on this machine.'))
    for (const g of state.groups.filter(x => x.error)) {
      empty.append(el('p', '', g.provider === 'ollama'
        ? 'Ollama is not reachable. Start Ollama, then open Models to refresh.'
        : `${g.label}: ${g.error}`))
    }
    const starters = el('div', 'starters')
    for (const text of STARTERS) {
      starters.append(button(text, 'Use this as your message', () => {
        $('input').value = text
        $('input').focus()
        updateMeter()
      }))
    }
    empty.append(starters)
    box.append(empty)
    return
  }
  s.messages.forEach((m, i) => box.append(messageEl(m, i)))
  box.scrollTop = box.scrollHeight
}

function answerParts(target, index, slot) {
  const s = state.current
  const m = s.messages[index]
  const who = el('div', 'who')
  who.append(el('span', '', m.role === 'user' ? 'You' : target.model || 'Assistant'))
  who.append(button('Copy', 'Copy message', () => navigator.clipboard.writeText(target.content)))
  if (m.role === 'user') who.append(button('Edit', 'Edit and resend as a new branch', () => startEdit(index)))
  if (m.alt) who.append(button('Keep this', 'Keep this answer and drop the other', () => keepAnswer(index, slot)))
  if (slot === 'main') {
    who.append(button('Branch', 'Continue from here in a new chat', async () => {
      if (isBusy()) return
      await branch(index + 1, 'branch')
      await saveCurrent()
      showSession()
    }))
    if (m.role === 'assistant' && index === s.messages.length - 1) who.append(button('Regenerate', 'Regenerate reply', regenerate))
  }
  const body = el('div', 'body')
  fillBody(body, target)
  return [who, body]
}

function messageEl(m, index) {
  const wrap = el('div', `msg ${m.role}`)
  if (!m.alt) {
    wrap.append(...answerParts(m, index, 'main'))
    return wrap
  }
  wrap.classList.add('pair')
  const cols = el('div', 'cols')
  for (const [target, slot] of [[m, 'main'], [m.alt, 'alt']]) {
    const col = el('div', 'col')
    col.append(...answerParts(target, index, slot))
    cols.append(col)
  }
  wrap.append(cols)
  return wrap
}

function fillBody(body, m) {
  body.classList.toggle('err', Boolean(m.isError))
  if (m.role === 'user' || m.isError) body.textContent = m.content
  else body.innerHTML = renderMarkdown(m.content || '…')
  if (m.attachments?.length) {
    const files = el('div', 'files')
    for (const a of m.attachments) {
      if (a.kind === 'image') {
        const img = el('img')
        img.src = a.dataUrl
        img.alt = a.name
        files.append(img)
      } else {
        files.append(el('span', 'chip', a.name))
      }
    }
    body.append(files)
  }
  if (m.sources?.length) {
    const src = el('div', 'sources', 'Sources: ')
    for (const s of m.sources) {
      const a = el('a', '', s.title || s.url)
      a.href = s.url
      a.target = '_blank'
      a.rel = 'noreferrer'
      src.append(a)
    }
    body.append(src)
  }
}

function startEdit(index) {
  if (isBusy()) return
  const m = state.current.messages[index]
  state.editing = { index }
  state.attachments = structuredClone(m.attachments || [])
  $('input').value = m.content
  $('input').focus()
  renderChips()
  updateMeter()
}

async function keepAnswer(index, slot) {
  if (isBusy()) return
  const m = state.current.messages[index]
  if (slot === 'alt') Object.assign(m, { content: m.alt.content, model: m.alt.model, isError: m.alt.isError })
  delete m.alt
  renderMessages()
  await saveCurrent()
}

// ---------- sending ----------

async function buildSystem(session, userText, sources) {
  const parts = []
  if (state.settings.systemPrompt.trim()) parts.push(state.settings.systemPrompt.trim())
  const assistant = currentAssistant()
  if (assistant?.system.trim()) parts.push(assistant.system.trim())
  if (state.settings.memoryEnabled && session.isMemoryOn) {
    const memory = await call('memory:list')
    if (memory.length) {
      parts.push(`Things the user asked you to remember:\n${memory.map(m => `- ${m.text}`).join('\n')}`)
    }
  }
  if (session.summary) parts.push(`Summary of the earlier part of this conversation:\n${session.summary}`)
  if (session.isWebOn && userText.trim()) {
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

// Returns true when the message was accepted, so the composer can be cleared.
async function send(rawText) {
  if (isBusy()) return false
  const remember = rawText.match(/^\/remember\s+(.+)/is)
  if (remember) {
    await call('memory:add', remember[1])
    showNotice('Saved to memory.')
    return true
  }
  const text = expandPrompt(rawText)
  const attachments = state.attachments
  if (!text && !attachments.length) return false
  const task = A.classifyTask(text, attachments.some(a => a.kind === 'image'))
  const model = chooseModel(task)
  if (!model) {
    if ($('notice').hidden) showNotice('No model is available. Start Ollama or add a provider in Settings.')
    return false
  }
  if (state.editing) await branch(state.editing.index, 'edited')
  const s = state.current
  s.model = model
  const message = { role: 'user', content: text }
  if (attachments.length) message.attachments = attachments
  s.messages.push(message)
  if (s.title === 'New chat') s.title = (text || attachments[0].name).replace(/\s+/g, ' ').slice(0, 48)
  $('title').value = s.title
  state.editing = null
  state.attachments = []
  renderChips()
  reply().catch(e => showNotice(e.message))
  return true
}

async function regenerate() {
  const s = state.current
  if (isBusy() || s.messages.at(-1)?.role !== 'assistant') return
  s.messages.pop()
  await reply()
}

async function reply() {
  const s = state.current
  const model = s.model || pickedModel()
  const second = s.compareModel && modelValue(s.compareModel) !== modelValue(model) ? s.compareModel : null
  const lastUser = [...s.messages].reverse().find(m => m.role === 'user')
  const sources = []
  const message = { role: 'assistant', content: '', model: model.id }
  if (second) message.alt = { role: 'assistant', content: '', model: second.id }
  s.messages.push(message)
  renderMessages()
  const bodies = $('messages').lastElementChild.querySelectorAll('.who + .body')
  const runs = [{ model, target: message, body: bodies[0] }]
  if (second) runs.push({ model: second, target: message.alt, body: bodies[1] })
  for (const run of runs) {
    run.requestId = uid()
    run.provider = run.model.provider
    state.streams.set(run.requestId, run)
  }
  setBusy(true)

  const system = await buildSystem(s, lastUser?.content || '', sources)
  const history = s.messages
    .slice(0, -1)
    .slice(s.summarizedCount)
    .slice(-RECENT_MESSAGES)
    .filter(m => !m.isError)
    .map(toWire)
  if (sources.length) message.sources = sources
  const messages = [...(system ? [{ role: 'system', content: system }] : []), ...history]
  const promptEstimate = Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4)
  const assistant = currentAssistant()
  const temperature = Number(assistant?.temperature ?? state.settings.temperature)
  $('statusLeft').textContent = `${runs.map(r => r.model.id).join(' and ')} ${runs.length > 1 ? 'are' : 'is'} thinking…`

  await Promise.all(runs.map(async run => {
    run.promptEstimate = promptEstimate
    try {
      await call('chat:start', {
        requestId: run.requestId,
        providerId: run.model.provider,
        model: run.model.id,
        messages,
        options: {
          temperature,
          contextLength: Number(state.settings.contextLength) || 0,
          gpuMode: state.settings.gpuMode,
        },
      })
    } catch (err) {
      finish({ requestId: run.requestId, type: 'error', text: err.message })
    }
  }))
}

let frame = 0
function onChatEvent(event) {
  const stream = state.streams.get(event.requestId)
  if (!stream) return
  if (event.type === 'delta') {
    stream.target.content += event.text
    stream.isDirty = true
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        const box = $('messages')
        const isAtBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80
        for (const st of state.streams.values()) {
          if (!st.isDirty) continue
          st.isDirty = false
          fillBody(st.body, st.target)
        }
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
  const stream = state.streams.get(event.requestId)
  if (!stream) return
  state.streams.delete(event.requestId)
  const s = state.current
  const target = stream.target
  if (event.type === 'error') {
    if (target.content) target.content += `\n\n[Stopped by an error: ${event.text}]`
    else Object.assign(target, { content: event.text, isError: true })
  } else if (stream.provider !== 'ollama' && target.content) {
    s.apiUsage ||= { in: 0, out: 0 }
    s.apiUsage.in += stream.promptEstimate || 0
    s.apiUsage.out += Math.ceil(target.content.length / 4)
  }
  const tps = event.stats?.tokensPerSecond
  if (tps) state.lastSpeed = `${tps.toFixed(1)} tokens/s`
  if (isBusy()) return fillBody(stream.body, target) // the other compare answer is still arriving

  setBusy(false)
  const message = s.messages.at(-1)
  if (message.alt) {
    const { alt } = message
    const isMainUseless = !message.content || message.isError
    if (!alt.content) delete message.alt
    else if (isMainUseless && !alt.isError) {
      Object.assign(message, { content: alt.content, model: alt.model, isError: false })
      delete message.alt
    }
  }
  if (!message.content) s.messages.pop() // stopped before anything arrived
  renderMessages()
  await saveCurrent()
  updateStatus()
  updateMeter()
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

function setBusy(isOn) {
  $('send').textContent = isOn ? 'Stop' : 'Send'
  for (const id of ['model', 'compare', 'assistant', 'auto']) $(id).disabled = isOn
}

// ---------- status bar ----------

async function updateStatus() {
  if (isBusy()) return
  const model = pickedModel()
  let left = model ? `${state.info.presets[model.provider].label} · ${model.id}` : 'No model selected'
  if (state.autoNote) left += `   ·   ${state.autoNote}`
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
  if (isBusy()) return
  $('statusLeft').textContent = left
  $('statusRight').textContent = right
}

// Rough size of what the next message would send: about four characters per token.
function estimateTokens() {
  const s = state.current
  if (!s) return 0
  let chars = state.settings.systemPrompt.length + (currentAssistant()?.system.length || 0) + s.summary.length
  let images = 0
  const count = m => {
    chars += (m.content || '').length
    for (const a of m.attachments || []) {
      if (a.kind === 'image') images += 1
      else chars += a.text.length
    }
  }
  s.messages.slice(s.summarizedCount).slice(-RECENT_MESSAGES).filter(m => !m.isError).forEach(count)
  count({ content: $('input').value, attachments: state.attachments })
  return Math.ceil(chars / 4) + images * 600
}

function updateMeter() {
  const meter = $('meter')
  const model = pickedModel()
  const s = state.current
  if (!model || !s) return (meter.textContent = '')
  const used = estimateTokens()
  const isLocal = model.provider === 'ollama'
  const windowSize = isLocal ? Number(state.settings.contextLength) || 4096 : 0
  const percent = windowSize ? Math.min(999, Math.round((used / windowSize) * 100)) : 0
  let text = windowSize ? `Context ~${short(used)} / ${short(windowSize)} tokens (${percent}%)` : `Context ~${short(used)} tokens`
  const usage = s.apiUsage || { in: 0, out: 0 }
  const { priceIn, priceOut } = state.settings
  if (isLocal) text += ' · local, free'
  else if (priceIn || priceOut) text += ` · ~$${((usage.in * priceIn + usage.out * priceOut) / 1e6).toFixed(4)} this chat`
  else if (usage.in + usage.out) text += ` · ~${short(usage.in + usage.out)} API tokens this chat`
  meter.textContent = text
  meter.className = percent > 90 ? 'full' : ''
  meter.title = windowSize
    ? 'Estimate of what the next message sends. Set the window with Context length in Settings (Ollama defaults to about 4,096). Long chats are summarized automatically.'
    : 'Estimate of what the next message sends. Set API prices in Settings to see the cost.'
}

// ---------- dialogs ----------

async function openSettings() {
  const s = state.settings
  const keys = await call('keys:status')
  $('setTheme').value = s.theme
  $('setTemp').value = s.temperature
  $('setCtx').value = s.contextLength
  $('setMem').checked = s.memoryEnabled
  $('setPriceIn').value = s.priceIn
  $('setPriceOut').value = s.priceOut
  const stt = $('setStt')
  stt.textContent = ''
  for (const [id, label] of [['', 'Off'], ...Object.entries(state.info.presets).filter(([, p]) => p.kind === 'openai').map(([id, p]) => [id, p.label])]) {
    const opt = el('option', '', label)
    opt.value = id
    stt.append(opt)
  }
  stt.value = s.sttProvider || ''
  $('setSttModel').value = s.sttModel || ''
  $('setSystem').value = s.systemPrompt
  $('dataDir').textContent = state.info.dataDir
  $('keyHint').textContent = keys.isEncrypted
    ? 'API keys are encrypted with your operating system account and stored only on this machine.'
    : 'Warning: OS encryption is not available here, so API keys would be stored unencrypted.'
  const list = $('providerList')
  list.textContent = ''
  for (const [id, preset] of Object.entries(state.info.presets)) {
    const row = el('div', 'provider')
    row.dataset.id = id
    const label = el('label', 'toggle')
    const box = el('input')
    box.type = 'checkbox'
    box.checked = s.providers[id].enabled
    label.append(box, ` ${preset.label}`)
    const url = el('input')
    url.value = s.providers[id].baseUrl
    url.setAttribute('aria-label', `${preset.label} address`)
    const key = el('input')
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
    priceIn: Number($('setPriceIn').value) || 0,
    priceOut: Number($('setPriceOut').value) || 0,
    sttProvider: $('setStt').value,
    sttModel: $('setSttModel').value.trim() || 'whisper-1',
    systemPrompt: $('setSystem').value,
    providers,
  })
  document.documentElement.dataset.theme = state.settings.theme
  $('dlgSettings').close()
  await loadModels()
  renderMessages()
  updateMeter()
}

async function loadHardware() {
  try {
    const hw = await call('hardware:info')
    state.hw = A.hwOf(hw)
    const gpus = hw.gpus.map(g => (g.vramMb ? `${g.name} (${(g.vramMb / 1024).toFixed(0)} GB)` : g.name)).join(', ')
    $('hardware').textContent = `${hw.cpu}, ${hw.cores} threads · ${hw.ramGb} GB RAM · GPU: ${gpus || 'none detected'}`
  } catch {
    $('hardware').textContent = 'Hardware details are not available.'
  }
}

async function openModels() {
  if (!$('dlgModels').open) $('dlgModels').showModal()
  if (!state.hw) $('hardware').textContent = 'Checking hardware…'
  await Promise.all([refreshModelLists(), loadHardware()])
  renderLibrary()
}

function renderLibrary() {
  const list = $('libraryList')
  list.textContent = ''
  const installed = localModels().map(m => m.id)
  for (const c of A.recommend($('libTask').value, installed, state.hw)) {
    const row = el('div')
    const name = el('span')
    name.append(el('b', '', c.name), el('small', '', `  about ${c.gb} GB · ${c.note}`))
    row.append(name)
    if (c.fitLabel) row.append(el('em', `fit ${c.fit}`, c.fitLabel))
    if (c.isInstalled) row.append(el('em', 'fit', 'Installed'))
    else {
      row.append(button('Pull', `Download ${c.name}`, () => {
        $('pullName').value = c.name
        pullModel()
      }))
    }
    list.append(row)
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
    installed.textContent = 'No models installed yet. Pick one from the library below.'
  } else {
    for (const m of ollama.models) {
      const row = el('div')
      const name = el('span')
      const t = A.traits(m)
      const good = [t.isVision && 'images', t.isCode && 'coding', t.isThinking && 'reasoning', t.isEmbedding && 'embeddings only'].filter(Boolean)
      name.append(el('b', '', m.id), el('small', '', `  ${[m.detail, gb(m.size), good.length ? `good at ${good.join(', ')}` : ''].filter(Boolean).join(' · ')}`))
      row.append(name)
      const label = A.FIT_LABEL[A.fit(m.size, state.hw)]
      if (label) row.append(el('em', `fit ${A.fit(m.size, state.hw)}`, label))
      row.append(button('Delete', `Delete ${m.id}`, async () => {
        if (!confirm(`Delete ${m.id} from Ollama? You would need to download it again.`)) return
        await call('ollama:delete', m.id).catch(e => showNotice(e.message))
        await refreshModelLists()
        renderLibrary()
      }))
      installed.append(row)
    }
  }
  const loaded = $('loadedList')
  loaded.textContent = ''
  try {
    const ps = await call('ollama:ps')
    if (ps.length === 0) loaded.textContent = 'No model is loaded right now.'
    for (const m of ps) loaded.append(el('div', '', `${m.name}: ${m.gpuPercent}% GPU / ${100 - m.gpuPercent}% CPU, ${gb(m.size)}`))
  } catch {
    loaded.textContent = 'Not available.'
  }
}

async function pullModel() {
  const name = $('pullName').value.trim()
  if (!name || $('pullBtn').disabled) return
  $('pullBtn').disabled = true
  $('pullStatus').textContent = `Starting download of ${name}…`
  $('pullStatus').scrollIntoView({ block: 'nearest' })
  try {
    await call('ollama:pull', name)
    $('pullStatus').textContent = `${name} is ready.`
    $('pullName').value = ''
    await refreshModelLists()
    renderLibrary()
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
    const row = el('div')
    row.append(el('span', '', m.text), button('Forget', 'Forget this fact', async () => renderMemory(await call('memory:remove', m.id))))
    list.append(row)
  }
}

// ---------- library: assistants and prompts ----------

let editingAssistant = ''

function openLibrary() {
  clearAssistantForm()
  renderLibraryLists()
  $('dlgLibrary').showModal()
}

function clearAssistantForm() {
  editingAssistant = ''
  for (const id of ['asName', 'asSystem', 'asTemp', 'asModel']) $(id).value = ''
}

async function saveLibrary(patch) {
  state.settings = await call('settings:set', patch)
  renderLibraryLists()
  fillAssistants()
  updateMeter()
}

function renderLibraryLists() {
  const assistants = $('assistantList')
  assistants.textContent = state.settings.assistants.length ? '' : 'No assistants yet.'
  for (const a of state.settings.assistants) {
    const row = el('div')
    const name = el('span')
    name.append(el('b', '', a.name), el('small', '', `  ${a.system.replace(/\s+/g, ' ').slice(0, 80)}`))
    row.append(
      name,
      button('Edit', `Edit ${a.name}`, () => {
        editingAssistant = a.id
        $('asName').value = a.name
        $('asSystem').value = a.system
        $('asTemp').value = a.temperature ?? ''
        $('asModel').value = modelValue(a.model)
      }),
      button('Delete', `Delete ${a.name}`, () => saveLibrary({ assistants: state.settings.assistants.filter(x => x.id !== a.id) })),
    )
    assistants.append(row)
  }
  const prompts = $('promptList')
  prompts.textContent = state.settings.prompts.length ? '' : 'No prompts yet.'
  for (const p of state.settings.prompts) {
    const row = el('div')
    const name = el('span')
    name.append(el('b', '', `/${p.cmd}`), el('small', '', `  ${p.text.replace(/\s+/g, ' ').slice(0, 80)}`))
    row.append(
      name,
      button('Edit', `Edit /${p.cmd}`, () => {
        $('prCmd').value = p.cmd
        $('prText').value = p.text
      }),
      button('Delete', `Delete /${p.cmd}`, () => saveLibrary({ prompts: state.settings.prompts.filter(x => x.cmd !== p.cmd) })),
    )
    prompts.append(row)
  }
}

function saveAssistant() {
  const name = $('asName').value.trim()
  if (!name) return showNotice('Give the assistant a name.')
  const temp = $('asTemp').value.trim()
  const assistant = {
    id: editingAssistant || `a-${uid()}`,
    name,
    system: $('asSystem').value,
    ...(temp === '' ? {} : { temperature: Number(temp) || 0 }),
    ...($('asModel').value ? { model: parseModel($('asModel').value) } : {}),
  }
  const others = state.settings.assistants.filter(a => a.id !== assistant.id)
  clearAssistantForm()
  return saveLibrary({ assistants: [...others, assistant] })
}

function savePrompt() {
  const cmd = $('prCmd').value.trim().toLowerCase().replace(/^\//, '')
  const text = $('prText').value.trim()
  if (!/^[\w-]+$/.test(cmd) || !text) return showNotice('A prompt needs a one-word command and some text.')
  if (cmd === 'remember') return showNotice('/remember is built in. Choose another command.')
  $('prCmd').value = ''
  $('prText').value = ''
  return saveLibrary({ prompts: [...state.settings.prompts.filter(p => p.cmd !== cmd), { cmd, text }] })
}

// ---------- command palette ----------

let paletteIndex = 0
let paletteShown = []

function flip(id) {
  $(id).checked = !$(id).checked
  $(id).dispatchEvent(new Event('change'))
}

function paletteItems() {
  const items = [
    { label: 'New chat', hint: 'Ctrl+N', run: newChat },
    { label: 'Attach a file or image', run: () => $('file').click() },
    { label: 'Open Models', run: openModels },
    { label: 'Open Library (assistants and prompts)', run: openLibrary },
    { label: 'Open Memory', run: openMemory },
    { label: 'Open Settings', hint: 'Ctrl+,', run: openSettings },
    { label: 'Turn automatic model choice on or off', run: () => flip('auto') },
    { label: 'Turn web search on or off for this chat', run: () => flip('web') },
    { label: 'Turn memory on or off for this chat', run: () => flip('mem') },
    { label: 'Turn compare mode off', run: () => setCompare('') },
    {
      label: 'Switch between dark and light theme',
      run: async () => {
        state.settings = await call('settings:set', { theme: state.settings.theme === 'dark' ? 'light' : 'dark' })
        document.documentElement.dataset.theme = state.settings.theme
      },
    },
    { label: 'Export this chat as Markdown', run: () => saveCurrent().then(() => call('sessions:export', state.current.id)).catch(e => showNotice(e.message)) },
  ]
  for (const a of state.settings.assistants) items.push({ label: `Assistant: ${a.name}`, run: () => useAssistant(a.id) })
  for (const opt of $('model').options) {
    if (!opt.value) continue
    const id = parseModel(opt.value).id
    items.push({ label: `Model: ${id}`, run: () => setModel(opt.value) })
    items.push({ label: `Compare with: ${id}`, run: () => setCompare(opt.value) })
  }
  for (const p of state.settings.prompts) items.push({ label: `Prompt: /${p.cmd}`, hint: p.text.replace(/\s+/g, ' ').slice(0, 40), run: () => pickSlash(p.cmd) })
  for (const s of state.sessions) items.push({ label: `Chat: ${s.title}`, hint: s.folder, run: () => openSession(s.id) })
  return items
}

function renderPalette() {
  const words = $('paletteInput').value.toLowerCase().split(/\s+/).filter(Boolean)
  paletteShown = paletteItems().filter(i => words.every(w => i.label.toLowerCase().includes(w))).slice(0, 40)
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteShown.length - 1))
  const list = $('paletteList')
  list.textContent = paletteShown.length ? '' : 'Nothing matches.'
  paletteShown.forEach((item, i) => {
    const row = el('div', i === paletteIndex ? 'on' : '')
    row.append(el('span', '', item.label), el('small', '', item.hint || ''))
    row.addEventListener('click', () => runPalette(i))
    list.append(row)
  })
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
}

function runPalette(index) {
  const item = paletteShown[index]
  if (!item) return
  $('dlgPalette').close()
  if (isBusy()) return showNotice('Wait for the reply to finish, or stop it first.')
  item.run()
}

function openPalette() {
  if (document.querySelector('dialog[open]')) return
  $('paletteInput').value = ''
  paletteIndex = 0
  $('dlgPalette').showModal()
  renderPalette()
}

// ---------- header controls ----------

async function setModel(value) {
  $('model').value = value
  const model = pickedModel()
  const s = state.current
  s.model = model
  s.isAutoModel = false
  $('auto').checked = false
  state.autoNote = ''
  $('gpu').hidden = !model || model.provider !== 'ollama'
  state.settings = await call('settings:set', { lastModel: model })
  saveCurrent()
  updateStatus()
  updateMeter()
}

function setCompare(value) {
  $('compare').value = value
  state.current.compareModel = parseModel($('compare').value)
  saveCurrent()
}

// ---------- wiring ----------

function wire() {
  const on = (id, event, fn) => $(id).addEventListener(event, fn)
  on('newChat', 'click', newChat)
  on('search', 'input', onSearch)
  on('openPalette', 'click', openPalette)
  on('openSettings', 'click', openSettings)
  on('openModels', 'click', openModels)
  on('openLibrary', 'click', openLibrary)
  on('openMemory', 'click', openMemory)
  on('saveSettings', 'click', () => saveSettings().catch(e => showNotice(e.message)))
  on('cancelSettings', 'click', () => $('dlgSettings').close())
  on('closeModels', 'click', () => $('dlgModels').close())
  on('closeMemory', 'click', () => $('dlgMemory').close())
  on('closeLibrary', 'click', () => $('dlgLibrary').close())
  on('openData', 'click', () => call('app:openDataDir'))
  on('pullBtn', 'click', pullModel)
  on('libTask', 'change', renderLibrary)
  on('asSave', 'click', saveAssistant)
  on('asNew', 'click', clearAssistantForm)
  on('prSave', 'click', savePrompt)
  on('memoryAdd', 'click', async () => {
    const text = $('memoryText').value.trim()
    if (!text) return
    $('memoryText').value = ''
    renderMemory(await call('memory:add', text))
  })
  on('folderCancel', 'click', () => $('dlgFolder').close())
  on('folderSave', 'click', async () => {
    $('dlgFolder').close()
    await patchSession(state.folderFor, { folder: $('folderName').value.trim() })
  })
  on('folderName', 'keydown', event => {
    if (event.key === 'Enter') $('folderSave').click()
  })

  on('title', 'change', () => {
    state.current.title = $('title').value.trim() || 'New chat'
    saveCurrent()
  })
  on('model', 'change', () => setModel($('model').value))
  on('compare', 'change', () => setCompare($('compare').value))
  on('assistant', 'change', () => useAssistant($('assistant').value))
  on('auto', 'change', async () => {
    const isOn = $('auto').checked
    state.current.isAutoModel = isOn
    state.autoNote = ''
    state.settings = await call('settings:set', { autoModel: isOn })
    if (isOn && !localModels().length) showNotice('Auto needs at least one model installed in Ollama. Open Models to download one.')
    else if (isOn) showNotice('Auto is on: KoshaAI picks the best installed local model for each message.')
    saveCurrent()
    updateStatus()
  })
  on('gpu', 'change', async () => {
    state.settings = await call('settings:set', { gpuMode: $('gpu').value })
    showNotice('Processor mode applies the next time the model loads.')
  })
  on('web', 'change', () => {
    state.current.isWebOn = $('web').checked
    saveCurrent()
  })
  on('mem', 'change', () => {
    state.current.isMemoryOn = $('mem').checked
    saveCurrent()
  })

  const input = $('input')
  const grow = () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`
  }
  input.addEventListener('input', () => {
    grow()
    slashIndex = 0
    renderSlash()
    updateMeter()
  })
  input.addEventListener('blur', () => ($('slash').hidden = true))
  input.addEventListener('keydown', event => {
    const options = $('slash').hidden ? [] : slashOptions()
    if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      slashIndex = (slashIndex + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length
      return renderSlash()
    }
    if (options.length && (event.key === 'Tab' || event.key === 'Enter')) {
      event.preventDefault()
      return pickSlash(options[slashIndex].cmd)
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      $('composer').requestSubmit()
    }
  })
  input.addEventListener('paste', event => {
    const images = [...event.clipboardData.files].filter(f => f.type.startsWith('image/'))
    if (!images.length) return
    event.preventDefault()
    addFiles(images)
  })
  on('attach', 'click', () => $('file').click())
  on('file', 'change', () => {
    addFiles([...$('file').files])
    $('file').value = ''
  })
  const main = document.querySelector('main')
  main.addEventListener('dragover', event => {
    event.preventDefault()
    main.classList.add('drop')
  })
  main.addEventListener('dragleave', () => main.classList.remove('drop'))
  main.addEventListener('drop', event => {
    event.preventDefault()
    main.classList.remove('drop')
    addFiles([...event.dataTransfer.files])
  })

  const stopAll = () => {
    for (const id of state.streams.keys()) call('chat:stop', id)
  }
  on('composer', 'submit', async event => {
    event.preventDefault()
    $('slash').hidden = true
    if (isBusy()) return stopAll()
    const text = input.value.trim()
    if (!text && !state.attachments.length) return
    try {
      if (!(await send(text))) return
      input.value = ''
      grow()
      updateMeter()
    } catch (err) {
      showNotice(err.message)
    }
  })

  on('messages', 'click', event => {
    if (!event.target.classList.contains('copy')) return
    navigator.clipboard.writeText(event.target.nextElementSibling.textContent)
    event.target.textContent = 'Copied'
    setTimeout(() => (event.target.textContent = 'Copy'), 1200)
  })

  on('paletteInput', 'input', () => {
    paletteIndex = 0
    renderPalette()
  })
  on('paletteInput', 'keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const n = paletteShown.length || 1
      paletteIndex = (paletteIndex + (event.key === 'ArrowDown' ? 1 : n - 1)) % n
      renderPalette()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      runPalette(paletteIndex)
    }
  })

  document.addEventListener('keydown', event => {
    const isMod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    const hasDialog = Boolean(document.querySelector('dialog[open]'))
    if (isMod && key === 'k') {
      event.preventDefault()
      if ($('dlgPalette').open) $('dlgPalette').close()
      else openPalette()
    } else if (isMod && key === 'n' && !hasDialog) {
      event.preventDefault()
      newChat()
    } else if (isMod && key === ',' && !hasDialog) {
      event.preventDefault()
      openSettings()
    } else if (isMod && event.shiftKey && key === 'f' && !hasDialog) {
      event.preventDefault()
      $('search').focus()
    } else if (key === 'escape' && isBusy() && !hasDialog) {
      stopAll()
    }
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
  const tasks = $('libTask')
  for (const [value, label] of [['', 'All tasks'], ...Object.entries(A.TASKS)]) {
    const opt = el('option', '', label)
    opt.value = value
    tasks.append(opt)
  }
  wire()
  state.current = blankSession()
  await loadModels()
  await refreshSessions()
  showSession()
  loadHardware()
  setInterval(updateStatus, 6000)
}

init().catch(err => showNotice(`KoshaAI could not start: ${err.message}`))
