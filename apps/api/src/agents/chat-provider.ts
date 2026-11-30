import { cloudflareBindingProvider, type CloudflareAIBinding } from "@flue/runtime/cloudflare/workers-ai";
import { chatModel } from "../interfaces/chats.ts";
import { orderCopilotToolDefinitions } from "../mcp/copilot-catalog.ts";

export function chatProvider(binding: CloudflareAIBinding) {
  const provider = cloudflareBindingProvider({
    binding: {
      run(model, inputs, options) {
        const tools = inputs.tools;
        return binding.run(model,
          Array.isArray(tools) ? { ...inputs, tools: orderCopilotToolDefinitions(tools) } : inputs,
          options);
      },
    },
    // Flue sends the conversation's session affinity to Workers AI. This
    // switch only bypasses AI Gateway's cache of complete responses.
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
