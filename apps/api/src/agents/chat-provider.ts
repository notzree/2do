import { cloudflareBindingProvider, type CloudflareAIBinding } from "@flue/runtime/cloudflare/workers-ai";
import { chatModel } from "../interfaces/chats.ts";

export function chatProvider(binding: CloudflareAIBinding) {
  const provider = cloudflareBindingProvider({
    binding,
    gateway: { id: "default", collectLog: false, skipCache: true },
  });
  // Workers AI chat schemas accept an empty string for tool-only assistant messages.
  // Granite and GPT-OSS reject the null that Flue would otherwise send on the next call.
  const offered = new Set<string>(chatModel.options);
  const models = provider.getModels().map(model => offered.has(model.id)
    ? { ...model, compat: { ...model.compat, requiresNonNullAssistantContent: true } }
    : model);
  return { ...provider, getModels: () => models };
}
