// Model advisor: works out what kind of task a message is, which installed
// local model suits it best on this machine, and which model is worth
// downloading. Plain functions with no DOM access, so they also run in Node tests.
;(function (root) {
  const TASKS = {
    general: 'General chat',
    code: 'Coding',
    reasoning: 'Reasoning and maths',
    vision: 'Images',
    writing: 'Writing and translation',
    quick: 'Quick answers',
  }

  // Popular Ollama models. Sizes are approximate download sizes in GB.
  const CATALOG = [
    { name: 'llama3.2:1b', gb: 1.3, tasks: ['quick', 'general'], note: 'Very small and fast; fine for short questions.' },
    { name: 'llama3.2:3b', gb: 2.0, tasks: ['quick', 'general', 'writing'], note: 'Good everyday model for modest hardware.' },
    { name: 'gemma3:1b', gb: 0.8, tasks: ['quick'], note: 'Tiny; runs on almost anything.' },
    { name: 'gemma3:4b', gb: 3.3, tasks: ['general', 'writing', 'vision', 'quick'], note: 'Balanced model that also reads images.' },
    { name: 'gemma3:12b', gb: 8.1, tasks: ['general', 'writing', 'vision'], note: 'Stronger writing and image understanding.' },
    { name: 'gemma3:27b', gb: 17, tasks: ['general', 'writing', 'vision'], note: 'Top Gemma quality; needs a large GPU.' },
    { name: 'qwen3:4b', gb: 2.5, tasks: ['general', 'reasoning', 'quick'], note: 'Small model with a thinking mode.' },
    { name: 'qwen3:8b', gb: 5.2, tasks: ['general', 'reasoning'], note: 'Good all-rounder with a thinking mode.' },
    { name: 'qwen3:14b', gb: 9.3, tasks: ['general', 'reasoning'], note: 'Stronger reasoning for 12 GB GPUs and up.' },
    { name: 'llama3.1:8b', gb: 4.9, tasks: ['general', 'writing'], note: 'Reliable general model.' },
    { name: 'mistral:7b', gb: 4.4, tasks: ['general', 'writing'], note: 'Fast general model.' },
    { name: 'mistral-nemo:12b', gb: 7.1, tasks: ['general', 'writing'], note: 'Larger Mistral with a long context window.' },
    { name: 'phi4-mini:3.8b', gb: 2.5, tasks: ['quick', 'general', 'reasoning'], note: 'Small model that is strong at logic.' },
    { name: 'phi4:14b', gb: 9.1, tasks: ['general', 'reasoning'], note: 'Strong reasoning in a mid-size model.' },
    { name: 'gpt-oss:20b', gb: 14, tasks: ['general', 'reasoning', 'code'], note: 'Open-weight reasoning model; needs about 16 GB.' },
    { name: 'qwen2.5-coder:1.5b', gb: 1.0, tasks: ['code'], note: 'Tiny coding helper for low-end machines.' },
    { name: 'qwen2.5-coder:7b', gb: 4.7, tasks: ['code'], note: 'Good coding model for 8 GB GPUs.' },
    { name: 'qwen2.5-coder:14b', gb: 9.0, tasks: ['code'], note: 'Stronger coding for 12 GB GPUs and up.' },
    { name: 'qwen2.5-coder:32b', gb: 20, tasks: ['code'], note: 'Best local coding quality; needs 24 GB.' },
    { name: 'codellama:7b', gb: 3.8, tasks: ['code'], note: 'Older but light coding model.' },
    { name: 'deepseek-r1:1.5b', gb: 1.1, tasks: ['reasoning'], note: 'Tiny step-by-step reasoning model.' },
    { name: 'deepseek-r1:8b', gb: 5.2, tasks: ['reasoning'], note: 'Step-by-step reasoning for 8 GB GPUs.' },
    { name: 'deepseek-r1:14b', gb: 9.0, tasks: ['reasoning'], note: 'Stronger reasoning for 12 GB GPUs and up.' },
    { name: 'deepseek-r1:32b', gb: 20, tasks: ['reasoning'], note: 'Deep reasoning; needs 24 GB.' },
    { name: 'moondream:1.8b', gb: 1.7, tasks: ['vision'], note: 'Tiny image-reading model.' },
    { name: 'llava:7b', gb: 4.7, tasks: ['vision'], note: 'Well-known image-reading model.' },
    { name: 'llama3.2-vision:11b', gb: 7.8, tasks: ['vision'], note: 'Stronger image understanding.' },
  ]

  const GB = 1024 ** 3

  // Parameter count in billions, from "7B" / "999.89M" or the tag in the name.
  function paramsOf(model) {
    const text = `${model.detail || ''} ${model.id || ''}`
    const m = /(\d+(?:\.\d+)?)\s*([bm])\b/i.exec(text)
    if (!m) return 0
    return m[2].toLowerCase() === 'm' ? Number(m[1]) / 1000 : Number(m[1])
  }

  function traits(model) {
    const id = String(model.id || '').toLowerCase()
    const caps = model.capabilities || []
    return {
      params: paramsOf(model),
      isEmbedding: /embed|bge-|minilm/.test(id) || (caps.includes('embedding') && !caps.includes('completion')),
      isVision:
        caps.includes('vision') ||
        /llava|vision|moondream|minicpm-v|qwen[\d.]*-?vl|pixtral|llama4/.test(id) ||
        /^gemma3(:(4b|12b|27b|latest).*)?$/.test(id),
      isCode: /coder|codellama|codegemma|codestral|starcoder|devstral|granite-code|codeqwen/.test(id),
      isThinking: caps.includes('thinking') || /deepseek-r1|qwq|qwen3|magistral|gpt-oss|reason/.test(id),
    }
  }

  function classifyTask(text, hasImage) {
    const t = String(text || '')
    if (hasImage) return 'vision'
    if (
      /```/.test(t) ||
      /\b(function|class|def|import|const|npm|pip|git|regex|stack trace|exception|traceback|compile|debug|bug|refactor|sql|python|javascript|typescript|java|c\+\+|c#|rust|golang|html|css|bash|powershell|code|coding|algorithm|unit test)\b/i.test(t)
    ) return 'code'
    if (
      /\b(prove|proof|solve|calculate|equation|integral|derivative|probability|logic|puzzle|step by step|analy[sz]e|trade-?offs?|strategy|maths?|reasoning)\b/i.test(t) ||
      /\d+\s*[-+*/^=]\s*\d+/.test(t)
    ) return 'reasoning'
    if (/\b(write|draft|rewrite|rephrase|essay|email|letter|story|poem|blog|translate|translation|summari[sz]e|proofread|grammar|tone)\b/i.test(t)) return 'writing'
    if (t.trim().length < 60) return 'quick'
    return 'general'
  }

  // hw: { vramMb, ramGb } or null when the hardware is not known yet.
  // Returns 'gpu' (fits in GPU memory), 'mixed' (GPU plus CPU), 'cpu', 'no' or 'unknown'.
  function fit(sizeBytes, hw) {
    if (!hw || !sizeBytes) return 'unknown'
    const need = sizeBytes * 1.2 // weights plus working memory
    const vram = (hw.vramMb || 0) * 1024 * 1024
    const ram = (hw.ramGb || 0) * GB
    if (vram && need <= vram) return 'gpu'
    if (need > ram * 0.75 + vram) return 'no'
    if (hw.isVramUnknown) return 'unknown' // a GPU is present but its memory could not be read
    return vram ? 'mixed' : 'cpu'
  }

  const FIT_LABEL = {
    gpu: 'Runs well',
    mixed: 'Slower (GPU + CPU)',
    cpu: 'Slow (CPU only)',
    no: 'Too big for this machine',
    unknown: '',
  }

  function hwOf(info) {
    if (!info) return null
    const vramMb = Math.max(0, ...(info.gpus || []).map(g => g.vramMb || 0))
    return { vramMb, ramGb: info.ramGb || 0, isVramUnknown: !vramMb && (info.gpus || []).length > 0 }
  }

  function score(task, model, hw) {
    const t = traits(model)
    if (t.isEmbedding) return -Infinity
    const params = t.params || 4
    const where = fit(model.size, hw)
    let s = { gpu: 20, mixed: 0, cpu: -8, no: -80, unknown: 0 }[where]
    if (where === 'cpu' && params > 8) s -= 15
    if (task === 'quick') {
      s += 30 - 8 * Math.abs(Math.log2(params / 3)) // small models answer fastest
      if (t.isCode || t.isThinking) s -= 15
      return s
    }
    s += 10 * Math.log2(1 + params) // bigger models are generally better
    if (task === 'vision') return t.isVision ? s + 100 : -Infinity
    if (task === 'code') s += (t.isCode ? 30 : 0) + (t.isThinking ? 5 : 0)
    if (task === 'reasoning') s += (t.isThinking ? 25 : 0) - (t.isCode ? 10 : 0)
    if (task === 'writing') s -= (t.isCode ? 20 : 0) + (t.isThinking ? 5 : 0)
    if (task === 'general') s -= t.isCode ? 15 : 0
    return s
  }

  const isSpecialist = (task, model) => {
    const t = traits(model)
    if (task === 'vision') return t.isVision
    if (task === 'code') return t.isCode
    if (task === 'reasoning') return t.isThinking
    return true
  }

  // Best installed model for the task, or null when none can do it.
  function pick(task, models, hw) {
    let best = null
    for (const model of models) {
      const s = score(task, model, hw)
      if (s === -Infinity) continue
      if (!best || s > best.score) best = { model, score: s }
    }
    if (!best) return null
    return { ...best, task, isSpecialist: isSpecialist(task, best.model) }
  }

  const fullName = name => (name.includes(':') ? name : `${name}:latest`).toLowerCase()

  // Catalog entries for a task with a fit label, best choice first.
  function recommend(task, installedIds, hw) {
    const have = new Set((installedIds || []).map(fullName))
    const rank = { gpu: 0, unknown: 1, mixed: 2, cpu: 3, no: 4 }
    return CATALOG.filter(c => !task || c.tasks.includes(task))
      .map(c => {
        const where = fit(c.gb * GB, hw)
        return { ...c, fit: where, fitLabel: FIT_LABEL[where], isInstalled: have.has(fullName(c.name)) }
      })
      .sort((a, b) => {
        if (rank[a.fit] !== rank[b.fit]) return rank[a.fit] - rank[b.fit]
        // Among models that fit the GPU, bigger is better; otherwise smaller is kinder.
        return a.fit === 'gpu' ? b.gb - a.gb : a.gb - b.gb
      })
  }

  // The one model worth downloading for a task, or null.
  function suggest(task, installedIds, hw) {
    const options = recommend(task, installedIds, hw).filter(c => !c.isInstalled && c.fit !== 'no')
    if (!hw) return options.filter(c => c.gb <= 5).sort((a, b) => b.gb - a.gb)[0] || options[0] || null
    return options[0] || null
  }

  root.KoshaAdvisor = { TASKS, CATALOG, FIT_LABEL, traits, classifyTask, fit, hwOf, score, pick, recommend, suggest }
})(typeof window !== 'undefined' ? window : module.exports)
