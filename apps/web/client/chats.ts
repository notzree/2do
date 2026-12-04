import { notebookCommentsKey } from "./agent-inbox-api.ts";
import { mentionContext, type Mention } from "./chat-mentions.ts";
import { prepareAdmission } from "./chat-admission.ts";
import {currentAgents,openAgents,chatLocation} from "./agents-navigation.ts";
import { captureDraftSelection } from "./agent-editor.ts";
import { setActivePanel, useWorkspacePanels } from "./workspace-panels.ts";
import { followDeviceSubmission,tabIdentity } from "./device-delivery.ts";
import { usePreferences } from "./preference-store.ts";
import { dayKey } from "./calendar.ts";
import { create } from "zustand";
import { queryOptions, useMutation } from "@tanstack/react-query";
import { createFlueClient, FlueExecutionError, type FlueClient } from "@flue/sdk";
import { chatList, sideChat, type SideChat, type RegisterChat, type CommentAnchor } from "@2do/api/chats";
import { api, queryClient, refreshPlanner, getVerifiedScope } from "./query.ts";

export const chatsQuery = queryOptions<SideChat[]>({
	queryKey: ["chats"],
  refetchInterval: query => query.state.data?.some(chat => chat.titlePending) ? 2000 : 30000,
	queryFn: async ({ signal }) => chatList.parse((await api.GET("/api/chats", { params:{query:{view:"directory"}}, signal })).data),
});
type ChatAttachment = {id: string; name: string};
export type OutgoingMessage = {
	key: string;
	text: string;
	timestamp: string;
	after: string;
	submissionId?: string;
	attachment?: ChatAttachment;
};
type Composer = {
  comment?: CommentAnchor;
  title?: string;
	mentions?: Mention[];
	replyTarget?: import("./agent-inbox-api.ts").ChatReplyTarget;
	draft: string;
	attachment?: ChatAttachment;
	isNew?: boolean;
	busy?: boolean;
	admitting?: boolean;
	error?: string;
	outgoing?: OutgoingMessage;
	version?: number;
};
export const emptyComposer: Composer = { draft: "" };
export const useChats = create<{
	selected: string;
	composers: Record<string, Composer>;
	focus: number;
}>(() => ({ selected: "me", composers: {}, focus: 0 }));

