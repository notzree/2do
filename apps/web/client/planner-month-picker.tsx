import { useId, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button, Popover } from "react-aria-components/DatePicker";
import { Dialog, DialogTrigger } from "react-aria-components/Dialog";
import "./planner-date-picker.css";

const monthPattern = "(?!0000)[0-9]{4}-(0[1-9]|1[0-2])";
const validMonth = new RegExp("^" + monthPattern + "$");
const monthName = new Intl.DateTimeFormat(undefined, { month: "short", calendar: "gregory" });

function MonthChoices({ value, select }: { value: string; select: (month: string) => void }) {
  const [year, setYear] = useState(() => validMonth.test(value) ? Number(value.slice(0, 4)) : new Date().getFullYear());
  return <>
    <div className="planner-calendar-header">
      <h2 aria-live="polite">{year}</h2>
      <button type="button" aria-label="Previous year" disabled={year <= 1} onClick={() => setYear(year - 1)}><ChevronLeft size={16} /></button>
      <button type="button" aria-label="Next year" disabled={year >= 9999} onClick={() => setYear(year + 1)}><ChevronRight size={16} /></button>
    </div>
    <div className="planner-month-grid">
      {Array.from({ length: 12 }, (_, index) => {
        const month = String(year).padStart(4, "0") + "-" + String(index + 1).padStart(2, "0");
        return <button key={month} type="button" aria-pressed={month === value} onClick={() => select(month)}>
          {monthName.format(new Date(2000, index, 1))}
        </button>;
      })}
    </div>
  </>;
}

export function PlannerMonthPicker({ label, name, defaultValue }: { label: string; name: string; defaultValue: string }) {
  const [value, setValue] = useState(defaultValue);
  const id = useId();
  return <div className="planner-picker">
    <label htmlFor={id}>{label}</label>
    <div className="planner-picker-field">
      <input className="planner-month-input" id={id} name={name} required pattern={monthPattern}
        title="YYYY-MM" placeholder="YYYY-MM" value={value} onChange={event => setValue(event.target.value)} />
      <DialogTrigger>
        <Button className="planner-picker-trigger" aria-label={"Choose " + label.toLowerCase()}><CalendarDays size={16} /></Button>
        <Popover className="planner-calendar-popover" placement="bottom end" offset={5}>
          <Dialog aria-label={label} className="planner-calendar-dialog">
            {({ close }) => <MonthChoices value={value} select={month => { setValue(month); close(); }} />}
          </Dialog>
        </Popover>
      </DialogTrigger>
    </div>
  </div>;
}
