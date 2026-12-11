"use client";

import { useState, useRef, useEffect, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Calendar,
  Clock,
  User,
  X,
  Loader2,
  Plus,
  Mail,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  formatPracticeTime,
  resolvePracticeTimezone,
} from "@/lib/practice-datetime";
import { usePracticeTimezone } from "@/lib/use-practice-timezone";

// --- Constants ---

const DEFAULT_START_HOUR = 8;
const DEFAULT_END_HOUR = 18;
const HOUR_HEIGHT_DEFAULT = 60;
const HOUR_HEIGHT_LG = 72;

type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "checked_in"
  | "in_exam"
  | "checked_out"
  | "no_show"
  | "cancelled";

const STATUS_COLORS: Record<AppointmentStatus, string> = {
  scheduled: "bg-blue-500",
  confirmed: "bg-blue-500",
  checked_in: "bg-amber-500",
  in_exam: "bg-amber-500",
  checked_out: "bg-green-500",
  no_show: "bg-red-500",
  cancelled: "bg-red-500",
};

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled",
  confirmed: "Confirmed",
  checked_in: "Checked In",
  in_exam: "In Exam",
  checked_out: "Checked Out",
  no_show: "No Show",
  cancelled: "Cancelled",
};

// --- Helpers ---

function formatDate(date: Date, timezone?: string | null): string {
  return date.toLocaleDateString("en-US", {
    timeZone: resolvePracticeTimezone(timezone),
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function formatTime(date: Date, timezone?: string | null): string {
  return formatPracticeTime(date, timezone);
}

function toISODate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

function getTopOffset(
  time: Date,
  hourHeight: number,
  startHour: number
): number {
  const hours = time.getHours() + time.getMinutes() / 60;
  return (hours - startHour) * hourHeight;
}

function getBlockHeight(start: Date, end: Date, hourHeight: number): number {
  const diffMs = end.getTime() - start.getTime();
  const diffHours = diffMs / (1000 * 60 * 60);
  return Math.max(diffHours * hourHeight, 28);
}

/**
 * Assign each appointment a column index inside an overlap cluster so
 * overlapping appointments stagger horizontally instead of stacking on top of
 * each other. Appointments that don't overlap reuse columns.
 */
function layoutAppointments(
  list: Appointment[]
): Map<string, { column: number; columnCount: number }> {
  const sorted = [...list].sort(
    (a, b) =>
      new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  const layout = new Map<string, { column: number; columnCount: number }>();

  type Active = { id: string; end: number; column: number };
  let cluster: { ids: string[]; active: Active[]; maxColumns: number } = {
    ids: [],
    active: [],
    maxColumns: 0,
  };

  const flush = () => {
    for (const id of cluster.ids) {
      const existing = layout.get(id)!;
      layout.set(id, {
        column: existing.column,
        columnCount: cluster.maxColumns,
      });
    }
    cluster = { ids: [], active: [], maxColumns: 0 };
  };

  for (const appt of sorted) {
    const startMs = new Date(appt.startTime).getTime();
    const endMs = new Date(appt.endTime).getTime();

    cluster.active = cluster.active.filter((a) => a.end > startMs);
    if (cluster.active.length === 0 && cluster.ids.length > 0) flush();

    const usedColumns = new Set(cluster.active.map((a) => a.column));
    let column = 0;
    while (usedColumns.has(column)) column += 1;

    cluster.active.push({ id: appt.id, end: endMs, column });
    cluster.ids.push(appt.id);
    cluster.maxColumns = Math.max(
      cluster.maxColumns,
      cluster.active.length,
      column + 1
    );
    layout.set(appt.id, { column, columnCount: cluster.maxColumns });
  }

  if (cluster.ids.length > 0) flush();
  return layout;
}

// --- Types for appointment from API ---

type Appointment = {
  id: string;
  startTime: Date | string;
  endTime: Date | string;
  status: string;
  notes: string | null;
  rabiesPlanned?: boolean;
  isBlock?: boolean;
  title?: string | null;
  patientName: string | null;
  patientSpecies: string | null;
  patientId: string | null;
  clientFirstName: string | null;
  clientLastName: string | null;
  clientId: string | null;
  doctorName: string | null;
  doctorId: string | null;
  typeName: string | null;
  typeColor: string | null;
  typeDuration: number | null;
  roomName: string | null;
};

function appointmentLabel(appointment: Appointment): string {
  if (appointment.isBlock) {
    return appointment.title?.trim() || "Schedule block";
  }
  return appointment.patientName || "Unknown Patient";
}

// --- Components ---

function StatusDot({ status }: { status: string }) {
  const colorClass = STATUS_COLORS[status as AppointmentStatus] || "bg-gray-400";
  return (
    <span
      className={cn("inline-block h-2 w-2 rounded-full shrink-0", colorClass)}
    />
  );
}

function TimeSlots({
  hourHeight,
  startHour,
  endHour,
}: {
  hourHeight: number;
  startHour: number;
  endHour: number;
}) {
  const slots = [];
  for (let hour = startHour; hour <= endHour; hour++) {
    const label =
      hour === 0 || hour === 24
        ? "12 AM"
        : hour < 12
          ? `${hour} AM`
          : hour === 12
            ? "12 PM"
            : `${hour - 12} PM`;
    slots.push(
      <div
        key={hour}
        className="relative"
        style={{ height: hour < endHour ? hourHeight : 0 }}
      >
        <span className="absolute -top-3 right-3 text-xs lg:text-sm text-muted-foreground select-none">
          {label}
        </span>
      </div>
    );
  }
  return <div className="w-16 shrink-0 pt-0">{slots}</div>;
}

function GridLines({
  hourHeight,
  startHour,
  endHour,
}: {
  hourHeight: number;
  startHour: number;
  endHour: number;
}) {
  const lines = [];
  for (let hour = startHour; hour < endHour; hour++) {
    lines.push(
      <div
        key={`h-${hour}`}
        className="absolute left-0 right-0 border-t border-foreground/20 dark:border-foreground/25"
        style={{ top: (hour - startHour) * hourHeight }}
      />
    );
    // Half-hour dashed line
    lines.push(
      <div
        key={`hh-${hour}`}
        className="absolute left-0 right-0 border-t border-dashed border-foreground/10 dark:border-foreground/15"
        style={{ top: (hour - startHour) * hourHeight + hourHeight / 2 }}
      />
    );
  }
  // Bottom line
  lines.push(
    <div
      key="bottom"
      className="absolute left-0 right-0 border-t border-foreground/20 dark:border-foreground/25"
      style={{ top: (endHour - startHour) * hourHeight }}
    />
  );
  return <>{lines}</>;
}

function AppointmentBlock({
  appointment,
  onClick,
  column,
  columnCount,
  hourHeight,
  startHour,
  timezone,
}: {
  appointment: Appointment;
  onClick: () => void;
  column: number;
  columnCount: number;
  hourHeight: number;
  startHour: number;
  timezone?: string | null;
}) {
  const start = new Date(appointment.startTime);
  const end = new Date(appointment.endTime);
  const top = getTopOffset(start, hourHeight, startHour);
  const height = getBlockHeight(start, end, hourHeight);

  // Use the type color or a default
  const bgColor = appointment.typeColor || "#3b82f6";

  // Stagger overlapping appointments across columns so the bottom block stays
  // reachable. Each cluster splits available width evenly.
  const totalCols = Math.max(columnCount, 1);
  const widthPct = 100 / totalCols;
  const leftPct = column * widthPct;

  // Gate the detail line on the actual rendered height (not the raw slot
  // height) so the time range isn't clipped on short blocks.
  const renderedHeight = Math.max(height, 44);
  const showDetails = renderedHeight >= 44;

  return (
    <button
      type="button"
      data-appointment-id={appointment.id}
      onClick={onClick}
      className="absolute rounded-md px-2 py-1 text-left text-xs lg:text-sm leading-tight overflow-hidden cursor-pointer transition-opacity hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1 min-h-11"
      style={{
        top,
        height: renderedHeight,
        left: `calc(${leftPct}% + 2px)`,
        width: `calc(${widthPct}% - 4px)`,
        backgroundColor: `${bgColor}20`,
        borderLeft: `3px solid ${bgColor}`,
      }}
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground truncate">
        <StatusDot status={appointment.status} />
        <span className="truncate">
          {appointmentLabel(appointment)}
          {!appointment.isBlock &&
            (appointment.clientFirstName || appointment.clientLastName) && (
            <span className="ml-1 italic font-normal text-muted-foreground">
              {[appointment.clientFirstName, appointment.clientLastName]
                .filter(Boolean)
                .join(" ")}
            </span>
          )}
        </span>
      </div>
      {showDetails && (
        <div className="text-muted-foreground truncate">
          {appointment.isBlock
            ? "Schedule block"
            : appointment.typeName || "Appointment"}{" "}
          &middot; {formatTime(start, timezone)} - {formatTime(end, timezone)}
        </div>
      )}
    </button>
  );
}

function AppointmentDetailPopover({
  appointment,
  onClose,
  onStatusChange,
  onEdit,
  isUpdating,
  timezone,
}: {
  appointment: Appointment;
  onClose: () => void;
  onStatusChange: (id: string, status: AppointmentStatus) => void;
  onEdit: () => void;
  isUpdating: boolean;
  timezone?: string | null;
}) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const start = new Date(appointment.startTime);
  const end = new Date(appointment.endTime);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  const clientName = [appointment.clientFirstName, appointment.clientLastName]
    .filter(Boolean)
    .join(" ") || "Unknown Client";

  const statusActions: { label: string; status: AppointmentStatus; variant: "default" | "outline" | "destructive" }[] = [];
  const current = appointment.status as AppointmentStatus;

  if (current === "scheduled" || current === "confirmed") {
    statusActions.push({ label: "Check In", status: "checked_in", variant: "default" });
    statusActions.push({ label: "No Show", status: "no_show", variant: "outline" });
    statusActions.push({ label: "Cancel", status: "cancelled", variant: "destructive" });
  } else if (current === "checked_in" || current === "in_exam") {
    statusActions.push({ label: "Check Out", status: "checked_out", variant: "default" });
    if (current === "checked_in") {
      statusActions.push({ label: "In Exam", status: "in_exam", variant: "outline" });
    }
    statusActions.push({ label: "No Show", status: "no_show", variant: "outline" });
  } else if (current === "no_show" || current === "cancelled") {
    statusActions.push({ label: "Reschedule", status: "scheduled", variant: "outline" });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
      <div
        ref={popoverRef}
        className="w-full max-w-sm rounded-lg border border-border bg-card shadow-lg"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <StatusDot status={appointment.status} />
            <span className="text-sm font-medium">
              {STATUS_LABELS[current] || appointment.status}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4 text-muted-foreground" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 py-3 space-y-3">
          <div>
            {appointment.isBlock ? (
              <h3 className="font-semibold text-base">
                {appointmentLabel(appointment)}
              </h3>
            ) : appointment.patientId ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  router.push(`/patients/${appointment.patientId}`);
                }}
                className="text-left font-semibold text-base text-primary hover:underline"
              >
                {appointmentLabel(appointment)}
              </button>
            ) : (
              <h3 className="font-semibold text-base">
                {appointmentLabel(appointment)}
              </h3>
            )}
            {appointment.isBlock ? (
              <p className="text-xs text-muted-foreground">Schedule block</p>
            ) : appointment.patientSpecies ? (
              <p className="text-xs text-muted-foreground">{appointment.patientSpecies}</p>
            ) : null}
          </div>

          <div className="space-y-2 text-sm">
            {!appointment.isBlock && (
            <div className="flex items-center gap-2 text-muted-foreground">
              <User className="h-3.5 w-3.5" />
              <span>Client: {clientName}</span>
            </div>
            )}
            <div className="flex items-center gap-2 text-muted-foreground">
              <Clock className="h-3.5 w-3.5" />
              <span>
                {formatTime(start, timezone)} - {formatTime(end, timezone)}
              </span>
            </div>
            {appointment.doctorName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <User className="h-3.5 w-3.5" />
                <span>Dr. {appointment.doctorName}</span>
              </div>
            )}
            {appointment.typeName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Calendar className="h-3.5 w-3.5" />
                <span>{appointment.typeName}</span>
              </div>
            )}
            {appointment.roomName && (
              <div className="flex items-center gap-2 text-muted-foreground">
                <span className="ml-0.5 h-3.5 w-3.5 text-center text-xs font-bold">#</span>
                <span>{appointment.roomName}</span>
              </div>
            )}
            {appointment.notes && (
              <p className="text-muted-foreground text-xs mt-1 bg-muted/50 rounded p-2">
                {appointment.notes}
              </p>
            )}
          </div>
        </div>

        {/* Actions */}
        {(statusActions.length > 0 || current === "scheduled" || current === "confirmed") && (
          <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
            <Button size="sm" variant="outline" onClick={onEdit}>
              Edit
            </Button>
            {(current === "scheduled" || current === "confirmed") && (
              <SendReminderButton appointmentId={appointment.id} />
            )}
            {statusActions.map((action) => (
              <Button
                key={action.status}
                size="sm"
                variant={action.variant}
                disabled={isUpdating}
                onClick={() => onStatusChange(appointment.id, action.status)}
              >
                {isUpdating ? (
                  <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                ) : null}
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SendReminderButton({ appointmentId }: { appointmentId: string }) {
  const sendReminder = trpc.notifications.sendAppointmentReminder.useMutation({
    onSuccess: (data) => {
      toast.success(
        data.emailId
          ? `Reminder sent (Resend id: ${data.emailId})`
          : "Reminder sent"
      );
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={sendReminder.isPending}
      onClick={() => sendReminder.mutate({ appointmentId })}
    >
      {sendReminder.isPending ? (
        <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
      ) : (
        <Mail className="mr-1.5 h-3 w-3" />
      )}
      Send Reminder
    </Button>
  );
}

// --- Time slot helpers for booking form ---

function formatTimeSlotLabel(hour: number, min: number): string {
  const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  const ampm = hour < 12 ? "AM" : "PM";
  return `${h12}:${String(min).padStart(2, "0")} ${ampm}`;
}

function generateTimeSlots(
  startHour: number,
  endHour: number
): { label: string; value: string }[] {
  const slots: { label: string; value: string }[] = [];
  const lastHour = Math.max(startHour, endHour - 1);

  for (let hour = startHour; hour <= lastHour; hour++) {
    for (const min of [0, 30]) {
      const value = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
      slots.push({ label: formatTimeSlotLabel(hour, min), value });
    }
  }

  return slots;
}

function useDebounce(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function BookingForm({
  onClose,
  defaultDate,
  defaultTime,
  editingAppointment,
  startHour,
  endHour,
}: {
  onClose: () => void;
  defaultDate: Date;
  defaultTime?: string;
  editingAppointment?: Appointment | null;
  startHour: number;
  endHour: number;
}) {
  const modalRef = useRef<HTMLDivElement>(null);
  const utils = trpc.useUtils();
  const isEditing = Boolean(editingAppointment);

  // Compute defaults from the appointment we're editing (if any)
  const initial = (() => {
    if (!editingAppointment) {
      return {
        date: toISODate(defaultDate),
        startTime: defaultTime || "09:00",
        duration: 30,
      };
    }
    const start = new Date(editingAppointment.startTime);
    const end = new Date(editingAppointment.endTime);
    const hh = String(start.getHours()).padStart(2, "0");
    const mm = String(start.getMinutes()).padStart(2, "0");
    return {
      date: toISODate(start),
      startTime: `${hh}:${mm}`,
      duration: Math.max(
        5,
        Math.round((end.getTime() - start.getTime()) / 60000)
      ),
    };
  })();

  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<{
    id: string;
    name: string;
    species: string | null;
    clientFirstName: string | null;
    clientLastName: string | null;
  } | null>(
    editingAppointment && editingAppointment.patientId
      ? {
          id: editingAppointment.patientId,
          name: editingAppointment.patientName ?? "Patient",
          species: editingAppointment.patientSpecies ?? null,
          clientFirstName: editingAppointment.clientFirstName ?? null,
          clientLastName: editingAppointment.clientLastName ?? null,
        }
      : null
  );
  const [showPatientDropdown, setShowPatientDropdown] = useState(false);
  const [typeId, setTypeId] = useState("");
  const [doctorId, setDoctorId] = useState(editingAppointment?.doctorId ?? "");
  const [roomId, setRoomId] = useState("");
  const [date, setDate] = useState(initial.date);
  const [startTime, setStartTime] = useState(initial.startTime);
  const [duration, setDuration] = useState(initial.duration);
  const [notes, setNotes] = useState(editingAppointment?.notes ?? "");
  const [rabiesPlanned, setRabiesPlanned] = useState(
    Boolean(editingAppointment?.rabiesPlanned)
  );
  const [isBlock, setIsBlock] = useState(
    Boolean(editingAppointment?.isBlock)
  );
  const [blockTitle, setBlockTitle] = useState(
    editingAppointment?.isBlock ? editingAppointment.title ?? "" : ""
  );

  const timeSlots = useMemo(
    () => generateTimeSlots(startHour, endHour),
    [startHour, endHour]
  );

  const selectableTimeSlots = useMemo(() => {
    if (
      !editingAppointment ||
      timeSlots.some((slot) => slot.value === startTime)
    ) {
      return timeSlots;
    }

    const [hourPart, minutePart] = startTime.split(":");
    const hour = Number(hourPart);
    const minute = Number(minutePart);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
      return timeSlots;
    }

    return [
      { label: formatTimeSlotLabel(hour, minute), value: startTime },
      ...timeSlots,
    ];
  }, [editingAppointment, startTime, timeSlots]);

  useEffect(() => {
    if (timeSlots.some((slot) => slot.value === startTime)) {
      return;
    }

    const preferred =
      defaultTime && timeSlots.some((slot) => slot.value === defaultTime)
        ? defaultTime
        : timeSlots[0]?.value;

    if (preferred && preferred !== startTime) {
      setStartTime(preferred);
    }
  }, [defaultTime, startTime, timeSlots]);

  const debouncedSearch = useDebounce(patientSearch, 300);

  // Queries
  const { data: searchResults } = trpc.patients.search.useQuery(
    { query: debouncedSearch },
    { enabled: debouncedSearch.length >= 1 }
  );
  const { data: appointmentTypes } = trpc.appointments.listTypes.useQuery();
  const { data: doctors } = trpc.appointments.listDoctors.useQuery();
  const { data: roomsList } = trpc.appointments.listRooms.useQuery();

  // Match the editing appointment's type/room by name once their lists load
  useEffect(() => {
    if (!editingAppointment || !appointmentTypes || typeId) return;
    const match = appointmentTypes.find(
      (t) => t.name === editingAppointment.typeName
    );
    if (match) setTypeId(match.id);
  }, [editingAppointment, appointmentTypes, typeId]);

  useEffect(() => {
    if (!editingAppointment || !roomsList || roomId) return;
    const match = roomsList.find(
      (r) => r.name === editingAppointment.roomName
    );
    if (match) setRoomId(match.id);
  }, [editingAppointment, roomsList, roomId]);

  // Single-doctor practice: the Doctor field is hidden, so auto-assign the
  // only doctor to keep the appointment attributed.
  useEffect(() => {
    if (isEditing || doctorId) return;
    if (doctors && doctors.length === 1) {
      setDoctorId(doctors[0].id);
    }
  }, [doctors, doctorId, isEditing]);

  const createAppointment = trpc.appointments.create.useMutation({
    onSuccess: () => {
      toast.success(isBlock ? "Schedule block created" : "Appointment created");
      utils.appointments.list.invalidate();
      onClose();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const updateAppointment = trpc.appointments.update.useMutation({
    onSuccess: () => {
      toast.success(isBlock ? "Schedule block updated" : "Appointment updated");
      utils.appointments.list.invalidate();
      onClose();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  // When appointment type changes, update duration (skip on edit pre-fill)
  useEffect(() => {
    if (typeId && appointmentTypes) {
      const found = appointmentTypes.find((t) => t.id === typeId);
      if (found?.durationMinutes && !isEditing) {
        setDuration(found.durationMinutes);
      }
    }
  }, [typeId, appointmentTypes, isEditing]);

  // Close on escape / click outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  const isPending =
    createAppointment.isPending || updateAppointment.isPending;

  const handleSave = () => {
    const startDt = new Date(`${date}T${startTime}:00`);
    const endDt = new Date(startDt.getTime() + duration * 60 * 1000);

    if (isBlock && !blockTitle.trim()) {
      toast.error("Enter a block title");
      return;
    }

    if (isEditing && editingAppointment) {
      updateAppointment.mutate({
        id: editingAppointment.id,
        startTime: startDt.toISOString(),
        endTime: endDt.toISOString(),
        typeId: typeId || null,
        doctorId: doctorId || null,
        roomId: roomId || null,
        notes: notes || null,
        rabiesPlanned: isBlock ? false : rabiesPlanned,
        isBlock,
        title: isBlock ? blockTitle.trim() : null,
        patientId: isBlock ? null : selectedPatient?.id ?? null,
      });
      return;
    }

    createAppointment.mutate({
      startTime: startDt.toISOString(),
      endTime: endDt.toISOString(),
      patientId: isBlock ? undefined : selectedPatient?.id,
      typeId: typeId || undefined,
      doctorId: doctorId || undefined,
      roomId: roomId || undefined,
      notes: notes || undefined,
      rabiesPlanned: isBlock ? false : rabiesPlanned,
      isBlock,
      title: isBlock ? blockTitle.trim() : undefined,
    });
  };

  const clientName = selectedPatient
    ? [selectedPatient.clientFirstName, selectedPatient.clientLastName]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
      <div
        ref={modalRef}
        className="w-full max-w-md rounded-lg border border-border bg-card shadow-lg max-h-[90vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold">
            {isEditing ? "Edit Appointment" : "New Appointment"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 hover:bg-muted transition-colors"
          >
            <X className="h-4 w-4 text-muted-foreground" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 py-3 space-y-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isBlock}
              onChange={(e) => {
                const next = e.target.checked;
                setIsBlock(next);
                if (next) {
                  setSelectedPatient(null);
                  setPatientSearch("");
                  setShowPatientDropdown(false);
                  setRabiesPlanned(false);
                } else {
                  setBlockTitle("");
                }
              }}
            />
            <span>Schedule block</span>
          </label>

          {/* Patient search or block title */}
          <div>
            <label className="text-xs font-medium text-muted-foreground">
              {isBlock ? "Block title" : "Patient"}
            </label>
            {isBlock ? (
              <Input
                className="mt-1 h-9 text-sm"
                value={blockTitle}
                onChange={(e) => setBlockTitle(e.target.value)}
                placeholder="e.g. Travel time, Admin, Lunch"
              />
            ) : selectedPatient ? (
              <div className="mt-1 flex items-center gap-2 rounded-md border border-input bg-muted/50 px-3 py-2 text-sm">
                <span className="flex-1">
                  {selectedPatient.name}
                  {selectedPatient.species && (
                    <span className="text-muted-foreground"> ({selectedPatient.species})</span>
                  )}
                </span>
                {!isEditing && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPatient(null);
                      setPatientSearch("");
                    }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ) : (
              <div className="relative mt-1">
                <Input
                  placeholder="Search patients..."
                  value={patientSearch}
                  onChange={(e) => {
                    setPatientSearch(e.target.value);
                    setShowPatientDropdown(true);
                  }}
                  onFocus={() => setShowPatientDropdown(true)}
                  className="h-9 text-sm"
                />
                {showPatientDropdown && searchResults && searchResults.length > 0 && (
                  <div className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover shadow-md max-h-48 overflow-y-auto">
                    {searchResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="w-full px-3 py-2 text-left text-sm hover:bg-muted transition-colors"
                        onClick={() => {
                          setSelectedPatient(p);
                          setShowPatientDropdown(false);
                          setPatientSearch("");
                        }}
                      >
                        <div className="font-medium">{p.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {p.species}
                          {(p.clientFirstName || p.clientLastName) && (
                            <> &middot; Owner: {[p.clientFirstName, p.clientLastName].filter(Boolean).join(" ")}</>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!isBlock && clientName && (
              <p className="mt-1 text-xs text-muted-foreground">Client: {clientName}</p>
            )}
          </div>

          {/* Appointment Type — only when types are configured */}
          {appointmentTypes && appointmentTypes.length > 0 && (
            <div>
              <label className="text-xs font-medium text-muted-foreground">Appointment Type</label>
              <select
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Select type...</option>
                {appointmentTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.durationMinutes} min)
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Doctor — only when more than one doctor is configured */}
          {doctors && doctors.length > 1 && (
            <div>
              <label className="text-xs font-medium text-muted-foreground">Doctor</label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Select doctor...</option>
                {doctors.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    Dr. {doc.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Room — only when rooms are configured */}
          {roomsList && roomsList.length > 0 && (
            <div>
              <label className="text-xs font-medium text-muted-foreground">Room</label>
              <select
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Select room...</option>
                {roomsList.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Date */}
          <div>
            <label className="text-xs font-medium text-muted-foreground">Date</label>
            <Input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 h-9 text-sm"
            />
          </div>

          {/* Start Time */}
          <div>
            <label className="text-xs font-medium text-muted-foreground">Start Time</label>
            <select
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="mt-1 h-9 w-full appearance-none rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {selectableTimeSlots.map((slot) => (
                <option key={slot.value} value={slot.value}>
                  {slot.label}
                </option>
              ))}
            </select>
          </div>

          {/* Duration */}
          <div>
            <label className="text-xs font-medium text-muted-foreground">Duration (minutes)</label>
            <Input
              type="number"
              min={5}
              step={5}
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="mt-1 h-9 text-sm"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="text-xs font-medium text-muted-foreground">Notes</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              placeholder="Optional notes..."
            />
          </div>

          {!isBlock && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={rabiesPlanned}
                  onChange={(e) => setRabiesPlanned(e.target.checked)}
                />
                <span>Rabies planned for this visit</span>
              </label>
              <p className="-mt-2 text-xs text-muted-foreground">
                Adds Pre-Rabies Client Statement to this visit&apos;s dashboard prep
                list, plus close-out tasks on the Task List.
              </p>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSave} disabled={isPending}>
            {isPending && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
            {isEditing ? "Save changes" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// --- Main Page ---

export default function SchedulePage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center py-20 text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      }
    >
      <SchedulePageContent />
    </Suspense>
  );
}

function SchedulePageContent() {
  const practiceTimezone = usePracticeTimezone();
  const [hourHeight, setHourHeight] = useState(HOUR_HEIGHT_DEFAULT);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () =>
      setHourHeight(mq.matches ? HOUR_HEIGHT_LG : HOUR_HEIGHT_DEFAULT);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const searchParams = useSearchParams();
  const appointmentParam = searchParams.get("appointment");
  const [currentDate, setCurrentDate] = useState(() => {
    const raw = searchParams.get("date");
    if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const parsed = startOfDay(new Date(`${raw}T12:00:00`));
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return startOfDay(new Date());
  });

  useEffect(() => {
    const raw = searchParams.get("date");
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return;
    const parsed = startOfDay(new Date(`${raw}T12:00:00`));
    if (Number.isNaN(parsed.getTime())) return;
    setCurrentDate((prev) =>
      toISODate(prev) === toISODate(parsed) ? prev : parsed
    );
  }, [searchParams]);
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [showBookingForm, setShowBookingForm] = useState(false);
  const [bookingDefaultTime, setBookingDefaultTime] = useState<string | undefined>(undefined);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const openedFromQueryRef = useRef<string | null>(null);

  const { data: scheduleHours } = trpc.appointments.getScheduleHours.useQuery();
  const startHour = scheduleHours?.startHour ?? DEFAULT_START_HOUR;
  const endHour = scheduleHours?.endHour ?? DEFAULT_END_HOUR;
  const totalHours = Math.max(endHour - startHour, 1);

  const {
    data: appointments,
    isLoading,
    error,
    refetch: refetchAppointments,
  } = trpc.appointments.list.useQuery({
    startDate: startOfDay(currentDate).toISOString(),
    endDate: endOfDay(currentDate).toISOString(),
  });

  const displayAppointments: Appointment[] | null = appointments
    ? (appointments as unknown as Appointment[])
    : null;

  useEffect(() => {
    if (!appointmentParam || !displayAppointments) return;
    if (openedFromQueryRef.current === appointmentParam) return;
    const found = displayAppointments.find((a) => a.id === appointmentParam);
    if (!found) return;
    openedFromQueryRef.current = appointmentParam;
    setSelectedAppointment(found);
    // Scroll the day grid to the appointment after layout.
    requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-appointment-id="${appointmentParam}"]`
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }, [appointmentParam, displayAppointments]);

  const updateStatus = trpc.appointments.updateStatus.useMutation();

  const utils = trpc.useUtils();

  const handleStatusChange = async (id: string, status: AppointmentStatus) => {
    try {
      await updateStatus.mutateAsync({ id, status });
      toast.success("Appointment status updated");
      setSelectedAppointment(null);
      utils.appointments.list.invalidate();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not update status."
      );
    }
  };

  const goToday = () => setCurrentDate(startOfDay(new Date()));
  const goPrev = () => setCurrentDate((d) => addDays(d, -1));
  const goNext = () => setCurrentDate((d) => addDays(d, 1));

  const isToday =
    toISODate(currentDate) === toISODate(new Date());

  // Current time indicator position
  const now = new Date();
  const showNowLine =
    isToday && now.getHours() >= startHour && now.getHours() < endHour;
  const nowTop = getTopOffset(now, hourHeight, startHour);

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">Schedule</h2>
          <p className="text-sm text-muted-foreground">Appointment calendar</p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {/* Date navigation */}
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={goPrev} className="h-9 w-9">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant={isToday ? "secondary" : "outline"}
            size="sm"
            onClick={goToday}
          >
            Today
          </Button>
          <Button variant="outline" size="icon" onClick={goNext} className="h-9 w-9">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <h3 className="text-sm font-medium">{formatDate(currentDate, practiceTimezone)}</h3>

        <div className="ml-auto flex items-center gap-2">
          {/* New Appointment button */}
          <Button
            size="sm"
            onClick={() => {
              setBookingDefaultTime(undefined);
              setShowBookingForm(true);
            }}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            New Appointment
          </Button>
        </div>
      </div>

      {/* Load error with retry */}
      {error && (
        <div className="mt-4 flex items-start justify-between gap-2 rounded-lg border border-destructive bg-destructive/10 p-3 text-sm text-destructive">
          <div>
            <p className="font-medium">Could not load schedule</p>
            <p className="mt-0.5 text-xs">
              {error.message ??
                "The schedule could not be reached. Try again in a moment."}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetchAppointments()}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Calendar body */}
      {isLoading ? (
        <div className="mt-6 flex items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading appointments...
        </div>
      ) : (
        <div className="mt-4 overflow-hidden rounded-lg border border-border bg-card">
          {/* Day grid */}
          <div className="flex overflow-auto pt-9 pb-9" style={{ maxHeight: "calc(100vh - 220px)" }}>
            {/* Time labels */}
            <TimeSlots
              hourHeight={hourHeight}
              startHour={startHour}
              endHour={endHour}
            />

            {/* Appointment area */}
            <div
              className="relative flex-1 border-l border-border cursor-pointer"
              style={{ height: totalHours * hourHeight }}
              onClick={(e) => {
                // Only handle clicks on the background, not on appointment blocks
                if ((e.target as HTMLElement).closest("button")) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const y = e.clientY - rect.top;
                const hoursFromTop = y / hourHeight;
                const totalMinutes = Math.round((startHour + hoursFromTop) * 60);
                // Snap to nearest 30 min
                const snapped = Math.round(totalMinutes / 30) * 30;
                const hour = Math.floor(snapped / 60);
                const min = snapped % 60;
                const timeStr = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
                setBookingDefaultTime(timeStr);
                setShowBookingForm(true);
              }}
            >
              <GridLines
                hourHeight={hourHeight}
                startHour={startHour}
                endHour={endHour}
              />

              {/* Current time indicator */}
              {showNowLine && (
                <div
                  className="absolute left-0 right-0 z-10 flex items-center"
                  style={{ top: nowTop }}
                >
                  <div className="h-2.5 w-2.5 rounded-full bg-red-500 -ml-1" />
                  <div className="flex-1 border-t-2 border-red-500" />
                </div>
              )}

              {/* Appointment blocks */}
              {displayAppointments && displayAppointments.length > 0 ? (
                (() => {
                  const layout = layoutAppointments(displayAppointments);
                  return displayAppointments.map((appt) => {
                    const slot = layout.get(appt.id) ?? {
                      column: 0,
                      columnCount: 1,
                    };
                    return (
                      <AppointmentBlock
                        key={appt.id}
                        appointment={appt}
                        onClick={() => setSelectedAppointment(appt)}
                        column={slot.column}
                        columnCount={slot.columnCount}
                        hourHeight={hourHeight}
                        startHour={startHour}
                        timezone={practiceTimezone}
                      />
                    );
                  });
                })()
              ) : (
                <div className="absolute inset-0 flex items-center justify-center">
                  <div className="text-center">
                    <Calendar className="mx-auto h-8 w-8 text-muted-foreground/40" />
                    <p className="mt-2 text-sm text-muted-foreground">
                      No appointments for this day
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer with count */}
          {displayAppointments && displayAppointments.length > 0 && (
            <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
              {displayAppointments.length} appointment
              {displayAppointments.length !== 1 ? "s" : ""}
            </div>
          )}
        </div>
      )}

      {/* Detail popover */}
      {selectedAppointment && (
        <AppointmentDetailPopover
          appointment={selectedAppointment}
          onClose={() => setSelectedAppointment(null)}
          onStatusChange={handleStatusChange}
          onEdit={() => {
            setEditingAppointment(selectedAppointment);
            setSelectedAppointment(null);
          }}
          isUpdating={updateStatus.isPending}
          timezone={practiceTimezone}
        />
      )}

      {/* Booking form (create or edit) */}
      {(showBookingForm || editingAppointment) && (
        <BookingForm
          onClose={() => {
            setShowBookingForm(false);
            setEditingAppointment(null);
          }}
          defaultDate={currentDate}
          defaultTime={bookingDefaultTime}
          editingAppointment={editingAppointment}
          startHour={startHour}
          endHour={endHour}
        />
      )}
    </div>
  );
}
