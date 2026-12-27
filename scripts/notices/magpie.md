## Ported code: magpie

Source: https://github.com/yetone/magpie  
License: MIT  
Ported to TypeScript in `packages/llm/src/endpoints.ts`: DetectBase, geminiVersioned, missingV1,
Versioned, AuthHeaders, isClaude, openAIModel and detectModel; and in `packages/llm/src/catalog.ts`
the Gemini model list rules of FetchGemini and input modality and reasoning fields from live.go.
`packages/llm/src/model-catalog.ts` and `scripts/model-catalog.mjs` adapt the catalog lookup,
SameModel, Decorate, vote, family, and borrowed-effort rules from `internal/catalog` and
`internal/provider` at 8db5229ec8a44f69d512b2b638f6c2ac3957cf60.

```text
MIT License

Copyright (c) 2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
