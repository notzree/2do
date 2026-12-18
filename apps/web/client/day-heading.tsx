import type {ReactNode} from "react";
import { RecoverySummary } from "./recovery.tsx";
import { Maximize2 } from "lucide-react";
import { dayKey, formatDate } from "./calendar.ts";
import { CommentMarkerButton } from "./notebook-comments.tsx";

export function DayHeading({ day, vim, toggleFocus, action }: { day: Date; vim: boolean; toggleFocus?: () => void;action?:ReactNode }) {
	const date = dayKey(day);
	return <><div className="day-line">
		<h2>{formatDate(day, { weekday: "long" })}</h2>
		<time dateTime={date}>{formatDate(day, { month: "short", day: "numeric" })}</time>
		<span className="day-rule" />
		<CommentMarkerButton target={date} label={date}/>
		{date === dayKey(new Date()) && <span className="today-dot">Today</span>}
		{action}
		{toggleFocus && <button type="button" className="focus-day" onClick={toggleFocus}
			aria-label={"Focus " + formatDate(day, { weekday: "long", month: "short", day: "numeric" })}
			title={"Focus this day" + (vim ? " (z in Normal mode)" : "")}>
			<Maximize2 size={15} />
		</button>}
	</div><RecoverySummary day={date} /></>;
}
