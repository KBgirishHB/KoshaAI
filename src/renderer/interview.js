/* global $, call, el, button, state, uid, showNotice, fillModelSelect, parseModel, modelValue, pickedModel, renderMarkdown, kosha */
// Interview mode: reads a job description and a resume, asks tailored
// questions one at a time, takes spoken or typed answers, and coaches the
// candidate after each one.

const IV_LEVELS = [
  'L1 (junior)', 'L2 (mid-level)', 'L3 (senior)', 'Lead', 'Architect',
  'Consultant', 'Manager', 'Director', 'CEO / executive',
]
const IV_CLIP = 6000 // characters of the job description and resume sent to the model

// ---------- pure helpers (also used by the Node tests) ----------

const ivClip = text => String(text || '').trim().slice(0, IV_CLIP)

function ivContext(setup) {
  return [
    `Target level: ${setup.level}`,
    `Topics the candidate wants to practise: ${setup.topics.trim() || 'not given; choose them from the job description'}`,
    `Job description (role and responsibilities):\n"""\n${ivClip(setup.jd)}\n"""`,
    `Candidate resume:\n"""\n${ivClip(setup.resume) || 'not provided'}\n"""`,
  ].join('\n\n')
}

function ivQuestionPrompt(setup) {
  return `You are an expert interviewer preparing a candidate for a real job interview.

${ivContext(setup)}

Write exactly ${setup.count} interview questions for this candidate.
- Cover the topics the candidate named, and the main responsibilities in the job description.
- Ask about specific projects, tools and claims in the resume, especially where they meet or fall short of the job description.
- Include scenario questions ("what would you do if..."), and one or two behavioural questions.
- Match the difficulty and scope to the target level: hands-on depth for L1 to L3; design, trade-offs and leading people for Lead and Architect; stakeholders, delivery, budget and strategy for Consultant, Manager, Director and CEO.
- Order them from easier to harder. One question per item, no sub-parts.

Reply with only a JSON array and no other text. Each item has this shape:
{"question": "...", "topic": "short topic name", "type": "technical | scenario | behavioural | resume"}`
}

// Reads the model's question list. Small local models do not always return
// clean JSON, so a numbered or bulleted list is accepted too.
function ivParseQuestions(text, count) {
  const cleaned = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '')
  const from = cleaned.indexOf('[')
  const to = cleaned.lastIndexOf(']')
  if (from >= 0 && to > from) {
    try {
      const list = JSON.parse(cleaned.slice(from, to + 1))
        .map(q => (typeof q === 'string' ? { question: q } : q))
        .filter(q => q && typeof q.question === 'string' && q.question.trim())
        .map(q => ({ question: q.question.trim(), topic: String(q.topic || '').trim(), type: String(q.type || '').trim() }))
      if (list.length) return list.slice(0, count)
    } catch {}
  }
  return cleaned
    .split('\n')
    .map(line => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/^"?question"?\s*:\s*/i, '').replace(/^"|",?$/g, '').trim())
    .filter(line => line.length > 15 && line.includes('?'))
    .slice(0, count)
    .map(question => ({ question, topic: '', type: '' }))
}

function ivFeedbackPrompt(setup, q) {
  const answer = (q.answer || '').trim()
  return `${ivContext(setup)}

Interview question: ${q.question}

The candidate's answer${answer ? '' : ' (they skipped it, so only teach them how to answer)'}:
"""
${answer || '(no answer)'}
"""

Coach the candidate on this answer. If it was spoken, ignore small transcription slips. Reply in Markdown with exactly these sections:

**Score: N/10**

### What worked
### What to correct
Factual mistakes, weak or vague parts, structure and wording. Quote the part and give the fix.
### Points you missed
What a strong candidate at this level would have included.
### A stronger answer
The answer as the candidate could say it, in the first person, about 120 to 180 words, using only experience that is in their resume.
### Another way to answer
A different angle or structure for the same question, shorter.
### Tip for the real interview
One sentence.`
}

function ivParseScore(text) {
  const m = /score\D{0,12}(\d+(?:\.\d+)?)\s*(?:\/|out of)\s*10/i.exec(String(text || ''))
  return m ? Math.min(10, Number(m[1])) : null
}

