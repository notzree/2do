// Abort the binding request and release the queue slot even if a provider ignores cancellation.
// Only the returned promise can reach settlement; a late provider reply has no storage callback.
const maxProviderWaitMs = 45_000;

export async function withProviderDeadline<T>(
	leaseUntil: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const timeoutMs = Math.min(maxProviderWaitMs, leaseUntil - Date.now());
	if (timeoutMs <= 0) throw new DOMException("Lease expired before inference", "TimeoutError");
	const controller = new AbortController();
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => {
		const error = new DOMException("Inference deadline exceeded", "TimeoutError");
		timeout.reject(error);
		controller.abort(error);
	}, timeoutMs);
	try {
		return await Promise.race([run(controller.signal), timeout.promise]);
	} finally {
		clearTimeout(timer);
	}
}
