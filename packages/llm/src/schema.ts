import * as z from "zod/mini";
import type { ProviderConfig } from "./types";

const httpUrl = z.string().check(
  z.refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }, "baseURL must be an http(s) URL"),
);
const name = z.string().check(z.trim(), z.minLength(1));

export const providerConfigSchema: z.ZodMiniType<ProviderConfig> = z.object({
  kind: z.literal("openai-compatible"),
  baseURL: httpUrl,
  apiKey: z.string(),
  mainModel: name,
  cheapModel: z.nullable(name),
});
