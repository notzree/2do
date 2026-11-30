import * as Menu from "@radix-ui/react-dropdown-menu";
import { useRef } from "react";
import { AtSign, Check, ChevronDown, GitBranch, Link2, Maximize2, MessageCircle, Paperclip, Plus, Sparkles, SquarePen, X } from "lucide-react";
import { chatLocation, openAgents } from "./agents-navigation.ts";
import { ChatModelPicker } from "./chat-model-picker.tsx";
import { newSideChat, selectChat } from "./chats.ts";

export function QuickChatHeader({ id, options, busy, archived, close }: {
  id: string;
  options: { id: string; title: string; draft?: boolean }[];
  busy: boolean;
  archived: boolean;
  close: () => void;
}) {
  const selected = options.find(chat => chat.id === id);
  const title = selected?.title ?? "Side chat";
  return (
    <header className="quick-chat-head">
      <span className="quick-avatar" aria-hidden="true"><Sparkles size={20} /></span>
      <div className="quick-identity">
        <Menu.Root modal={false}>
          <Menu.Trigger className="quick-thread" aria-label={`Switch conversation, current conversation: ${title}`}>
            <span>{title}</span><ChevronDown size={13} />
          </Menu.Trigger>
          <Menu.Content className="chat-menu quick-chat-menu" align="start" sideOffset={8} collisionPadding={12} aria-label="Conversations">
            <Menu.Label className="chat-menu-label">Conversations</Menu.Label>
            <Menu.RadioGroup value={id} onValueChange={selectChat}>
              {options.map(chat => (
                <Menu.RadioItem key={chat.id} value={chat.id} textValue={chat.title} className="chat-menu-item">
                  {chat.id === "me" ? <MessageCircle size={16} /> : <GitBranch size={16} />}
                  <span>{chat.title}</span>
                  <Menu.ItemIndicator><Check size={15} /></Menu.ItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Content>
        </Menu.Root>
        {!archived && <ChatModelPicker chat={id} disabled={busy} />}
      </div>
      <button className="chat-icon" type="button" title="New side chat" aria-label="New side chat" onClick={newSideChat}><SquarePen size={17} /></button>
      <button className="chat-icon" type="button" title="Open Agents" aria-label="Open Agents" onClick={() => openAgents(chatLocation(id))}><Maximize2 size={16} /></button>
      <button className="chat-icon quick-close" type="button" title="Close chat" aria-label="Close the chat" onClick={close}><X size={17} /></button>
    </header>
  );
}

export function QuickChatAdd({ attach, reference, link, canAttach }: {
  attach: () => void; reference: () => void; link: () => void; canAttach: boolean;
}) {
  const returnToComposer = useRef(false);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="quick-add" aria-label="Add to message" title="Add to message"><Plus size={21} /></Menu.Trigger>
      <Menu.Content className="chat-menu quick-chat-menu" aria-label="Add to message"
        side="top" align="start" sideOffset={10} collisionPadding={12}
        onCloseAutoFocus={event => {
          if (returnToComposer.current) {
            event.preventDefault();
            returnToComposer.current = false;
            reference();
          }
        }}>
        <Menu.Item className="chat-menu-item" disabled={!canAttach} onSelect={attach}><Paperclip size={16} />Attach an image</Menu.Item>
        <Menu.Item className="chat-menu-item" onSelect={() => { returnToComposer.current = true; }}><AtSign size={16} />Add a reference</Menu.Item>
        <Menu.Item className="chat-menu-item" onSelect={link}><Link2 size={16} />Link a workspace proposal</Menu.Item>
      </Menu.Content>
    </Menu.Root>
  );
}
