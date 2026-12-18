# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **Report a vulnerability** button under the repository's Security tab, and include the steps to reproduce and the version affected. You should get a reply within a week.

## How KoshaAI protects you

- The interface runs sandboxed with context isolation and no Node.js access.
- Model output is HTML-escaped before it is shown.
- Links open in your browser, never inside the app.
- API keys are encrypted with your operating system account.
- Web access is off by default and only reads `http` and `https` pages.