function ivSummaryPrompt(setup, questions) {
  const lines = questions.map((q, i) => `${i + 1}. [${q.topic || 'general'}] ${q.question}\n   Score: ${q.score ?? 'not answered'}`)
  return `${ivContext(setup)}

The candidate just finished a practice interview. Their results:
${lines.join('\n')}

Write a short report in Markdown with these sections:
### Readiness
One or two sentences: how ready they are for this role at this level.
### Strengths
### Gaps to close
### What to study next
Five specific items, most important first.`
}

function ivReportMarkdown(iv) {
  const scored = iv.questions.filter(q => typeof q.score === 'number')
  const average = scored.length ? (scored.reduce((n, q) => n + q.score, 0) / scored.length).toFixed(1) : 'n/a'
  const parts = [`# Interview practice report`, `Level: ${iv.setup.level}`, `Average score: ${average}/10`]
  if (iv.summary) parts.push(iv.summary)
  iv.questions.forEach((q, i) => {
    parts.push(`## Question ${i + 1}: ${q.question}`, `**Your answer:**\n\n${q.answer || '(skipped)'}`, q.feedback || '')
  })
  return parts.filter(Boolean).join('\n\n') + '\n'
}

if (typeof module !== 'undefined') {
  module.exports = { ivQuestionPrompt, ivParseQuestions, ivFeedbackPrompt, ivParseScore, ivSummaryPrompt, ivReportMarkdown }
}

// ---------- the Interview tab ----------