function update(id: string, patch: Partial<Composer>) {
	useChats.setState((s) => ({
		composers: { ...s.composers, [id]: { ...emptyComposer, ...s.composers[id], ...patch } },
	}));
}
let selectedTaskForChat: string | undefined;
let quickChatOrigin: HTMLElement | null = null;
export function captureChatTask(taskId?:string) { selectedTaskForChat = taskId; }
export function selectChat(id: string, origin?: HTMLElement | null) {
	if(currentAgents()) {useChats.setState({selected:id});openAgents(chatLocation(id));return;}
	if (origin) quickChatOrigin = origin;
	else if (useWorkspacePanels.getState().activePanel?.kind !== "chat") {
		const target = document.activeElement;
		quickChatOrigin = target instanceof HTMLElement && target !== document.body ? target : null;
	}
	useChats.setState((s) => ({ selected: id, focus: s.focus + 1 }));
	setActivePanel({ kind: "chat" });
}
export function closeQuickChat() {
	const origin = quickChatOrigin;
	quickChatOrigin = null;
	setActivePanel(null);
	requestAnimationFrame(() => {
		if (useWorkspacePanels.getState().activePanel) return;
		const target = origin?.isConnected && origin.getClientRects().length
			? origin : document.querySelector<HTMLElement>("[data-chat-launch]");
		if (target?.matches(".ProseMirror")) target.dispatchEvent(new Event("notebook-refocus"));
		else target?.focus({ preventScroll: true });
	});
}
export function newSideChat() {
	const empty = Object.entries(useChats.getState().composers).find(
		([, c]) => c.isNew && !c.comment && !c.draft && !c.busy,
	);
	const id = empty?.[0] ?? crypto.randomUUID();
	update(id, { isNew: true });
	selectChat(id);
	return id;
}
export function setChatError(id: string, error: unknown) {
	update(id, { error: error instanceof Error ? error.message : "Could not reach the agent." });
}
export function setChatReplyTarget(id:string, target:Composer["replyTarget"]) { update(id,{replyTarget:target,error:undefined}); }
export function setDraft(id: string, draft: string, replyTarget?:Composer["replyTarget"], mentions?: Mention[]) {
	update(id, { draft, mentions, ...(replyTarget ? {replyTarget}:{}), error:undefined });
}
export function setAttachment(id:string, attachment?: Composer["attachment"]) { update(id,{attachment}); }
export function chatClient(id: string,scope?:string[],claim?:string): FlueClient {
	const client = createFlueClient({ url: "/api/agents/copilot/" + encodeURIComponent(id), headers:{...(claim&&{"X-2do-Device-Claim":claim}),...(scope?.length && {"X-2do-Context-Scope":JSON.stringify(scope)}),...(getVerifiedScope() && {"X-Planner-Scope":getVerifiedScope()!})} });
	return { ...client, observe: (options) => client.observe({ limit: 200, ...options }) };
}
export async function registerDraftChat(id:string,title:string){
  const draft = useChats.getState().composers[id];
  if(!draft?.isNew)return;
  await registerSideChat(id, draft.comment
    ? { title: (draft.title || title).slice(0, 100), comment: draft.comment }
    : { openingMessage: title.slice(0, 2000) });
  if (draft.comment) void queryClient.invalidateQueries({queryKey:notebookCommentsKey});
  update(id,{isNew:false});
}
async function registerSideChat(id:string,body:RegisterChat){
  const {data}=await api.PUT("/api/chats/{id}",{params:{path:{id}},body});
  const chat=sideChat.parse(data);
  queryClient.setQueryData<SideChat[]>(chatsQuery.queryKey,old=>[chat,...(old??[]).filter(c=>c.id!==chat.id)]);
  void queryClient.invalidateQueries({queryKey:chatsQuery.queryKey});
  return chat;
}
export function startTaskComment(taskId:string,title:string,origin?:HTMLElement | null) {
  const id = crypto.randomUUID();
  update(id,{isNew:true,comment:{kind:"task",taskId},title});
  selectChat(id,origin);
}
export function useOpenProposalComment() {
  return useMutation({
    mutationFn:({itemId,title}:{itemId:string;title:string;origin?:HTMLElement|null}) =>
      registerSideChat(crypto.randomUUID(),{title:title.slice(0,100),comment:{kind:"proposal",itemId}}),
    onSuccess:(chat,{origin}) => {
      selectChat(chat.id,origin);
      void queryClient.invalidateQueries({queryKey:notebookCommentsKey});
    },
  });
}
export async function sendChat(id: string, message: string, afterMessage?: string, mentions: Mention[] = []) {
	const body = message.trim();
	const composer = useChats.getState().composers[id] ?? emptyComposer;
	if ((!body && !composer.attachment) || composer.busy) return;
	const request = body || "Use this attached image.";
  const saved = queryClient.getQueryData(chatsQuery.queryKey)?.find(chat => chat.id === id);
	const notebook = !currentAgents() && !composer.comment && !saved?.comment && (id === "me" || composer.isNew || !!saved);
	const draft = notebook ? captureDraftSelection() : undefined;
	const references = mentionContext(mentions);
	const context = [references.context, draft?.text && "Selected notebook text " + JSON.stringify(draft.text), notebook && selectedTaskForChat && "Selected task " + selectedTaskForChat, composer.attachment && "Attached notebook image " + composer.attachment.id].filter(Boolean);
	const scope=references.scope.length?references.scope:/\b(?:search|find|look up|check)\b.*\b(?:my |all )?side chats?\b/i.test(request)?["active-sides"]:/\b(?:search|find|look up|check)\b.*\bmain chat\b/i.test(request)?["me"]:[];
	if (scope.length > 12) { setChatError(id, new Error("A message can reference up to 12 conversations.")); return; }
	const grants = [...scope, ...references.records];
	if (grants.length > 128) { setChatError(id, new Error("A message can reference up to 128 records and conversations.")); return; }
  const authored = request + (scope.length ? "\n\n[Referenced conversations: "+scope.join(", ")+"]" : "") + (context.length ? "\n\n[Planner context: " + context.join(" · ") + "]" : "");
	const prefs = usePreferences.getState();
	const originUrl = location.href;
	update(id, { draft: "", mentions: undefined, replyTarget: undefined, busy: true, admitting: true, error: undefined });
	try {
		if (!getVerifiedScope()) await api.GET("/api/plan/revision");
		const owner = getVerifiedScope();
		if (!owner) throw new Error("Sign in to the planner before sending a message.");
		const message = `[Planner date ${dayKey(new Date())}, ${Intl.DateTimeFormat().resolvedOptions().timeZone}]\n\n${authored}`;
		const admission = prepareAdmission(owner, id, request, authored, grants, message);
		const { pending } = admission;
		const outgoing = afterMessage === undefined ? undefined : {
			key: pending.key, text: request, timestamp: new Date().toISOString(),
			after: afterMessage, attachment: composer.attachment,
		};
		update(id, { outgoing });
		const claim = await tabIdentity();
		if (getVerifiedScope() !== owner) throw new Error("The active planner changed. Reopen the chat.");
		const client = chatClient(id, pending.scope, claim);
		await registerDraftChat(id,request);
		const receipt = await client.send({
			message: { kind: "user", body: pending.message },
			idempotencyKey: pending.key,
		});
		update(id, { version: (composer.version ?? 0) + 1, admitting: false, attachment: undefined,
			outgoing: outgoing && { ...outgoing, submissionId: receipt.submissionId } });
		// Keep following this submission even when the sidebar switches conversations.
		if (owner && getVerifiedScope() === owner) {
			await followDeviceSubmission(owner,id,receipt,prefs,originUrl,client,draft,admission.acknowledged);
		} else {
			admission.acknowledged();
			await client.wait({...receipt,streamUrl:new URL("/api/agents/copilot/"+encodeURIComponent(id),location.origin).href});
		}
	} catch (e) {
		if (e instanceof FlueExecutionError && e.failure === "aborted") return;
		const unadmitted = useChats.getState().composers[id].admitting;
		update(id, {
			error: e instanceof Error ? e.message : "Could not reach the agent.",
			...(unadmitted && { draft: message, mentions, replyTarget: composer.replyTarget }),
		});
	} finally {
		update(id, { busy: false, admitting: false, outgoing: undefined });
		void refreshPlanner();
	}
}
