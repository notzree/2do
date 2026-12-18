import { useSyncExternalStore } from "react";
import { rememberPushScope } from "./push-scope.ts";
import createClient from "openapi-fetch";
import type { paths } from "./openapi.d.ts";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import { dayPage, dayPages, pageBatchSize, plannerScopeHeader, type DayPage } from "@2do/api/notebook";

export const queryClient = new QueryClient({
	defaultOptions: { queries: { staleTime: 15_000, retry: 1 } },
});
export const planKey = ["planner", "tasks"] as const;
export const refreshPlanner = () => Promise.all([
  queryClient.invalidateQueries({queryKey:["planner"]}),
  queryClient.invalidateQueries({queryKey:["chats"]}),
]);

type ScopedPage = DayPage & { plannerScope?: string };
type PageRead = PromiseWithResolvers<ScopedPage> & { date: string; signal: AbortSignal };
const pendingPages: PageRead[] = [];

// Keep the day as the unit of cache, cancellation, conflict recovery and PUT.
// Sibling editors mounted in one render share a bounded network read.
async function readPages(batch: PageRead[]) {
	const active = batch.filter(({ signal }) => !signal.aborted);
	for (const read of batch) if (read.signal.aborted) read.reject(read.signal.reason);
	if (!active.length) return;
	const controller = new AbortController();
	const cancel = () => {
		for (const read of active) if (read.signal.aborted) read.reject(read.signal.reason);
		if (active.every(({ signal }) => signal.aborted)) controller.abort();
	};
	for (const { signal } of active) signal.addEventListener("abort", cancel);
	try {
		const signal = controller.signal;
		const dates = [...new Set(active.map(read => read.date))];
		const result = dates.length === 1
			? await api.GET("/api/days/{date}", { params: { path: { date: dates[0] } }, signal })
			: await api.GET("/api/days", { params: { query: { dates: dates.join(",") } }, signal });
		const pages = dates.length === 1
			? [{ date: dates[0], page: dayPage.parse(result.data) }]
			: dayPages.parse(result.data);
		if (pages.length !== dates.length || pages.some((row, i) => row.date !== dates[i]))
			throw new Error("The notebook returned different days. Retry loading this week.");
		const plannerScope = result.response.headers.get(plannerScopeHeader) ?? undefined;
		for (const read of active)
			read.resolve({ ...pages[dates.indexOf(read.date)].page, plannerScope });
	} catch (error) {
		for (const read of active) read.reject(error);
	} finally {
		for (const { signal } of active) signal.removeEventListener("abort", cancel);
	}
}

function queuePage(date: string, signal: AbortSignal) {
	const read = { date, signal, ...Promise.withResolvers<ScopedPage>() };
	if (!pendingPages.length) queueMicrotask(() => {
		while (pendingPages.length) void readPages(pendingPages.splice(0, pageBatchSize));
	});
	pendingPages.push(read);
	return read.promise;
}

export function pageQuery(date: string) {
	return queryOptions({
		queryKey: ["planner", "day", date],
		gcTime: 60_000,
		queryFn: async ({ signal, client, queryKey }): Promise<ScopedPage> => {
			const incoming = await queuePage(date, signal);
			const latest = client.getQueryData<ScopedPage>(queryKey);
			return latest && latest.plannerScope === incoming.plannerScope && latest.revision > incoming.revision
				? latest : incoming;
		},
	});
}

export class PlannerRequestError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export const api = createClient<paths>({
	redirect: "error",
	headers: { Accept: "application/json", "X-Twodo-Notebook": "2" },
});
let verifiedScope: string | undefined;
const scopeListeners = new Set<() => void>();
let switchingPlanner = false;
export const isSwitchingPlanner = () => switchingPlanner;
export function useVerifiedScope() {
	return useSyncExternalStore(
		(listener) => {
			scopeListeners.add(listener);
			return () => scopeListeners.delete(listener);
		},
		() => verifiedScope,
		() => undefined,
	);
}
api.use({
	onRequest({ request }) {
		if (verifiedScope && request.method !== "GET" && !request.headers.has(plannerScopeHeader))
			request.headers.set(plannerScopeHeader, verifiedScope);
	},
	async onResponse({ response, request }) {
		const scope = response.headers.get(plannerScopeHeader);
		if ((scope && verifiedScope && scope !== verifiedScope) ||
			(response.status === 412 && request.headers.has(plannerScopeHeader))) {
			if (!switchingPlanner && typeof window !== "undefined") {
				switchingPlanner = true;
				window.location.reload();
			}
			throw new PlannerRequestError(412, "The active planner changed. Reopen this account to recover its drafts.");
		}
		if (scope && verifiedScope !== scope) {
			verifiedScope = scope;
			for (const listener of scopeListeners) listener();
			void rememberPushScope(scope).catch(() => {});
		}
		if (!response.ok) {
			const body = await response.json().catch(() => null);
			throw new PlannerRequestError(
				response.status,
				typeof body?.error === "string"
					? body.error
					: "Could not reach your planner. Reload to sign in again.",
			);
		}
		if (
			request.headers.get("Accept") === "application/json" &&
			response.status !== 204 &&
			!response.headers.get("Content-Type")?.includes("application/json")
		)
			throw new Error("Could not reach your planner. Reload to sign in again.");
	},
});

export const getVerifiedScope = () => verifiedScope;
