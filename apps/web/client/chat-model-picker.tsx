import { chatModel } from "@2do/api/chats";
import { useChatModelSettings } from "./chat-model-settings.ts";

const models = Object.entries(chatModel.enum);

export function ChatModelPicker({ chat, disabled }: { chat?: string; disabled?: boolean }) {
  const { settings, save } = useChatModelSettings(chat);
  const current = settings.data;
  const value = save.isPending ? save.variables : chat ? current?.override : current?.defaultModel;
  const defaultName = models.find(([, id]) => id === current?.defaultModel)?.[0];
  return (
    <div className="chat-model-picker">
      <select aria-label={chat ? "Chat model" : "Default chat model"} value={value ?? ""}
        disabled={disabled || !current || save.isPending}
        onChange={event => save.mutate(event.target.value ? chatModel.parse(event.target.value) : null)}>
        {!current && <option value="">{settings.isError ? "Model unavailable" : "Loading models…"}</option>}
        {chat && current && <option value="">Default · {defaultName}</option>}
        {models.map(([name, id]) => <option key={id} value={id}>{name}</option>)}
      </select>
      {settings.isError && <button type="button" onClick={() => void settings.refetch()}>Retry models</button>}
      {save.isError && <small role="alert">{save.error.message}</small>}
    </div>
  );
}
