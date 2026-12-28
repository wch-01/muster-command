import type { CalendarFields } from "../services/api.service";

export function calendarInput(fields: CalendarFields, startsAt?: string | null): CalendarFields {
  if (!fields.publishScheduledEvent) return { publishScheduledEvent: false };
  const location = fields.scheduledEventLocation?.trim();
  const id = fields.scheduledEventId?.trim();
  const minutes = fields.durationMinutes === undefined ? 120 : fields.durationMinutes;
  if (!startsAt || !location) throw new Error("Set a start time and location to publish on Discord.");
  if (location.length > 100) throw new Error("Keep the location within 100 characters.");
  if (id && !/^\d{17,20}$/.test(id)) throw new Error("Enter a Discord scheduled event ID of 17 to 20 digits.");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
    throw new Error("Enter a duration of 1 to 10080 whole minutes.");
  }
  return { publishScheduledEvent: true, scheduledEventId: id || null, scheduledEventLocation: location, durationMinutes: minutes };
}

function clip(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function signupLabel(slot: { category: string; label: string; buttonLabel?: string }) {
  const custom = slot.buttonLabel?.trim();
  if (custom) return clip(custom, 80);
  const room = 78 - slot.label.length;
  if (room < 2 || !slot.category || slot.category === slot.label) return clip(slot.label, 80);
  return clip(slot.category, room) + ": " + slot.label;
}

export function signupPages<T>(slots: T[]) {
  if (slots.length <= 23) return [slots];
  return Array.from({ length: Math.ceil(slots.length / 20) }, (_, i) => slots.slice(i * 20, i * 20 + 20));
}
