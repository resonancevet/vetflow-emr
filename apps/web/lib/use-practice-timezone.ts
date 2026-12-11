"use client";

import { trpc } from "@/lib/trpc";
import { resolvePracticeTimezone } from "@/lib/practice-datetime";

/**
 * Practice IANA timezone for staff UI (schedule, timestamps, “today”).
 * Falls back to America/New_York until the query resolves.
 */
export function usePracticeTimezone(): string {
  const { data } = trpc.settings.getPracticeTimezone.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });
  return resolvePracticeTimezone(data?.timezone);
}
