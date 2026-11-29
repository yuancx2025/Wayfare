import { useState } from "react";
import { Linking, Platform } from "react-native";
import { isRunningInExpoGo } from "expo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthSession } from "@/auth/session";
import { classifyTrip } from "@/domain/logic/tripHistory";
import type { Trip } from "@/domain/types";
import {
  calendarNamespace, calendarProblem, calendarStatus, removeTripFromCalendar, requestCalendarPermission, syncTripToCalendar,
  type CalendarProblem, type CalendarStatus, type SyncResult,
} from "@/lib/calendar";

/**
 * Calendar export state for one trip. `status` is null until the stored export record has been read. A missing
 * permission is reported in `problem`, not thrown; calendar write failures reject so the caller can show them.
 */
export function useCalendarExport(trip: Trip | undefined, today: string) {
  const { mode, userId } = useAuthSession();
  const namespace = calendarNamespace(mode, userId);
  const queryClient = useQueryClient();
  const supported = (Platform.OS === "ios" || Platform.OS === "android") && !isRunningInExpoGo();
  const canExport = supported && !!trip && classifyTrip(trip, today) !== "past";
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CalendarProblem | null>(null);

  // Favorites and visited status don't change the calendar, but itinerary edits do.
  const queryKey = ["calendarStatus", namespace, trip?.id, trip?.destination, trip?.days];
  const query = useQuery({
    queryKey,
    queryFn: () => calendarStatus(trip!, namespace),
    enabled: supported && !!trip,
  });
  const status: CalendarStatus | null = query.data ?? null;
  const setStatus = (next: CalendarStatus) => queryClient.setQueryData(queryKey, next);

  const sync = async (): Promise<SyncResult | null> => {
    if (!canExport || !trip) return null;
    setBusy(true);
    setProblem(null);
    try {
      const issue = calendarProblem(await requestCalendarPermission());
      if (issue) {
        setProblem(issue);
        return null;
      }
      const result = await syncTripToCalendar(trip, namespace);
      setStatus("synced");
      return result;
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<number> => {
    if (!supported || !trip) return 0;
    setBusy(true);
    try {
      const removed = await removeTripFromCalendar(trip.id, namespace);
      setStatus("none");
      return removed;
    } finally {
      setBusy(false);
    }
  };

  return {
    supported,
    canExport,
    status,
    checking: query.isLoading,
    busy,
    problem,
    exported: status === "synced" || status === "stale",
    refresh: () => { if (supported && trip) void query.refetch(); },
    sync,
    remove,
    clearProblem: () => setProblem(null),
    openSettings: () => { void Linking.openSettings(); },
  };
}

export type CalendarExport = ReturnType<typeof useCalendarExport>;
