<p align="center">
  <img src="assets/logo.svg" width="96" alt="KoshaAI logo">
</p>

<h1 align="center">KoshaAI</h1>

<p align="center">
  A free, open-source desktop app for chatting with local Ollama models and API-key models.<br>
  Your chats, memory and keys stay on your own machine.
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f5a524">
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-17153b">
  <img alt="Price: free" src="https://img.shields.io/badge/price-free%20forever-2e7d32">
</p>

## Why KoshaAI

- **Free for everyone.** No paid tier, no ads, no account, no telemetry.
- **Local first.** Works fully offline with [Ollama](https://ollama.com). Internet access is off until you switch it on for a chat.
- **Your data stays yours.** Everything is stored as plain files in one folder you can open, back up or delete.

## Features

| Area | What you get |
|---|---|
| Local models | Detects Ollama, lists your pulled models, and lets you download or delete models inside the app |
| API-key models | OpenAI, Anthropic, Google Gemini, Groq, Mistral, OpenRouter, DeepSeek, and any OpenAI-compatible server (LM Studio, llama.cpp, vLLM) |
| Model switching | Change model in the middle of a chat; the history carries over |
| Auto model | Switch on **Auto** and KoshaAI picks the best installed local model for each message (coding, reasoning, images, writing, quick answers) based on the task and your hardware. In manual mode it tips you when another installed model suits better |
| Model library | Browse popular models by task with a fit label for your machine (runs well, slower, too big) and pull them in one click. KoshaAI also suggests a model to download when none of yours suits the task |
| Interview mode | A separate tab that reads a job description and your resume, asks questions for your level (L1 to CEO) and chosen topics, takes spoken or typed answers, then scores each answer, corrects it and shows stronger versions. Ends with a report you can export. The mic needs a speech-to-text provider (OpenAI, Groq or a local Whisper server); system dictation works without one |
| Compare mode | Answer one message with two models side by side, then keep the answer you prefer |
| Attachments | Attach, drop or paste text files and images; images go to vision models |
| Assistants | Saved roles with their own instructions, temperature and optional model |
| Prompt library | Type `/` for reusable prompts such as `/summarize`, `/explain`, `/translate`; add your own |
| Edit and branch | Edit an earlier message or branch from any point; the original chat is kept |
| Command palette | `Ctrl+K` to jump to any chat, model, assistant, prompt or action; keyboard shortcuts for common actions |
| Context and cost meter | Shows how full the context window is, and an estimated cost for API models when you enter prices |
| GPU / CPU | Auto, GPU-only or CPU-only. In Auto, a model that fails to load on the GPU is retried on the CPU. The status bar shows the GPU/CPU split and tokens per second |
| Sessions | Unlimited chats saved locally, with folders, pins, full-text search across all chats, rename, delete and Markdown export |
| Session memory | Long chats are summarized in the background so they stay within the model's context |
| Long-term memory | Save facts with `/remember ...` or the Memory panel; view and forget them at any time; switch memory off per chat |
| Internet | Per-chat Web toggle: searches DuckDuckGo (no key needed), reads the top pages, and lists the sources under the reply |
| Chat | Streaming replies, stop, regenerate, Markdown, code blocks with copy, light and dark theme |
| Privacy | API keys are encrypted with your operating system account; links open in your browser, never inside the app |

## Download

Get the latest build from the [Releases page](https://github.com/KBgirishHB/KoshaAI/releases).

| System | File | How to install |
|---|---|---|
| Windows | `KoshaAI Setup <version>.exe` | Run it and follow the installer. If SmartScreen appears, choose **More info**, then **Run anyway** |
| Windows (no install) | `KoshaAI-<version>-win.zip` | Unzip anywhere and run `KoshaAI.exe` |
| macOS | `KoshaAI-<version>.dmg` | Open it and drag KoshaAI to Applications. The first time, right-click the app and choose **Open** |

The builds are not code-signed, which is why Windows and macOS show a warning the first time.

You also need [Ollama](https://ollama.com/download) for local models:

```
ollama pull llama3.2
```

## Run from source

Requires [Node.js](https://nodejs.org) 20 or later.

```
git clone https://github.com/KBgirishHB/KoshaAI.git
cd KoshaAI
npm install
npm start
```

## Build the installer yourself

```
npm run dist
```

This writes `KoshaAI Setup <version>.exe` and `KoshaAI-<version>-win.zip` to `dist/`.
Pushing a tag such as `v0.1.0` makes GitHub Actions build both and attach them to a release.

## Development

| Command | What it does |
|---|---|
| `npm start` | Run the app |
| `npm test` | Test storage, providers and the Markdown renderer in plain Node |
| `npm run preview` | Open the interface in a browser with a fake backend (no Electron needed) |
| `npm run smoke` | Launch the real app against a fake Ollama server and send one message |
| `npm run icons` | Render `assets/logo.svg` to `assets/icon.png` |

```
src/main/       Electron main process: storage, providers, web search, hardware
src/renderer/   The interface: plain HTML, CSS and JavaScript, no framework
assets/         Logo and icons
scripts/        Tests and build helpers
```

## Where your data lives

Open **Settings** to see the folder and open it. It contains:

- `settings.json`: your preferences
- `keys.json`: API keys, encrypted by the operating system
- `memory.json`: long-term memory
- `sessions/`: one JSON file per chat

Nothing is sent anywhere except to the model provider you choose and, when the Web toggle is on, to the search engine and the pages it reads.

## Roadmap

- PDF and Office attachments; chat with a folder of documents
- MCP tool support and a local OpenAI-compatible API server
- Voice input and read-aloud
- Linux build, and code-signed Windows and macOS builds

## Author

Created and maintained by **Girish HB** ([@KBgirishHB](https://github.com/KBgirishHB)).

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements

Inspired by [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai) (private, on-device chat) and
[Freebuff](https://github.com/CodebuffAI/freebuff) (free for everyone, many providers). KoshaAI shares no code with either.

## License

[MIT](LICENSE)
