"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { overdueVaccinations } from "@/lib/vaccination-due";
import {
  protocolLabel,
  resolveVaccineProtocols,
  vaccineProtocolKeys,
} from "@/lib/vaccination-due";
import { formatVisitDate } from "@/lib/practice-datetime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { toKgString, useWeightUnit, type WeightUnit } from "@/lib/weight-units";
import {
  addDueInterval,
  formatDueInterval,
  toDateInput,
} from "@/lib/due-interval";
import { planDisplayName } from "@/lib/plan-name";
import { generateRabiesSwornStatementPdf } from "@/lib/rabies-pdf";
import {
  ProductPicker,
  StockUseFields,
  type CatalogProduct,
} from "@/components/inventory/product-picker";

type DueDuration = "1year" | "3year" | "other";

function dueDateFromDuration(
  administered: string,
  duration: DueDuration
): string | null {
  if (duration === "1year") return addDueInterval(administered, 1, "years");
  if (duration === "3year") return addDueInterval(administered, 3, "years");
  return null;
}

function durationMatchingDue(
  administered: string,
  due: string | null | undefined
): DueDuration {
  if (!due) return "1year";
  if (addDueInterval(administered, 1, "years") === due) return "1year";
  if (addDueInterval(administered, 3, "years") === due) return "3year";
  return "other";
}

type FormKind =
  | "weight"
  | "vaccination"
  | "prescription"
  | "problem"
  | "supply"
  | null;

export function toastStock(result?: {
  stockWarned?: boolean;
  stockBalanceAfter?: number;
  warned?: boolean;
  balanceAfter?: number;
  stockWarnings?: Array<{ name: string; balanceAfter: number }>;
}) {
  if (result?.stockWarnings && result.stockWarnings.length > 0) {
    for (const warning of result.stockWarnings) {
      toast.warning(
        `${warning.name} stock is now ${warning.balanceAfter} (below zero)`
      );
    }
    return;
  }
  const warned = result?.stockWarned || result?.warned;
  const balance = result?.stockBalanceAfter ?? result?.balanceAfter;
  if (warned) {
    toast.warning(`Stock is now ${balance} (below zero)`);
  }
}

function toastBillEstimate(opts: {
  patientId: string;
  clientId?: string | null;
  router: ReturnType<typeof useRouter>;
}) {
  if (!opts.clientId) return;
  toast.message("Ready to bill?", {
    description: "Create an estimate from unbilled usage for this patient.",
    action: {
      label: "Add to estimate",
      onClick: () => {
        opts.router.push(
          `/billing/new?estimate=1&clientId=${opts.clientId}&patientId=${opts.patientId}`
        );
      },
    },
  });
}

