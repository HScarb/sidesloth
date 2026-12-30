# sidesloth

[中文](README.zh-CN.md)

An open-source browser side-panel agent for Chrome and Edge (Manifest V3). It works in the
browser you are already signed in to: summarize and ask about pages, summarize video
subtitles (YouTube, Bilibili, opt-in X posts), extract and tidy data, research web pages and APIs, and
automate forms and chats — with you confirming anything that submits or sends.

- **Bring your own key.** No backend, no account, no telemetry. Your key is stored locally
  and sent only to the model provider you configure.
- **Fast and light first.** Nothing is injected or polled until you open the panel or start a
  task. CI checks size, startup, input latency and long tasks on every change.

## Status

M0 is code complete; store listing is pending. The side panel reads the current page, lists its
sections and highlights them, and, with your own model providers (OpenAI-compatible Chat Completions,
OpenAI Responses, Anthropic Messages or Gemini, set up on the options page), summarizes the page or
answers questions with citations that jump back to the page.

Right-click an empty area of a page and choose **Translate page (bilingual) / Show original**. Visible
passages go to your chosen model as you scroll, without opening the panel. Choose the same item to stop
and remove translations. In **Settings → Model services**, you can pick a separate translation model
and expand the translation settings to choose a language and limit concurrent batches (default: 2).

[In progress](docs/plans/2026-12-21-background-agent-runtime.md): local conversation history across
pages, replies that continue when the panel closes, and an Agent mode that compares tabs and can fill in
forms and operate pages in the same window.

With Node 24 and pnpm 10.33.2, run
`pnpm install --frozen-lockfile`, `pnpm check`, `pnpm test` and `pnpm build`. In a fresh Chrome or Edge 116+ profile, enable
developer mode on the extensions page and load the unpacked `apps/extension/.output/chrome-mv3`.
The [test checklist](docs/subsystems/page-reading.md) is in Chinese.
After building, run `pnpm size`. Install the test browser once with
`pnpm exec playwright install --no-shell chromium`, then run `pnpm test:e2e` and `pnpm bench`.
`pnpm zip` builds the store zip. `pnpm eval` runs the page QA eval (set `SIDESLOTH_EVAL_BASE_URL`,
`SIDESLOTH_EVAL_API_KEY` and `SIDESLOTH_EVAL_MODEL` for a real model). Privacy: [docs/privacy.md](docs/privacy.md) (in Chinese).
See the [M0 plan](docs/plans/2026-12-16-m0-code-structure.md) (in Chinese).

## Contributing

Coding agents and people start at [AGENTS.md](AGENTS.md) and
[docs/workflow.md](docs/workflow.md).

## License

[Apache-2.0](LICENSE)
