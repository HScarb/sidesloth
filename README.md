# sidesloth

[中文](README.zh-CN.md)

An open-source browser side-panel agent for Chrome and Edge (Manifest V3). It works in the
browser you are already signed in to: summarize and ask about pages, summarize video
subtitles (YouTube, Bilibili), extract and tidy data, research web pages and APIs, and
automate forms and chats — with you confirming anything that submits or sends.

- **Bring your own key.** No backend, no account, no telemetry. Keys stay in your browser.
- **Fast and light first.** Nothing is injected or polled until you open the panel or start a
  task. CI checks size. Startup and input latency checks follow later in M0.

## Status

M0 is in progress. The development build opens a panel with a local input. It cannot
send questions to a model yet. With Node 24 and pnpm 10.33.2, run `pnpm install --frozen-lockfile`,
`pnpm check`, `pnpm test` and `pnpm build`. In a fresh Chrome or Edge 116+ profile, enable
developer mode on the extensions page and load one unpacked variant from `apps/extension/.output`.
Compare `chrome-mv3` (B, toolbar access) and `chrome-mv3-tabs` (A, also shows the URL and offers
site access) in separate profiles. The [test checklist](docs/subsystems/page-reading.md) is in Chinese.
After building, run `pnpm size`. Install the test browser once with
`pnpm exec playwright install --no-shell chromium`, then run `pnpm test:e2e`.
See the [M0 plan](docs/plans/2026-12-16-m0-code-structure.md) (in Chinese).

## Contributing

Coding agents and people start at [AGENTS.md](AGENTS.md) and
[docs/workflow.md](docs/workflow.md).

## License

[Apache-2.0](LICENSE)
