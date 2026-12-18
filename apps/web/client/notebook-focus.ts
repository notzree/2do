// Each editor is one stop between days. Its own Vim handler moves through
// the blocks inside it, including task references that render subtask rows.
export function stepNotebookSurface(current: HTMLElement, direction: 1 | -1, crossWeeks = false) {
	const stops = Array.from(
		current.closest("main")?.querySelectorAll<HTMLElement>(".ProseMirror, .task-row [data-task]") ??
			[],
	).filter((el) => !el.parentElement?.closest(".ProseMirror") && el.getClientRects().length);
	const index = stops.indexOf(current);
	const next = index >= 0 ? stops[index + direction] : undefined;
	if (!next) {
		if (!crossWeeks || index < 0) return false;
		return !current.dispatchEvent(new CustomEvent("notebook-boundary", {
			bubbles: true, cancelable: true, detail: direction,
		}));
	}
	if (next.matches(".ProseMirror")) {
		next.dispatchEvent(new CustomEvent("notebook-enter", { detail: direction }));
	} else {
		next.focus({ preventScroll: true });
		next.scrollIntoView({ block: "nearest", inline: "nearest" });
	}
	return true;
}

export function focusTaskTitle(title: HTMLElement, direction?: 1 | -1) {
	if (title.closest(".embedded.taskRef")) {
		title.dispatchEvent(
			new CustomEvent("notebook-select-task", { bubbles: true, detail: direction }),
		);
	} else {
		title.focus({ preventScroll: true });
		title.scrollIntoView({ block: "nearest", inline: "nearest" });
	}
}
