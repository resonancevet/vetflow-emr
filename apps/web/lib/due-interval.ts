import {
  formatUsDate as formatUsDateShared,
  parseDateOnly,
  toDateInput,
} from "@/lib/practice-datetime";

export const DUE_INTERVAL_UNITS = ["days", "weeks", "months", "years"] as const;

export type DueIntervalUnit = (typeof DUE_INTERVAL_UNITS)[number];

export { toDateInput };

export function isDueIntervalUnit(value: unknown): value is DueIntervalUnit {
  return (
    typeof value === "string" &&
    (DUE_INTERVAL_UNITS as readonly string[]).includes(value)
  );
}

export function formatDueInterval(
  value: number | null | undefined,
  unit: string | null | undefined
): string | null {
  if (!value || value < 1 || !isDueIntervalUnit(unit)) return null;
  const singular = { days: "day", weeks: "week", months: "month", years: "year" };
  const label = value === 1 ? singular[unit] : unit;
  return `${value} ${label}`;
}

/**
 * Parse a date-only string (YYYY-MM-DD) as a local calendar day at noon.
 * Avoids `new Date("YYYY-MM-DD")` UTC-midnight day shifts.
 */
export function parseDateInputToLocalDate(value: string): Date | null {
  const date = parseDateOnly(value);
  if (!date) return null;
  date.setHours(12, 0, 0, 0);
  return date;
}

/** Format YYYY-MM-DD as zero-padded US MM/DD/YYYY. */
export function formatUsDate(value: string | null | undefined): string | null {
  return formatUsDateShared(value);
}

export function addDueInterval(
  fromDate: string,
  value: number,
  unit: string | null | undefined
): string | null {
  if (!value || value < 1 || !isDueIntervalUnit(unit)) return null;
  const date = parseDateOnly(fromDate);
  if (!date) return null;
  switch (unit) {
    case "days":
      date.setDate(date.getDate() + value);
      break;
    case "weeks":
      date.setDate(date.getDate() + value * 7);
      break;
    case "months":
      date.setMonth(date.getMonth() + value);
      break;
    case "years":
      date.setFullYear(date.getFullYear() + value);
      break;
  }
  return toDateInput(date);
}
