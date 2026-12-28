export type CalendarInput = {
  publishScheduledEvent?: boolean;
  scheduledEventId?: string | null;
  scheduledEventLocation?: string | null;
  durationMinutes?: number;
};

export type CalendarOptions = Required<CalendarInput>;

export function calendarOptions(
  input: CalendarInput, start: Date | undefined, enabled: boolean, existing?: CalendarOptions,
): CalendarOptions {
  const publish = input.publishScheduledEvent ?? existing?.publishScheduledEvent ?? false;
  const prior = existing?.scheduledEventId ?? null;
  const id = input.scheduledEventId?.trim() || prior;
  const location = (input.scheduledEventLocation ?? existing?.scheduledEventLocation)?.trim() || null;
  const duration = input.durationMinutes ?? existing?.durationMinutes ?? 120;
  if (typeof publish !== "boolean") throw new Error("Invalid publishing choice.");
  if (publish && !enabled) throw new Error("Discord Events are disabled for this server.");
  if (publish && (!start || !location || location.length > 100)) {
    throw new Error("Provide a start time and a location of up to 100 characters.");
  }
  if (publish && !prior && start && start.getTime() <= Date.now()) {
    throw new Error("Choose a future start time for Discord Events.");
  }
  if (publish && id && !/^\d{17,20}$/.test(id)) throw new Error("Invalid Discord event ID.");
  if (prior && id !== prior) throw new Error("Disconnect the existing event first.");
  if (!Number.isInteger(duration) || duration < 1 || duration > 10080) {
    throw new Error("Duration must be between 1 and 10080 minutes.");
  }
  return {
    publishScheduledEvent: publish,
    scheduledEventId: publish ? id : prior,
    scheduledEventLocation: publish ? location : null,
    durationMinutes: duration,
  };
}
