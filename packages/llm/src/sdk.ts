// A lazy import of a provider namespace retains unrelated models and tools in the MV3 worker.
export { AnthropicMessagesLanguageModel } from "@ai-sdk/anthropic/internal";
export { GoogleLanguageModel } from "@ai-sdk/google/internal";
export { OpenAIResponsesLanguageModel } from "@ai-sdk/openai/internal";
export { createOpenAICompatible } from "@ai-sdk/openai-compatible";
export { generateId, isStepCount, readUIMessageStream, streamText } from "ai";