export function PatientClinicalAdd({
  patientId,
  clientId,
}: {
  patientId: string;
  clientId?: string | null;
}) {
  const router = useRouter();
  const [openForm, setOpenForm] = useState<FormKind>(null);
  const utils = trpc.useUtils();

  const invalidate = () => {
    utils.records.listVaccinations.invalidate({ patientId });
    utils.records.listPrescriptions.invalidate({ patientId });
    utils.records.listProblems.invalidate({ patientId });
    utils.patients.getById.invalidate({ id: patientId });
  };

  const addWeight = trpc.patients.addWeight.useMutation({
    onSuccess: () => {
      toast.success("Weight recorded");
      setOpenForm(null);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const createVaccination = trpc.records.createVaccination.useMutation({
    onSuccess: (result) => {
      toastStock(result);
      if (result.certificateUrl) {
        toast.success("Vaccination recorded — rabies certificate filed");
        window.open(result.certificateUrl, "_blank");
      }
      void utils.visitChecklists.listOpenPostItems.invalidate();
      void utils.dashboard.listTasks.invalidate();
      void utils.records.listPatientDocuments.invalidate({ patientId });
    },
    onError: (e) => toast.error(e.message),
  });

  const createPrescription = trpc.records.createPrescription.useMutation({
    onSuccess: (result) => {
      toast.success("Prescription added");
      toastStock(result);
      setOpenForm(null);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const recordSupply = trpc.inventory.recordUsage.useMutation({
    onSuccess: (result) => {
      toast.success("Supply used");
      toastStock(result);
      toastBillEstimate({ patientId, clientId, router });
      setOpenForm(null);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const createProblem = trpc.records.createProblem.useMutation({
    onSuccess: () => {
      toast.success("Problem added");
      setOpenForm(null);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Add clinical record</h3>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => router.push(`/records/new-soap/${patientId}`)}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            SOAP
          </Button>
          <Button
            type="button"
            size="sm"
            variant={openForm === "weight" ? "default" : "outline"}
            onClick={() =>
              setOpenForm(openForm === "weight" ? null : "weight")
            }
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Weight
          </Button>
          <Button
            type="button"
            size="sm"
            variant={openForm === "vaccination" ? "default" : "outline"}
            onClick={() =>
              setOpenForm(openForm === "vaccination" ? null : "vaccination")
            }
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Vaccine
          </Button>
          <Button
            type="button"
            size="sm"
            variant={openForm === "prescription" ? "default" : "outline"}
            onClick={() =>
              setOpenForm(openForm === "prescription" ? null : "prescription")
            }
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Medication
          </Button>
          <Button
            type="button"
            size="sm"
            variant={openForm === "supply" ? "default" : "outline"}
            onClick={() => setOpenForm(openForm === "supply" ? null : "supply")}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Supply
          </Button>
          <Button
            type="button"
            size="sm"
            variant={openForm === "problem" ? "default" : "outline"}
            onClick={() => setOpenForm(openForm === "problem" ? null : "problem")}
          >
            <Plus className="mr-1 h-3.5 w-3.5" />
            Problem
          </Button>
        </div>
      </div>

      {openForm === "weight" && (
        <WeightForm
          onSubmit={(weightKg) => addWeight.mutate({ patientId, weightKg })}
          loading={addWeight.isPending}
        />
      )}
      {openForm === "vaccination" && (
        <VaccinationForm
          patientId={patientId}
          onSubmit={async (entries) => {
            try {
              let lastResult: {
                certificateUrl?: string | null;
                stockWarned?: boolean;
                stockBalanceAfter?: number;
                stockWarnings?: Array<{ name: string; balanceAfter: number }>;
              } | null = null;
              for (const entry of entries) {
                lastResult = await createVaccination.mutateAsync({
                  patientId,
                  ...entry,
                });
              }
              if (!lastResult?.certificateUrl) {
                toast.success(
                  entries.length > 1
                    ? `Recorded ${entries.length} vaccine components`
                    : "Vaccination recorded"
                );
              }
              toastBillEstimate({ patientId, clientId, router });
              setOpenForm(null);
              invalidate();
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Failed to save");
            }
          }}
          loading={createVaccination.isPending}
        />
      )}
      {openForm === "prescription" && (
        <PrescriptionForm
          onSubmit={(data) => createPrescription.mutate({ patientId, ...data })}
          loading={createPrescription.isPending}
        />
      )}
      {openForm === "supply" && (
        <SupplyForm
          onSubmit={(data) =>
            recordSupply.mutate({
              patientId,
              productId: data.productId,
              quantity: data.quantity,
              sourceType: "supply",
              note: data.stockNote,
            })
          }
          loading={recordSupply.isPending}
        />
      )}
      {openForm === "problem" && (
        <ProblemForm
          onSubmit={(data) => createProblem.mutate({ patientId, ...data })}
          loading={createProblem.isPending}
        />
      )}
    </div>
  );
}

function WeightForm({
  onSubmit,
  loading,
}: {
  onSubmit: (weightKg: string) => void;
  loading: boolean;
}) {
  const [weight, setWeight] = useState("");
  const [unit, setUnit] = useWeightUnit();

  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const kg = toKgString(weight, unit);
        if (!kg) return;
        onSubmit(kg);
      }}
    >
      <div className="min-w-[12rem] flex-1">
        <label className="mb-1 block text-xs font-medium">
          Weight ({unit})
        </label>
        <div className="flex items-center gap-2">
          <Input
            type="number"
            step="0.01"
            min="0"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            placeholder={unit === "lb" ? "e.g. 31.3" : "e.g. 14.2"}
            required
          />
          <UnitToggle unit={unit} onChange={setUnit} />
        </div>
      </div>
      <Button type="submit" size="sm" disabled={loading}>
        {loading ? "Saving..." : "Save weight"}
      </Button>
    </form>
  );
}

export function UnitToggle({
  unit,
  onChange,
  className,
}: {
  unit: WeightUnit;
  onChange: (next: WeightUnit) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="Weight unit"
      className={cn(
        "inline-flex h-9 shrink-0 overflow-hidden rounded-md border border-input bg-background text-xs font-medium",
        className
      )}
    >
      {(["kg", "lb"] as const).map((value) => {
        const active = unit === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => onChange(value)}
            aria-pressed={active}
            className={cn(
              "px-3 transition-colors",
              active
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            {value}
          </button>
        );
      })}
    </div>
  );
}

type ExtraStockItem = {
  key: string;
  product: CatalogProduct | null;
  quantity: number;
};

function ExtraInventoryFields({
  extras,
  setExtras,
  hint,
}: {
  extras: ExtraStockItem[];
  setExtras: Dispatch<SetStateAction<ExtraStockItem[]>>;
  hint: string;
}) {
  function addExtra() {
    setExtras((prev) => [
      ...prev,
      { key: crypto.randomUUID(), product: null, quantity: 1 },
    ]);
  }

  return (
    <div className="sm:col-span-2 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-medium">
          Additional inventory (optional)
        </label>
        <Button type="button" size="sm" variant="outline" onClick={addExtra}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          Add item
        </Button>
      </div>
      {extras.length === 0 && (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}
      {extras.map((row) => (
        <div
          key={row.key}
          className="grid gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_5.5rem_auto]"
        >
          <ProductPicker
            value={row.product}
            placeholder="Search extra inventory item..."
            onChange={(p) =>
              setExtras((prev) =>
                prev.map((item) =>
                  item.key === row.key ? { ...item, product: p } : item
                )
              )
            }
          />
          <Input
            type="number"
            min={1}
            value={row.quantity}
            onChange={(e) =>
              setExtras((prev) =>
                prev.map((item) =>
                  item.key === row.key
                    ? {
                        ...item,
                        quantity: Math.max(
                          1,
                          parseInt(e.target.value, 10) || 1
                        ),
                      }
                    : item
                )
              )
            }
            aria-label="Quantity"
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              setExtras((prev) => prev.filter((item) => item.key !== row.key))
            }
          >
            Remove
          </Button>
          {row.product && row.quantity > row.product.stockQuantity && (
            <p className="text-xs text-amber-700 sm:col-span-3">
              On hand is {row.product.stockQuantity}
              {row.product.units ? ` ${row.product.units}` : ""}. Saving
              will take stock negative.
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export type VaccinationSubmitEntry = {
  vaccineName: string;
  lotNumber?: string;
  tagNumber?: string;
  lotExpiration?: string;
  administrationSite?: string;
  administeredAt?: string;
  nextDueDate?: string;
  notes?: string;
  manufacturer?: string;
  kitId?: string;
  productId?: string;
  quantity?: number;
  stockNote?: string;
  extraItems?: Array<{
    productId: string;
    quantity: number;
    note?: string;
  }>;
};

export function VaccinationForm({
  onSubmit,
  loading,
  patientId,
  clientName,
  patientName,
}: {
  onSubmit: (entries: VaccinationSubmitEntry[]) => void | Promise<void>;
  loading: boolean;
  patientId?: string;
  clientName?: string;
  patientName?: string;
}) {
  const { data: kits } = trpc.inventoryKits.list.useQuery();
  const activeKits = (kits ?? []).filter(
    (kit) => kit.isActive && (kit.kind ?? "vaccine") === "vaccine"
  );
  const [kitId, setKitId] = useState("");
  const [vaccineName, setVaccineName] = useState("");
  const [lotNumber, setLotNumber] = useState("");
  const [tagNumber, setTagNumber] = useState("");
  const [lotExpiration, setLotExpiration] = useState("");
  const [administrationSite, setAdministrationSite] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [administeredAt, setAdministeredAt] = useState(() =>
    toDateInput(new Date())
  );
  const swornReadyQuery =
    trpc.visitChecklists.swornStatementReadyForPatient.useQuery(
      { patientId: patientId! },
      { enabled: !!patientId }
    );
  const [nextDueDate, setNextDueDate] = useState(() => {
    const today = toDateInput(new Date());
    return addDueInterval(today, 1, "years") ?? "";
  });
  const [dueDuration, setDueDuration] = useState<DueDuration>("1year");
  const [protocolDues, setProtocolDues] = useState<Record<string, string>>({});
  const [protocolDurations, setProtocolDurations] = useState<
    Record<string, DueDuration>
  >({});
  const [notes, setNotes] = useState("");
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [stockNote, setStockNote] = useState("");
  const [extras, setExtras] = useState<ExtraStockItem[]>([]);

  const selectedKit = activeKits.find((kit) => kit.id === kitId);
  const kitDueIntervals =
    selectedKit?.reminderDueIntervals &&
    typeof selectedKit.reminderDueIntervals === "object" &&
    !Array.isArray(selectedKit.reminderDueIntervals)
      ? (selectedKit.reminderDueIntervals as Record<
          string,
          { value?: number; unit?: string }
        >)
      : {};
  const kitDueLabel = (() => {
    if (!selectedKit) return null;
    if (selectedKit.isCombo) {
      const parts = (
        Array.isArray(selectedKit.reminderProtocols)
          ? selectedKit.reminderProtocols
          : []
      )
        .map((key) => {
          const row = kitDueIntervals[key];
          const due = formatDueInterval(row?.value ?? null, row?.unit ?? null);
          return due ? `${protocolLabel(key)} ${due}` : null;
        })
        .filter(Boolean);
      return parts.length > 0 ? parts.join(", ") : null;
    }
    return formatDueInterval(
      selectedKit.dueIntervalValue,
      selectedKit.dueIntervalUnit,
    );
  })();
  const kitProtocols = Array.isArray(selectedKit?.reminderProtocols)
    ? selectedKit.reminderProtocols
    : [];
  const protocols = resolveVaccineProtocols({
    vaccineName,
    reminderProtocols: kitProtocols,
  });
  const isCombo =
    Boolean(selectedKit?.isCombo) || protocols.length > 1;
  const isRabies = protocols.includes("rabies");

  function dueDateForProtocol(key: string, administered: string): string | null {
    const row = kitDueIntervals[key];
    if (row?.value && row.unit) {
      return addDueInterval(administered, row.value, row.unit);
    }
    if (selectedKit?.dueIntervalValue && selectedKit.dueIntervalUnit) {
      return addDueInterval(
        administered,
        selectedKit.dueIntervalValue,
        selectedKit.dueIntervalUnit,
      );
    }
    return null;
  }

  // Recalc next-due from duration when Date given changes (1yr / 3yr).
  useEffect(() => {
    if (!administeredAt) return;
    if (isCombo) {
      setProtocolDues((prev) => {
        const next = { ...prev };
        for (const key of protocols) {
          const duration = protocolDurations[key] ?? "1year";
          if (duration === "other") continue;
          const due = dueDateFromDuration(administeredAt, duration);
          if (due) next[key] = due;
        }
        return next;
      });
      return;
    }
    if (dueDuration === "other") return;
    const due = dueDateFromDuration(administeredAt, dueDuration);
    if (due) {
      setNextDueDate(due);
      if (protocols[0]) {
        setProtocolDues((prev) => ({ ...prev, [protocols[0]!]: due }));
      }
    }
  }, [administeredAt]);

  useEffect(() => {
    const keys = resolveVaccineProtocols({
      vaccineName,
      reminderProtocols: kitProtocols,
    });
    setProtocolDurations((prev) => {
      const next: Record<string, DueDuration> = {};
      for (const key of keys) {
        if (prev[key]) {
          next[key] = prev[key]!;
          continue;
        }
        const kitDue = dueDateForProtocol(key, administeredAt);
        next[key] = kitDue
          ? durationMatchingDue(administeredAt, kitDue)
          : dueDuration;
      }
      return next;
    });
    setProtocolDues((prev) => {
      const next: Record<string, string> = {};
      for (const key of keys) {
        const duration = protocolDurations[key] ?? dueDuration;
        if (duration !== "other") {
          next[key] =
            dueDateFromDuration(administeredAt, duration) ||
            prev[key] ||
            "";
        } else {
          next[key] =
            prev[key] ||
            dueDateForProtocol(key, administeredAt) ||
            nextDueDate ||
            "";
        }
      }
      return next;
    });
  }, [vaccineName, kitId, selectedKit?.isCombo, kitProtocols.join("|")]);

  function applyDueDuration(duration: DueDuration) {
    setDueDuration(duration);
    if (duration === "other") return;
    const due = dueDateFromDuration(administeredAt, duration);
    if (due) {
      setNextDueDate(due);
      if (protocols[0]) {
        setProtocolDues((prev) => ({ ...prev, [protocols[0]!]: due }));
        setProtocolDurations((prev) => ({
          ...prev,
          [protocols[0]!]: duration,
        }));
      }
    }
  }

  function applyProtocolDuration(key: string, duration: DueDuration) {
    setProtocolDurations((prev) => ({ ...prev, [key]: duration }));
    if (duration === "other") return;
    const due = dueDateFromDuration(administeredAt, duration);
    if (due) {
      setProtocolDues((prev) => ({ ...prev, [key]: due }));
      if (protocols.length === 1 || protocols[0] === key) {
        setDueDuration(duration);
        setNextDueDate(due);
      }
    }
  }

  function applyKit(id: string) {
    setKitId(id);
    const kit = activeKits.find((row) => row.id === id);
    if (!kit) {
      setProduct(null);
      return;
    }
    const namingItem =
      kit.items.find((item) => item.itemType === "service") ?? kit.items[0];
    const productItem = kit.items.find(
      (item) =>
        item.itemType !== "service" &&
        (item.productLotNumber || item.productExpirationDate)
    );
    let nextName = "";
    if (namingItem) {
      nextName = planDisplayName(
        kit.planName,
        namingItem.itemType === "service"
          ? namingItem.serviceName
          : planDisplayName(
              namingItem.productPlanName,
              namingItem.productName
            )
      );
      setVaccineName(nextName);
    } else if (kit.planName) {
      nextName = kit.planName;
      setVaccineName(nextName);
    }
    if (productItem?.productLotNumber) {
      setLotNumber(productItem.productLotNumber);
    } else if (
      namingItem &&
      namingItem.itemType !== "service" &&
      namingItem.productLotNumber
    ) {
      setLotNumber(namingItem.productLotNumber);
    }
    const exp =
      productItem?.productExpirationDate ||
      (namingItem && namingItem.itemType !== "service"
        ? namingItem.productExpirationDate
        : null);
    if (exp) setLotExpiration(exp);
    setProduct(null);

    const intervals =
      kit.reminderDueIntervals &&
      typeof kit.reminderDueIntervals === "object" &&
      !Array.isArray(kit.reminderDueIntervals)
        ? (kit.reminderDueIntervals as Record<
            string,
            { value?: number; unit?: string }
          >)
        : {};
    const keys = resolveVaccineProtocols({
      vaccineName: nextName,
      reminderProtocols: Array.isArray(kit.reminderProtocols)
        ? kit.reminderProtocols
        : [],
    });
    const dues: Record<string, string> = {};
    const durations: Record<string, DueDuration> = {};
    let shared: string | null = null;
    let sharedDuration: DueDuration = "1year";
    for (const key of keys) {
      const row = intervals[key];
      const due = row?.value && row.unit
        ? addDueInterval(administeredAt, row.value, row.unit)
        : kit.dueIntervalValue != null
          ? addDueInterval(
              administeredAt,
              kit.dueIntervalValue,
              kit.dueIntervalUnit,
            )
          : dueDateFromDuration(administeredAt, "1year");
      if (due) {
        dues[key] = due;
        durations[key] = durationMatchingDue(administeredAt, due);
        shared = shared ?? due;
        sharedDuration = durations[key];
      } else {
        durations[key] = "1year";
        const fallback = dueDateFromDuration(administeredAt, "1year");
        if (fallback) {
          dues[key] = fallback;
          shared = shared ?? fallback;
        }
      }
    }
    setNextDueDate(shared ?? "");
    setDueDuration(sharedDuration);
    setProtocolDues(dues);
    setProtocolDurations(durations);
  }

  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!vaccineName.trim()) return;
        const extraItems = extras
          .filter((row) => row.product)
          .map((row) => ({
            productId: row.product!.id,
            quantity: row.quantity,
          }));
        const baseName = vaccineName.trim();
        if (isRabies && !tagNumber.trim()) {
          toast.error("Rabies tag number is required");
          return;
        }
        if (
          isRabies &&
          swornReadyQuery.data?.hasChecklist &&
          !swornReadyQuery.data.ready
        ) {
          const ok = window.confirm(
            "Sworn statement is not marked ready on the pre-visit checklist. Continue administering rabies anyway?"
          );
          if (!ok) return;
        }

        const shared = {
          lotNumber: lotNumber || undefined,
          manufacturer: manufacturer || undefined,
          lotExpiration: lotExpiration || undefined,
          administrationSite:
            isRabies && administrationSite.trim()
              ? administrationSite.trim()
              : undefined,
          administeredAt: administeredAt || undefined,
          notes: notes || undefined,
        };
        const stockFields = {
          kitId: kitId || undefined,
          productId: kitId ? undefined : product?.id,
          quantity: kitId || !product ? undefined : quantity,
          stockNote: kitId || !product ? undefined : stockNote || undefined,
          extraItems: extraItems.length > 0 ? extraItems : undefined,
        };

        const splitCombo = isCombo && protocols.length > 1;
        const entries: VaccinationSubmitEntry[] = splitCombo
          ? protocols.map((key, index) => ({
              ...shared,
              vaccineName: `${baseName} (${protocolLabel(key)})`,
              nextDueDate: protocolDues[key] || nextDueDate || undefined,
              tagNumber:
                key === "rabies" && tagNumber.trim()
                  ? tagNumber.trim()
                  : undefined,
              notes:
                [
                  notes.trim() || null,
                  `Combo product: ${baseName}`,
                ]
                  .filter(Boolean)
                  .join(" — ") || undefined,
              ...(index === 0 ? stockFields : {}),
            }))
          : [
              {
                ...shared,
                ...stockFields,
                vaccineName: (() => {
                  const key = protocols[0];
                  if (!key) return baseName;
                  const inferred = vaccineProtocolKeys(baseName);
                  if (inferred.includes(key)) return baseName;
                  return `${baseName} (${protocolLabel(key)})`;
                })(),
                nextDueDate:
                  (protocols[0] && protocolDues[protocols[0]]) ||
                  nextDueDate ||
                  undefined,
                tagNumber:
                  isRabies && tagNumber.trim()
                    ? tagNumber.trim()
                    : undefined,
              },
            ];

        void onSubmit(entries);
      }}
    >
      {activeKits.length > 0 && (
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium">
            Inventory kit
          </label>
          <select
            value={kitId}
            onChange={(e) => applyKit(e.target.value)}
            className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">None — enter manually</option>
            {activeKits.map((kit) => (
              <option key={kit.id} value={kit.id}>
                {kit.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {selectedKit && (
        <div className="sm:col-span-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          {selectedKit.items.some(
            (item) => item.itemType !== "service" && item.productId
          ) && (
            <>
              <p className="font-medium">Deducts from inventory</p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {selectedKit.items
                  .filter(
                    (item) => item.itemType !== "service" && item.productId
                  )
                  .map((item) => (
                    <li key={item.id}>
                      {item.quantity}× {item.productName}
                      {item.note ? ` (${item.note})` : ""}
                      {item.stockQuantity != null
                        ? ` · on hand ${item.stockQuantity}`
                        : ""}
                    </li>
                  ))}
                {extras
                  .filter((row) => row.product)
                  .map((row) => (
                    <li key={row.key}>
                      {row.quantity}× {row.product!.name}
                      {row.product!.stockQuantity != null
                        ? ` · on hand ${row.product!.stockQuantity}`
                        : ""}
                    </li>
                  ))}
              </ul>
            </>
          )}
          {selectedKit.items.some((item) => item.itemType === "service") && (
            <>
              <p
                className={`font-medium ${
                  selectedKit.items.some(
                    (item) => item.itemType !== "service" && item.productId
                  )
                    ? "mt-2"
                    : ""
                }`}
              >
                Includes service fees
              </p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {selectedKit.items
                  .filter((item) => item.itemType === "service")
                  .map((item) => (
                    <li key={item.id}>
                      {item.quantity}× {item.serviceName}
                      {item.serviceDefaultPrice
                        ? ` · $${parseFloat(item.serviceDefaultPrice).toFixed(2)}`
                        : ""}
                      {item.note ? ` (${item.note})` : ""}
                    </li>
                  ))}
              </ul>
              <p className="mt-1 text-muted-foreground">
                Add these on the invoice when billing (not deducted from stock).
              </p>
            </>
          )}
        </div>
      )}
      {kitId && (
        <ExtraInventoryFields
          extras={extras}
          setExtras={setExtras}
          hint="Use this to deduct a different needle, syringe, or other item along with the kit."
        />
      )}
      {!kitId && (
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium">
            Inventory product (optional)
          </label>
          <ProductPicker
            value={product}
            placeholder="Link a catalog vaccine to decrement stock..."
            onChange={(p) => {
              setProduct(p);
              if (p) {
                setVaccineName(planDisplayName(p.planName, p.name));
                if (p.lotNumber) setLotNumber(p.lotNumber);
                if (p.expirationDate) setLotExpiration(p.expirationDate);
              }
            }}
          />
        </div>
      )}
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Vaccine name</label>
        <Input
          value={vaccineName}
          onChange={(e) => setVaccineName(e.target.value)}
          placeholder="e.g. Rabies"
          required
        />
      </div>
      {!kitId && (
      <StockUseFields
        product={product}
        quantity={quantity}
        onQuantityChange={setQuantity}
        note={stockNote}
        onNoteChange={setStockNote}
      />
      )}
      <div>
        <label className="mb-1 block text-xs font-medium">Date given</label>
        <Input
          type="date"
          value={administeredAt}
          onChange={(e) => setAdministeredAt(e.target.value)}
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">Lot number</label>
        <Input value={lotNumber} onChange={(e) => setLotNumber(e.target.value)} />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">
          Lot expiration
        </label>
        <Input
          type="date"
          value={lotExpiration}
          onChange={(e) => setLotExpiration(e.target.value)}
        />
      </div>
      {isRabies && (
        <>
          <div>
            <label className="mb-1 block text-xs font-medium">
              Rabies tag number *
            </label>
            <Input
              value={tagNumber}
              onChange={(e) => setTagNumber(e.target.value)}
              placeholder="Tag #"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">
              Administration site
            </label>
            <Input
              value={administrationSite}
              onChange={(e) => setAdministrationSite(e.target.value)}
              placeholder="e.g. RH"
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const doc = generateRabiesSwornStatementPdf({
                  ownerName: clientName,
                  patientName,
                });
                doc.save(
                  `rabies_sworn_statement_${(patientName || "patient").replace(/\s+/g, "_")}.pdf`
                );
              }}
            >
              Print sworn statement
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">
              Have the owner sign in your presence the same day, then upload the
              signed copy to Documents and check the post-visit checklist.
            </p>
          </div>
        </>
      )}
      {isCombo ? (
        <div className="sm:col-span-2 space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <p className="text-xs font-medium">
            Combo product — set next due for each reminder
          </p>
          <p className="text-xs text-muted-foreground">
            {selectedKit?.isCombo
              ? "Marked as combination on the kit. "
              : ""}
            Detected: {protocols.map(protocolLabel).join(", ")}. Each gets its
            own vaccine history row and overdue tracking.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {protocols.map((key) => {
              const duration = protocolDurations[key] ?? "1year";
              return (
                <div key={key} className="space-y-2">
                  <label className="mb-1 block text-xs font-medium">
                    Next due — {protocolLabel(key)}
                  </label>
                  <select
                    value={duration}
                    onChange={(e) =>
                      applyProtocolDuration(
                        key,
                        e.target.value as DueDuration
                      )
                    }
                    className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  >
                    <option value="1year">1 year</option>
                    <option value="3year">3 year</option>
                    <option value="other">Other</option>
                  </select>
                  {duration === "other" ? (
                    <Input
                      type="date"
                      value={protocolDues[key] ?? ""}
                      onChange={(e) =>
                        setProtocolDues((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }))
                      }
                    />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Due{" "}
                      {formatVisitDate(
                        protocolDues[key] ||
                          dueDateFromDuration(administeredAt, duration)
                      )}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          {kitDueLabel && (
            <p className="text-xs text-muted-foreground">
              From kit: {kitDueLabel} (pre-fills above; edit per component as
              needed)
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <label className="mb-1 block text-xs font-medium">
            Next due
            {protocols[0] ? ` (${protocolLabel(protocols[0])})` : ""}
          </label>
          <select
            value={dueDuration}
            onChange={(e) => applyDueDuration(e.target.value as DueDuration)}
            className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="1year">1 year</option>
            <option value="3year">3 year</option>
            <option value="other">Other</option>
          </select>
          {dueDuration === "other" ? (
            <Input
              type="date"
              value={nextDueDate}
              onChange={(e) => {
                setNextDueDate(e.target.value);
                if (protocols[0]) {
                  setProtocolDues((prev) => ({
                    ...prev,
                    [protocols[0]!]: e.target.value,
                  }));
                }
              }}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Due {formatVisitDate(nextDueDate)}
            </p>
          )}
          {kitDueLabel && (
            <p className="text-xs text-muted-foreground">
              From kit protocol: {kitDueLabel}
            </p>
          )}
        </div>
      )}
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Notes</label>
        <Input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional notes"
        />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" size="sm" disabled={loading}>
          {loading ? "Saving..." : "Save vaccination"}
        </Button>
      </div>
    </form>
  );
}

export function PrescriptionForm({
  onSubmit,
  loading,
}: {
  onSubmit: (data: {
    medicationName: string;
    dosage: string;
    frequency: string;
    startDate: string;
    instructions?: string;
    productId?: string;
    quantity?: number;
    stockNote?: string;
    administeredAt?: string;
  }) => void;
  loading: boolean;
}) {
  const [medicationName, setMedicationName] = useState("");
  const [dosage, setDosage] = useState("");
  const [frequency, setFrequency] = useState("");
  const [startDate, setStartDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [instructions, setInstructions] = useState("");
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [stockNote, setStockNote] = useState("");

  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!medicationName.trim() || !dosage.trim() || !frequency.trim())
          return;
        onSubmit({
          medicationName: medicationName.trim(),
          dosage: dosage.trim(),
          frequency: frequency.trim(),
          startDate,
          instructions: instructions || undefined,
          productId: product?.id,
          quantity: product ? quantity : undefined,
          stockNote: product ? stockNote || undefined : undefined,
          administeredAt: product ? new Date().toISOString() : undefined,
        });
      }}
    >
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">
          Inventory product (optional)
        </label>
        <ProductPicker
          value={product}
          placeholder="Link a catalog medication to decrement stock..."
            onChange={(p) => {
            setProduct(p);
            if (p) setMedicationName(planDisplayName(p.planName, p.name));
          }}
        />
      </div>
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Medication</label>
        <Input
          value={medicationName}
          onChange={(e) => setMedicationName(e.target.value)}
          required
        />
      </div>
      <StockUseFields
        product={product}
        quantity={quantity}
        onQuantityChange={setQuantity}
        note={stockNote}
        onNoteChange={setStockNote}
      />
      <div>
        <label className="mb-1 block text-xs font-medium">Dosage</label>
        <Input value={dosage} onChange={(e) => setDosage(e.target.value)} required />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">Frequency</label>
        <Input
          value={frequency}
          onChange={(e) => setFrequency(e.target.value)}
          required
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">Start date</label>
        <Input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          required
        />
      </div>
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Instructions</label>
        <Input
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" size="sm" disabled={loading}>
          {loading ? "Saving..." : "Save prescription"}
        </Button>
      </div>
    </form>
  );
}

function ProblemForm({
  onSubmit,
  loading,
}: {
  onSubmit: (data: { description: string; status?: "active" | "chronic" }) => void;
  loading: boolean;
}) {
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"active" | "chronic">("active");

  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!description.trim()) return;
        onSubmit({ description: description.trim(), status });
      }}
    >
      <div>
        <label className="mb-1 block text-xs font-medium">Description</label>
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. Chronic otitis"
          required
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">Status</label>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as "active" | "chronic")}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="active">Active</option>
          <option value="chronic">Chronic</option>
        </select>
      </div>
      <Button type="submit" size="sm" disabled={loading}>
        {loading ? "Saving..." : "Save problem"}
      </Button>
    </form>
  );
}

export function SupplyForm({
  onSubmit,
  loading,
}: {
  onSubmit: (data: {
    productId: string;
    productName: string;
    quantity: number;
    units?: string | null;
    stockNote?: string;
  }) => void;
  loading: boolean;
}) {
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [planName, setPlanName] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [stockNote, setStockNote] = useState("");

  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!product) return;
        onSubmit({
          productId: product.id,
          productName: planDisplayName(planName, product.name),
          quantity,
          units: product.units,
          stockNote: stockNote || undefined,
        });
      }}
    >
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Inventory item</label>
        <ProductPicker
          value={product}
          placeholder="Select a catalog item to deduct..."
          onChange={(p) => {
            setProduct(p);
            setPlanName(p ? planDisplayName(p.planName, p.name) : "");
          }}
        />
      </div>
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Plan name</label>
        <Input
          value={planName}
          onChange={(e) => setPlanName(e.target.value)}
          placeholder="How this appears in the SOAP plan"
        />
      </div>
      <StockUseFields
        product={product}
        quantity={quantity}
        onQuantityChange={setQuantity}
        note={stockNote}
        onNoteChange={setStockNote}
      />
      <div className="sm:col-span-2">
        <Button type="submit" size="sm" disabled={loading || !product}>
          {loading ? "Saving..." : "Record item use"}
        </Button>
      </div>
    </form>
  );
}

export function LabTestForm({
  onSubmit,
  loading,
}: {
  onSubmit: (data: {
    testName: string;
    notes?: string;
    resultDate?: string;
    kitId?: string;
    extraItems?: Array<{
      productId: string;
      quantity: number;
      note?: string;
    }>;
  }) => void;
  loading: boolean;
}) {
  const { data: kits } = trpc.inventoryKits.list.useQuery();
  const activeKits = (kits ?? []).filter(
    (kit) => kit.isActive && kit.kind === "lab"
  );
  const [kitId, setKitId] = useState("");
  const [testName, setTestName] = useState("");
  const [notes, setNotes] = useState("");
  const [resultDate, setResultDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [extras, setExtras] = useState<ExtraStockItem[]>([]);

  const selectedKit = activeKits.find((kit) => kit.id === kitId);

  function applyKit(id: string) {
    setKitId(id);
    const kit = activeKits.find((row) => row.id === id);
    if (!kit) return;
    const namingItem =
      kit.items.find((item) => item.itemType === "service") ?? kit.items[0];
    if (namingItem) {
      setTestName(
        planDisplayName(
          kit.planName,
          namingItem.itemType === "service"
            ? namingItem.serviceName
            : planDisplayName(
                namingItem.productPlanName,
                namingItem.productName
              )
        )
      );
    } else if (kit.planName) {
      setTestName(kit.planName);
    }
  }

  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!testName.trim()) return;
        const extraItems = extras
          .filter((row) => row.product)
          .map((row) => ({
            productId: row.product!.id,
            quantity: row.quantity,
          }));
        onSubmit({
          testName: testName.trim(),
          notes: notes.trim() || undefined,
          resultDate: resultDate || undefined,
          kitId: kitId || undefined,
          extraItems: extraItems.length > 0 ? extraItems : undefined,
        });
      }}
    >
      {activeKits.length > 0 && (
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium">
            Inventory kit
          </label>
          <select
            value={kitId}
            onChange={(e) => applyKit(e.target.value)}
            className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">None — enter manually</option>
            {activeKits.map((kit) => (
              <option key={kit.id} value={kit.id}>
                {kit.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {selectedKit && (
        <div className="sm:col-span-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          {selectedKit.items.some(
            (item) => item.itemType !== "service" && item.productId
          ) && (
            <>
              <p className="font-medium">Deducts from inventory</p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {selectedKit.items
                  .filter(
                    (item) => item.itemType !== "service" && item.productId
                  )
                  .map((item) => (
                    <li key={item.id}>
                      {item.quantity}× {item.productName}
                      {item.note ? ` (${item.note})` : ""}
                      {item.stockQuantity != null
                        ? ` · on hand ${item.stockQuantity}`
                        : ""}
                    </li>
                  ))}
                {extras
                  .filter((row) => row.product)
                  .map((row) => (
                    <li key={row.key}>
                      {row.quantity}× {row.product!.name}
                      {row.product!.stockQuantity != null
                        ? ` · on hand ${row.product!.stockQuantity}`
                        : ""}
                    </li>
                  ))}
              </ul>
            </>
          )}
          {selectedKit.items.some((item) => item.itemType === "service") && (
            <>
              <p
                className={`font-medium ${
                  selectedKit.items.some(
                    (item) => item.itemType !== "service" && item.productId
                  )
                    ? "mt-2"
                    : ""
                }`}
              >
                Includes service fees
              </p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {selectedKit.items
                  .filter((item) => item.itemType === "service")
                  .map((item) => (
                    <li key={item.id}>
                      {item.quantity}× {item.serviceName}
                      {item.serviceDefaultPrice
                        ? ` · $${parseFloat(item.serviceDefaultPrice).toFixed(2)}`
                        : ""}
                      {item.note ? ` (${item.note})` : ""}
                    </li>
                  ))}
              </ul>
              <p className="mt-1 text-muted-foreground">
                Add these on the invoice when billing (not deducted from stock).
              </p>
            </>
          )}
        </div>
      )}
      {kitId && (
        <ExtraInventoryFields
          extras={extras}
          setExtras={setExtras}
          hint="Use this to deduct a tube, slide, or other item along with the kit."
        />
      )}
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Test name</label>
        <Input
          value={testName}
          onChange={(e) => setTestName(e.target.value)}
          placeholder="e.g. CBC, Chemistry, UA"
          required
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium">Date ordered</label>
        <Input
          type="date"
          value={resultDate}
          onChange={(e) => setResultDate(e.target.value)}
        />
      </div>
      <div className="sm:col-span-2">
        <label className="mb-1 block text-xs font-medium">Notes</label>
        <Input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional notes"
        />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" size="sm" disabled={loading}>
          {loading ? "Saving..." : "Order lab test"}
        </Button>
      </div>
    </form>
  );
}

function PatientAlerts({ patientId }: { patientId: string }) {
  const { data: vaccinations } = trpc.records.listVaccinations.useQuery({
    patientId,
  });

  const overdue = overdueVaccinations(vaccinations ?? []);

  if (overdue.length === 0) return null;

  return (
    <div className="mt-4 space-y-2">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
        <p className="font-medium text-amber-900 dark:text-amber-200">
          Overdue vaccinations ({overdue.length})
        </p>
        <ul className="mt-1 list-inside list-disc text-amber-800 dark:text-amber-300">
          {overdue.map((alert) => (
            <li key={`${alert.protocolKey}-${alert.vaccination.id}`}>
              {alert.protocolLabel} — due{" "}
              {formatVisitDate(alert.vaccination.nextDueDate)}
              <span className="text-amber-700/80 dark:text-amber-400/80">
                {" "}
                (last: {alert.vaccination.vaccineName})
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export { PatientAlerts };
