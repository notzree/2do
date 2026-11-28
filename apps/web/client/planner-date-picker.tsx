import { getLocalTimeZone, parseDate, parseDateTime, today, toCalendarDate, toCalendarDateTime } from "@internationalized/date";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import {
  Button, Calendar, CalendarCell, CalendarGrid, DateInput, DatePicker, DateSegment,
  Group, Label, Popover,
} from "react-aria-components/DatePicker";
import { Dialog } from "react-aria-components/Dialog";
import { Heading } from "react-aria-components/Heading";
import { usePreferences } from "./preference-store.ts";
import "./planner-date-picker.css";

export function PlannerDatePicker({ label, name, value, defaultValue, placeholderDay, min, withTime, required, disabled, onChange }: {
  label: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  placeholderDay?: string;
  min?: string;
  withTime?: boolean;
  required?: boolean;
  disabled?: boolean;
  onChange?: (value: string) => void;
}) {
  const weekStart = usePreferences(prefs => prefs.weekStart);
  const parse = withTime ? parseDateTime : parseDate;
  const placeholder = placeholderDay ? parseDate(placeholderDay) : undefined;
  const currentDay = today(getLocalTimeZone());
  const minimum = min ? parse(min) : undefined;
  const choose = "Choose " + label.toLowerCase();
  return (
    <DatePicker className="planner-picker" name={name}
      value={value === undefined ? undefined : value ? parse(value) : null}
      defaultValue={defaultValue ? parse(defaultValue) : undefined}
      granularity={withTime ? "minute" : "day"} minValue={minimum}
      placeholderValue={withTime && placeholder ? toCalendarDateTime(placeholder) : placeholder}
      firstDayOfWeek={weekStart === 1 ? "mon" : "sun"} validationBehavior="native"
      isRequired={required} isDisabled={disabled}
      onChange={date => onChange?.(date ? date.toString().slice(0, withTime ? 16 : 10) : "")}>
      {({ state }) => <>
        <Label>{label}</Label>
        <Group className="planner-picker-field">
          <DateInput className="planner-picker-input">{segment => <DateSegment segment={segment} />}</DateInput>
          <Button className="planner-picker-trigger" aria-label={choose}><CalendarDays size={16} /></Button>
        </Group>
        <Popover className="planner-calendar-popover" placement="bottom end" offset={5}>
          <Dialog aria-label={choose} className="planner-calendar-dialog">
            <Calendar>
              <div className="planner-calendar-header">
                <Heading />
                <Button slot="previous" aria-label="Previous month"><ChevronLeft size={16} /></Button>
                <Button slot="next" aria-label="Next month"><ChevronRight size={16} /></Button>
              </div>
              <CalendarGrid weekdayStyle="short">{date => <CalendarCell date={date} />}</CalendarGrid>
            </Calendar>
            <div className="planner-calendar-actions">
              <button type="button" disabled={minimum && currentDay.compare(toCalendarDate(minimum)) < 0}
                onClick={() => state.setDateValue(currentDay)}>Today</button>
              <button type="button" disabled={!state.value} onClick={() => { state.setValue(null); state.close(); }}>Clear</button>
            </div>
          </Dialog>
        </Popover>
      </>}
    </DatePicker>
  );
}
