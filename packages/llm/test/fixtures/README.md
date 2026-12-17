# Provider stream fixtures

Hand-written from the providers' documented streaming formats, not recorded: no provider key
was available when they were written (2026-12-17).

- `openai-stream.sse`: OpenAI chat completion chunks with `stream_options.include_usage`, the
  usage in a final chunk with empty `choices`, cached tokens in `prompt_tokens_details`.
- `deepseek-stream.sse`: DeepSeek, usage on the last chunk with `prompt_cache_hit_tokens` and
  `prompt_cache_miss_tokens`, finish reason `length`.
- `ollama-stream.sse`: Ollama's OpenAI-compatible endpoint without a usage chunk.
- `errors.json`: OpenAI-style error bodies for 401, 429, 400 (context length), 408 and 503. The
  key in the 401 message is a fake unique string the tests search for.

Replace them with recorded, redacted streams once a key is available; the tests should keep
passing unchanged.
