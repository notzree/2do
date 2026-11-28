import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { chatModelSettings, type ChatModel, type ChatModelSettings } from "@2do/api/chats";
import { api } from "./query.ts";

const settingsKey = ["chat-model-settings"] as const;
const modelWriteKey = ["set-chat-model"] as const;

export function useSavingChatModel() {
  return useIsMutating({ mutationKey: modelWriteKey }) > 0;
}

export function useChatModelSettings(chat?: string) {
  const client = useQueryClient();
  const queryKey = chat ? [...settingsKey, "chat", chat] : [...settingsKey, "default"];
  const params = { query: { chat } };
  const settings = useQuery({
    queryKey,
    queryFn: async ({ signal }) => chatModelSettings.parse((await api.GET("/api/chat-model-settings", { params, signal })).data),
  });
  const save = useMutation({
    mutationKey: [...modelWriteKey, chat ?? "default"],
    mutationFn: async (model: ChatModel | null) => chatModelSettings.parse(
      (await api.PUT("/api/chat-model-settings", { params, body: { model } })).data,
    ),
    onSuccess: async (saved) => {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, saved);
      if (!chat) {
        const conversations = { queryKey: [...settingsKey, "chat"] };
        client.setQueriesData<ChatModelSettings>(conversations, old => old && { ...old, defaultModel: saved.defaultModel });
        await client.invalidateQueries(conversations);
      }
    },
  });
  return { settings, save };
}
