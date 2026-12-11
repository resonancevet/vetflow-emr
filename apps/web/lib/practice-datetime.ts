const DEFAULT_PRACTICE_TIMEZONE = "America/New_York";

export function resolvePracticeTimezone(timezone?: string | null): string {
  const value = timezone?.trim();
  return value || DEFAULT_PRACTICE_TIMEZONE;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Calendar Y-M-D / wall-clock parts for an instant in a timezone. */
export function getZonedParts(
  value: Date | string,
  timezone?: string | null,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "0";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
  };
}

/**
 * Parse YYYY-MM-DD (or ISO prefix) as a local calendar date at local midnight.
 * Avoids `new Date("YYYY-MM-DD")` UTC-midnight day shifts.
 */
export function parseDateOnly(
  value: string | Date | null | undefined,
): Date | null {
  if (!value) return null;
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const date = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
      );
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local calendar Y-M-D for `<input type="date">` (not UTC). */
export function toDateInput(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Today's calendar date as YYYY-MM-DD.
 * Pass practice timezone when available; otherwise uses the runtime's local calendar.
 */
export function todayDateInput(
  timezone?: string | null,
  instant: Date = new Date(),
): string {
  if (timezone == null || timezone === "") {
    return toDateInput(instant);
  }
  const parts = getZonedParts(instant, timezone);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/** Format an instant for client-facing emails/SMS in the practice timezone. */
export function formatPracticeDate(
  d: Date | string,
  timezone?: string | null,
): string {
  return new Date(d).toLocaleDateString("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

export function formatPracticeTime(
  d: Date | string,
  timezone?: string | null,
): string {
  return new Date(d).toLocaleTimeString("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Short date of an instant in the practice timezone (e.g. weight recordedAt). */
export function formatPracticeShortDate(
  d: Date | string | null | undefined,
  timezone?: string | null,
): string {
  if (!d) return "";
  return new Date(d).toLocaleDateString("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatPracticeDateTime(
  d: Date | string | null | undefined,
  timezone?: string | null,
): string {
  if (!d) return "";
  return new Date(d).toLocaleString("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Format a calendar date (YYYY-MM-DD) without timezone day-shift.
 * For true timestamps, prefer formatPracticeShortDate with practice timezone.
 */
export function formatVisitDate(d: Date | string | null | undefined): string {
  if (!d) return "No date";
  if (typeof d === "string") {
    const match = d.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      return new Date(year, month - 1, day).toLocaleDateString("en-US");
    }
  }
  return new Date(d).toLocaleDateString("en-US");
}

/** Alias for date-only display (dob, due dates, onset, etc.). */
export const formatDateOnly = formatVisitDate;

/** Format YYYY-MM-DD as zero-padded US MM/DD/YYYY. */
export function formatUsDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  return `${match[2]}/${match[3]}/${match[1]}`;
}

export function toVisitDateInput(d?: Date | string | null): string {
  if (typeof d === "string") {
    const match = d.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1]!;
  }
  const date = d ? new Date(d) : new Date();
  if (Number.isNaN(date.getTime())) {
    return todayDateInput();
  }
  return toDateInput(date);
}

/**
 * Format a Date for `<input type="datetime-local">`.
 * Uses browser-local wall time (datetime-local has no zone). Prefer practice
 * timezone display helpers for read-only UI.
 */
export function toDatetimeLocalValue(
  value: Date | string | null | undefined,
): string {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return toDatetimeLocalValue(new Date());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Pet age from a date-only DOB. Parses YYYY-MM-DD as local calendar date.
 * - short: "2y 3m" / "5 months"
 * - long: "2 years 3 months old" / "5 months old"
 */
export function calculateAge(
  dob: string | Date | null | undefined,
  opts?: {
    asOf?: Date;
    style?: "short" | "long";
    unknownLabel?: string;
  },
): string {
  const style = opts?.style ?? "short";
  const unknown =
    opts?.unknownLabel ?? (style === "long" ? "Unknown age" : "Unknown");
  const birth = parseDateOnly(dob);
  if (!birth) return unknown;

  const asOf = opts?.asOf ?? new Date();
  if (birth.getTime() > asOf.getTime()) return unknown;

  let years = asOf.getFullYear() - birth.getFullYear();
  let months = asOf.getMonth() - birth.getMonth();
  if (asOf.getDate() < birth.getDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) return unknown;

  if (style === "long") {
    if (years === 0) {
      const totalMonths = months;
      return `${totalMonths} month${totalMonths !== 1 ? "s" : ""} old`;
    }
    return `${years} year${years !== 1 ? "s" : ""} old`;
  }

  if (years === 0) {
    return `${months} month${months !== 1 ? "s" : ""}`;
  }
  if (months === 0) {
    return `${years} year${years !== 1 ? "s" : ""}`;
  }
  return `${years}y ${months}m`;
}