if (typeof document !== 'undefined') {
  const COACH = 'You are an experienced interview coach. Be direct, specific and encouraging. Never invent experience the candidate does not have.'
  let iv = null // { setup, questions, index, summary }
  let stream = null // { requestId, question }
  let recorder = null
  let frame = 0

  const options = temperature => ({
    temperature,
    contextLength: Math.max(Number(state.settings.contextLength) || 0, 8192),
    gpuMode: state.settings.gpuMode,
  })
  const save = () => call('interview:save', iv).catch(() => {})
  const show = name => {
    for (const id of ['ivSetup', 'ivRun', 'ivReport']) $(id).hidden = id !== name
  }

  function showView(name) {
    const isInterview = name === 'interview'
    document.querySelector('main').hidden = isInterview
    $('interview').hidden = !isInterview
    $('tabChat').classList.toggle('on', !isInterview)
    $('tabInterview').classList.toggle('on', isInterview)
    if (!isInterview) return
    const picked = $('ivModel').value
    fillModelSelect($('ivModel'))
    $('ivModel').value = picked || modelValue(iv?.setup.model) || modelValue(pickedModel())
    if (!$('ivModel').value && $('ivModel').options.length) $('ivModel').selectedIndex = 0
  }

  async function start() {
    const model = parseModel($('ivModel').value)
    const setup = {
      jd: $('ivJd').value,
      resume: $('ivCv').value,
      topics: $('ivTopics').value,
      level: $('ivLevel').value,
      count: Number($('ivCount').value),
      model,
    }
    if (!model) return showNotice('No model is available. Start Ollama or add a provider in Settings.')
    if (setup.jd.trim().length < 30) return showNotice('Paste the role and responsibilities first.')
    $('ivStart').disabled = true
    $('ivStartState').textContent = `${model.id} is reading the job description and your resume…`
    try {
      const text = await call('chat:complete', {
        providerId: model.provider,
        model: model.id,
        messages: [{ role: 'user', content: ivQuestionPrompt(setup) }],
        options: options(0.6),
      })
      const questions = ivParseQuestions(text, setup.count)
      if (!questions.length) throw new Error('The model did not return any questions. Try again, or pick a larger model.')
      iv = { id: uid(), createdAt: Date.now(), setup, questions, index: 0, summary: '' }
      await save()
      showQuestion()
    } catch (err) {
      showNotice(`Could not prepare the interview: ${err.message}`)
    }
    $('ivStart').disabled = false
    $('ivStartState').textContent = ''
  }

  function showQuestion() {
    const q = iv.questions[iv.index]
    show('ivRun')
    $('ivProgress').textContent = [`Question ${iv.index + 1} of ${iv.questions.length}`, q.topic, q.type].filter(Boolean).join('  ·  ')
    $('ivBar').style.width = `${(iv.index / iv.questions.length) * 100}%`
    $('ivQuestion').textContent = q.question
    $('ivAnswer').value = q.answer || ''
    $('ivAnswer').disabled = false
    $('ivMicState').textContent = ''
    renderFeedback(q)
    $('ivAnswer').focus()
  }

  function renderFeedback(q) {
    const hasFeedback = Boolean(q.feedback)
    $('ivFeedbackWrap').hidden = !hasFeedback
    $('ivAfter').hidden = !hasFeedback || Boolean(stream)
    $('ivDone').hidden = hasFeedback
    $('ivSkip').hidden = hasFeedback
    $('ivMic').hidden = hasFeedback
    $('ivNext').textContent = iv.index === iv.questions.length - 1 ? 'Finish and see report' : 'Next question'
    if (hasFeedback) $('ivFeedback').innerHTML = renderMarkdown(q.feedback)
  }

  async function done(isSkipped) {
    if (stream) return
    stopRecording()
    const q = iv.questions[iv.index]
    q.answer = isSkipped ? '' : $('ivAnswer').value.trim()
    if (!isSkipped && !q.answer) return showNotice('Speak or type an answer first, or choose Skip.')
    q.feedback = '…'
    q.score = null
    $('ivAnswer').disabled = true
    const { model } = iv.setup
    stream = { requestId: uid(), question: q }
    q.feedback = ''
    $('ivFeedbackWrap').hidden = false
    $('ivFeedback').textContent = `${model.id} is reviewing your answer…`
    for (const id of ['ivDone', 'ivSkip', 'ivMic']) $(id).hidden = true
    try {
      await call('chat:start', {
        requestId: stream.requestId,
        providerId: model.provider,
        model: model.id,
        messages: [{ role: 'system', content: COACH }, { role: 'user', content: ivFeedbackPrompt(iv.setup, q) }],
        options: options(0.4),
      })
    } catch (err) {
      onEvent({ requestId: stream.requestId, type: 'error', text: err.message })
    }
  }

  function onEvent(event) {
    if (!stream || event.requestId !== stream.requestId) return
    const q = stream.question
    if (event.type === 'delta') {
      q.feedback += event.text
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          $('ivFeedback').innerHTML = renderMarkdown(q.feedback.replace(/<think>[\s\S]*?(<\/think>|$)/g, ''))
        })
      }
      return
    }
    if (event.type === 'notice') return showNotice(event.text)
    stream = null
    if (event.type === 'error') q.feedback = q.feedback ? `${q.feedback}\n\n[Stopped by an error: ${event.text}]` : `The review failed: ${event.text}`
    q.feedback = q.feedback.replace(/<think>[\s\S]*?<\/think>/g, '').trim() || 'The model returned no review. Choose Try again.'
    q.score = q.answer ? ivParseScore(q.feedback) : null
    $('ivAnswer').disabled = false
    renderFeedback(q)
    save()
  }

  function retry() {
    const q = iv.questions[iv.index]
    Object.assign(q, { feedback: '', score: null })
    showQuestion()
  }

  function next() {
    if (iv.index < iv.questions.length - 1) {
      iv.index += 1
      save()
      return showQuestion()
    }
    report()
  }

  async function report() {
    show('ivReport')
    renderReport()
    if (iv.summary) return
    const { model } = iv.setup
    $('ivSummary').textContent = `${model.id} is writing your report…`
    try {
      const text = await call('chat:complete', {
        providerId: model.provider,
        model: model.id,
        messages: [{ role: 'system', content: COACH }, { role: 'user', content: ivSummaryPrompt(iv.setup, iv.questions) }],
        options: options(0.4),
      })
      iv.summary = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      await save()
    } catch (err) {
      $('ivSummary').textContent = `The report could not be written: ${err.message}`
    }
    renderReport()
  }

  function renderReport() {
    const scored = iv.questions.filter(q => typeof q.score === 'number')
    $('ivScore').textContent = scored.length
      ? `Average score ${(scored.reduce((n, q) => n + q.score, 0) / scored.length).toFixed(1)} / 10 (${scored.length} of ${iv.questions.length} questions scored)`
      : 'No answers were scored.'
    if (iv.summary) $('ivSummary').innerHTML = renderMarkdown(iv.summary)
    const list = $('ivReview')
    list.textContent = ''
    iv.questions.forEach((q, i) => {
      const item = el('details')
      const head = el('summary', '', `${i + 1}. ${q.question}`)
      head.append(el('em', 'fit', typeof q.score === 'number' ? `${q.score}/10` : q.feedback ? (q.answer ? 'reviewed' : 'skipped') : 'not answered'))
      const body = el('div', 'body')
      body.innerHTML = renderMarkdown(`**Your answer:** ${q.answer || '(skipped)'}\n\n${q.feedback || ''}`)
      item.append(head, body)
      list.append(item)
    })
  }

  // ----- microphone -----

  function stopRecording() {
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  async function toggleMic() {
    if (recorder && recorder.state !== 'inactive') return stopRecording()
    if (!state.settings.sttProvider) {
      const keys = /mac/i.test(navigator.platform) ? 'press the Fn key twice (macOS Dictation)' : 'press Windows + H'
      return showNotice(
        `To use the mic button, choose a speech-to-text provider in Settings. Free alternative: click in the answer box and ${keys} to dictate with your system.`,
        [{ label: 'Open Settings', run: () => $('openSettings').click() }],
      )
    }
    let media
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      return showNotice(`The microphone is not available: ${err.message}`)
    }
    const chunks = []
    recorder = new MediaRecorder(media)
    recorder.ondataavailable = event => chunks.push(event.data)
    recorder.onstop = async () => {
      media.getTracks().forEach(t => t.stop())
      $('ivMic').textContent = 'Start mic'
      $('ivMic').classList.remove('rec')
      $('ivMicState').textContent = 'Turning your speech into text…'
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
        const text = await call('stt:transcribe', { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type })
        const box = $('ivAnswer')
        box.value = [box.value.trim(), text].filter(Boolean).join(' ')
        $('ivMicState').textContent = text ? 'Added. Check the text, then choose Done.' : 'Nothing was heard. Try again.'
      } catch (err) {
        $('ivMicState').textContent = `Speech-to-text failed: ${err.message}`
      }
    }
    recorder.start()
    $('ivMic').textContent = 'Stop mic'
    $('ivMic').classList.add('rec')
    $('ivMicState').textContent = 'Listening… choose Stop mic when you finish speaking.'
  }

  // ----- wiring -----

  for (const level of IV_LEVELS) {
    const opt = el('option', '', level)
    opt.value = level
    $('ivLevel').append(opt)
  }
  $('ivLevel').value = 'L2 (mid-level)'
  $('tabChat').addEventListener('click', () => showView('chat'))
  $('tabInterview').addEventListener('click', () => showView('interview'))
  $('sessions').addEventListener('click', () => showView('chat'))
  $('newChat').addEventListener('click', () => showView('chat'))
  $('ivStart').addEventListener('click', start)
  $('ivDone').addEventListener('click', () => done(false))
  $('ivSkip').addEventListener('click', () => done(true))
  $('ivRetry').addEventListener('click', retry)
  $('ivNext').addEventListener('click', next)
  $('ivMic').addEventListener('click', toggleMic)
  $('ivSpeak').addEventListener('click', () => {
    speechSynthesis.cancel()
    speechSynthesis.speak(new SpeechSynthesisUtterance($('ivQuestion').textContent))
  })
  $('ivEnd').addEventListener('click', () => {
    if (stream) call('chat:stop', stream.requestId)
    stopRecording()
    report()
  })
  $('ivExport').addEventListener('click', () => call('interview:export', ivReportMarkdown(iv)).catch(e => showNotice(e.message)))
  $('ivNew').addEventListener('click', () => {
    $('ivJd').value = iv.setup.jd
    $('ivCv').value = iv.setup.resume
    $('ivTopics').value = iv.setup.topics
    $('ivLevel').value = iv.setup.level
    show('ivSetup')
  })
  $('ivContinue').addEventListener('click', () => {
    if (iv.questions.every(q => q.feedback)) report()
    else showQuestion()
  })
  kosha.on('chat:event', onEvent)

  call('interview:get').then(saved => {
    if (!saved?.questions?.length) return
    iv = saved
    $('ivContinue').hidden = false
    $('ivJd').value = saved.setup.jd
    $('ivCv').value = saved.setup.resume
    $('ivTopics').value = saved.setup.topics
    $('ivLevel').value = saved.setup.level
  }).catch(() => {})
}
