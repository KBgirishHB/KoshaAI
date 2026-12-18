# Contributing to KoshaAI

Thank you for helping. KoshaAI is free for everyone and will stay that way.

## Ground rules

- No telemetry, ads, accounts or paid features.
- Nothing leaves the user's machine unless they chose a provider or switched Web on.
- Keep the app dependency-light: the interface is plain HTML, CSS and JavaScript on purpose.

## Getting started

```
git clone https://github.com/YOUR_USERNAME/koshaai.git
cd koshaai
npm install
npm start
```

Use `npm run preview` to work on the interface in a browser without Electron.

## Before you open a pull request

1. Run `npm test` and make sure it passes.
2. If you changed the interface, check it in both the light and dark theme.
3. Describe what changed and why, and add a line to `CHANGELOG.md`.

## Reporting bugs and ideas

Open an issue. For bugs, include your operating system, the KoshaAI version, the model and provider, and the steps to reproduce.

For security problems, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Conduct

Be respectful and assume good intent. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
