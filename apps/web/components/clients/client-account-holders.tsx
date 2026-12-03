"use client";

import { useState } from "react";
import { Mail, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhoneDisplay, formatPhoneInput } from "@/lib/phone-format";

type Relationship =
  | "spouse"
  | "significant_other"
  | "parent"
  | "guardian"
  | "family_member"
  | "other";

const RELATIONSHIP_LABELS: Record<Relationship, string> = {
  spouse: "Spouse",
  significant_other: "Significant other",
  parent: "Parent",
  guardian: "Guardian",
  family_member: "Family member",
  other: "Other",
};

type HolderForm = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  relationship: Relationship;
  canAccessPortal: boolean;
  notes: string;
};

const emptyForm: HolderForm = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  relationship: "spouse",
  canAccessPortal: false,
  notes: "",
};

type Props = {
  clientId: string;
  clientPortalEnabled: boolean;
  primaryFirstName: string;
  primaryLastName: string;
  primaryEmail: string | null | undefined;
  primaryPhone: string | null | undefined;
};

export function ClientAccountHolders({
  clientId,
  clientPortalEnabled,
  primaryFirstName,
  primaryLastName,
  primaryEmail,
  primaryPhone,
}: Props) {
  const utils = trpc.useUtils();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<HolderForm>(emptyForm);
  const [editSnapshot, setEditSnapshot] = useState<{
    updatedAt?: Date | string | null;
  }>({});

  const { data: holders = [], isLoading } =
    trpc.clientAccountHolders.list.useQuery({ clientId });

  const invalidate = () => {
    utils.clientAccountHolders.list.invalidate({ clientId });
    utils.clients.getById.invalidate({ id: clientId });
  };

  const create = trpc.clientAccountHolders.create.useMutation({
    onSuccess: () => {
      toast.success("Account holder added");
      setAdding(false);
      setForm(emptyForm);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const update = trpc.clientAccountHolders.update.useMutation({
    onSuccess: () => {
      toast.success("Account holder updated");
      setEditingId(null);
      setForm(emptyForm);
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const remove = trpc.clientAccountHolders.delete.useMutation({
    onSuccess: () => {
      toast.success("Account holder removed");
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const emailLink = trpc.clientAccountHolders.emailPortalLink.useMutation({
    onSuccess: (data) => {
      toast.success(
        data.emailId
          ? `Portal link emailed (id: ${data.emailId})`
          : "Portal link emailed"
      );
    },
    onError: (e) => toast.error(e.message),
  });

  const startEdit = (holder: (typeof holders)[number]) => {
    setAdding(false);
    setEditingId(holder.id);
    setEditSnapshot({ updatedAt: holder.updatedAt });
    setForm({
      firstName: holder.firstName,
      lastName: holder.lastName,
      email: holder.email ?? "",
      phone: holder.phone ?? "",
      relationship: holder.relationship,
      canAccessPortal: holder.canAccessPortal,
      notes: holder.notes ?? "",
    });
  };

  const cancelForm = () => {
    setAdding(false);
    setEditingId(null);
    setForm(emptyForm);
    setEditSnapshot({});
  };

  const submitForm = () => {
    if (!form.firstName.trim() || !form.lastName.trim()) {
      toast.error("First name and last name are required");
      return;
    }
    if (form.canAccessPortal && !form.email.trim()) {
      toast.error("Email is required to grant portal access");
      return;
    }

    if (editingId) {
      update.mutate({
        id: editingId,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        relationship: form.relationship,
        canAccessPortal: form.canAccessPortal,
        notes: form.notes.trim() || null,
        clientUpdatedAt: editSnapshot.updatedAt
          ? new Date(editSnapshot.updatedAt)
          : undefined,
      });
      return;
    }

    create.mutate({
      clientId,
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim() || undefined,
      phone: form.phone.trim() || undefined,
      relationship: form.relationship,
      canAccessPortal: form.canAccessPortal,
      notes: form.notes.trim() || undefined,
    });
  };

  const busy =
    create.isPending ||
    update.isPending ||
    remove.isPending ||
    emailLink.isPending;

  return (
    <div className="mt-6 rounded-lg border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-heading text-lg font-semibold">
            Account holders
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Primary contact plus spouses, partners, or other people on this
            account.
          </p>
        </div>
        {!adding && !editingId ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              setEditingId(null);
              setForm(emptyForm);
              setAdding(true);
            }}
          >
            <Plus className="mr-2 h-4 w-4" />
            Add holder
          </Button>
        ) : null}
      </div>

      <div className="mb-4 rounded-lg border border-border bg-muted/30 p-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-800 dark:bg-teal-950/50 dark:text-teal-300">
            <Users className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium text-foreground">
                {primaryFirstName} {primaryLastName}
              </p>
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                Primary
              </span>
            </div>
            <div className="mt-1 space-y-0.5 text-sm text-muted-foreground">
              {primaryEmail ? <p>{primaryEmail}</p> : null}
              {primaryPhone ? <p>{formatPhoneDisplay(primaryPhone)}</p> : null}
            </div>
          </div>
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : holders.length === 0 && !adding ? (
        <p className="text-sm text-muted-foreground">
          No additional account holders yet.
        </p>
      ) : (
        <ul className="space-y-3">
          {holders.map((holder) =>
            editingId === holder.id ? null : (
              <li
                key={holder.id}
                className="rounded-lg border border-border p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-foreground">
                        {holder.firstName} {holder.lastName}
                      </p>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        {RELATIONSHIP_LABELS[holder.relationship]}
                      </span>
                      {holder.canAccessPortal ? (
                        <span className="rounded-full bg-teal-100 px-2 py-0.5 text-xs font-medium text-teal-800 dark:bg-teal-950/40 dark:text-teal-300">
                          Portal access
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 space-y-0.5 text-sm text-muted-foreground">
                      {holder.email ? <p>{holder.email}</p> : null}
                      {holder.phone ? (
                        <p>{formatPhoneDisplay(holder.phone)}</p>
                      ) : null}
                      {holder.notes ? <p>{holder.notes}</p> : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {holder.canAccessPortal && holder.email ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="min-h-11"
                        disabled={busy || !clientPortalEnabled}
                        title={
                          !clientPortalEnabled
                            ? "Enable the client portal first"
                            : undefined
                        }
                        onClick={() => emailLink.mutate({ id: holder.id })}
                      >
                        <Mail className="mr-2 h-4 w-4" />
                        Email portal
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => startEdit(holder)}
                    >
                      <Pencil className="mr-2 h-4 w-4" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-11 text-destructive hover:text-destructive"
                      disabled={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Remove ${holder.firstName} ${holder.lastName} from this account?`
                          )
                        ) {
                          return;
                        }
                        remove.mutate({ id: holder.id });
                      }}
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      Remove
                    </Button>
                  </div>
                </div>
              </li>
            )
          )}
        </ul>
      )}

      {(adding || editingId) && (
        <div className="mt-4 rounded-lg border border-border bg-muted/20 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">
              {editingId ? "Edit account holder" : "Add account holder"}
            </h4>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11"
              onClick={cancelForm}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-sm font-medium" htmlFor="holder-first">
                First name *
              </label>
              <Input
                id="holder-first"
                className="mt-1"
                value={form.firstName}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, firstName: e.target.value }))
                }
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="holder-last">
                Last name *
              </label>
              <Input
                id="holder-last"
                className="mt-1"
                value={form.lastName}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, lastName: e.target.value }))
                }
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="holder-email">
                Email
              </label>
              <Input
                id="holder-email"
                type="email"
                className="mt-1"
                value={form.email}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, email: e.target.value }))
                }
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="holder-phone">
                Phone
              </label>
              <Input
                id="holder-phone"
                className="mt-1"
                value={formatPhoneDisplay(form.phone)}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    phone: formatPhoneInput(e.target.value),
                  }))
                }
              />
            </div>
            <div>
              <label
                className="text-sm font-medium"
                htmlFor="holder-relationship"
              >
                Relationship
              </label>
              <select
                id="holder-relationship"
                className="mt-1 flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={form.relationship}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    relationship: e.target.value as Relationship,
                  }))
                }
              >
                {(Object.keys(RELATIONSHIP_LABELS) as Relationship[]).map(
                  (key) => (
                    <option key={key} value={key}>
                      {RELATIONSHIP_LABELS[key]}
                    </option>
                  )
                )}
              </select>
            </div>
            <div className="flex items-end">
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-input"
                  checked={form.canAccessPortal}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      canAccessPortal: e.target.checked,
                    }))
                  }
                />
                Can access shared pet portal
              </label>
            </div>
            <div className="sm:col-span-2">
              <label className="text-sm font-medium" htmlFor="holder-notes">
                Notes
              </label>
              <Input
                id="holder-notes"
                className="mt-1"
                value={form.notes}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, notes: e.target.value }))
                }
              />
            </div>
          </div>
          {!clientPortalEnabled && form.canAccessPortal ? (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
              Portal access for this holder will work after the client portal is
              enabled on this account.
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              disabled={busy}
              onClick={submitForm}
            >
              {editingId ? "Save changes" : "Add holder"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={cancelForm}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
