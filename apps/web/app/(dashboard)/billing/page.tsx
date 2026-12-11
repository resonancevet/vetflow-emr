"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import {
  FileText,
  ChevronDown,
  ChevronRight,
  CheckCircle,
  Loader2,
  Plus,
  DollarSign,
  ArrowRightLeft,
  Download,
  Mail,
  Pencil,
  Copy,
  Trash2,
  Ban,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { generateInvoicePdf } from "@/lib/pdf";
import { buildInvoicePdfItems } from "@/lib/invoice-line-order";
import {
  formatPracticeShortDate,
  formatVisitDate,
  todayDateInput,
} from "@/lib/practice-datetime";
import { usePracticeTimezone } from "@/lib/use-practice-timezone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableSkeleton } from "@/components/common/loading";
import {
  DEFAULT_LINE_CREDIT_LABEL,
  isLineCreditDiscount,
  isPromptPaymentDiscount,
} from "@/lib/line-credit";

const STATUS_TABS = [
  { label: "All", value: undefined, isEstimate: false as const },
  { label: "Draft", value: "draft", isEstimate: false as const },
  { label: "Finalized", value: "finalized", isEstimate: false as const },
  { label: "Sent", value: "sent", isEstimate: false as const },
  { label: "Paid", value: "paid", isEstimate: false as const },
  { label: "Overdue", value: "overdue", isEstimate: false as const },
  { label: "Void", value: "void", isEstimate: false as const },
  { label: "Estimates", value: undefined, isEstimate: true as const },
] as const;

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  finalized: "bg-indigo-100 text-indigo-800",
  sent: "bg-blue-100 text-blue-700",
  paid: "bg-green-100 text-green-700",
  overdue: "bg-red-100 text-red-700",
  void: "bg-gray-100 text-gray-500",
  partial: "bg-amber-100 text-amber-700",
  estimate: "bg-purple-100 text-purple-700",
  template: "bg-indigo-100 text-indigo-700",
};

const PAYMENT_METHODS = [
  { label: "Cash", value: "cash" },
  { label: "Credit Card", value: "credit_card" },
  { label: "Debit Card", value: "debit_card" },
  { label: "Check", value: "check" },
  { label: "Venmo", value: "venmo" },
  { label: "Online", value: "online" },
  { label: "Other", value: "other" },
] as const;

function formatCurrency(value: string | number | null | undefined): string {
  const num = Number(value ?? 0);
  if (num < 0) {
    return `-$${Math.abs(num).toFixed(2)}`;
  }
  return `$${num.toFixed(2)}`;
}

function getDisplayStatus(invoice: {
  status: string;
  paidAmount: string | null;
  total: string | null;
  isEstimate: boolean;
  isTemplate?: boolean;
}): { label: string; style: string } {
  if (invoice.isTemplate) {
    return { label: "legacy plan", style: STATUS_STYLES.template };
  }
  if (invoice.isEstimate) {
    return { label: "estimate", style: STATUS_STYLES.estimate };
  }
  const paid = Number(invoice.paidAmount ?? 0);
  const total = Number(invoice.total ?? 0);
  if (paid > 0 && paid < total && invoice.status !== "paid") {
    return { label: "partial", style: STATUS_STYLES.partial };
  }
  return {
    label: invoice.status,
    style: STATUS_STYLES[invoice.status] ?? STATUS_STYLES.draft,
  };
}

export default function BillingPage() {
  const [activeTab, setActiveTab] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [openPaymentForId, setOpenPaymentForId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const limit = 25;

  const tab = STATUS_TABS[activeTab];
  const statusFilter = tab.isEstimate ? undefined : tab.value;
  const isEstimateFilter = tab.isEstimate ? true : false;

  const { data, isLoading, error } = trpc.billing.listInvoices.useQuery({
    status: statusFilter,
    isEstimate: isEstimateFilter,
    limit,
    offset,
  });
  const billingSettings = trpc.settings.getBillingSettings.useQuery();

  const utils = trpc.useUtils();

  const updateStatus = trpc.billing.updateInvoiceStatus.useMutation({
    onSuccess: () => {
      toast.success("Invoice status updated");
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const deleteDraft = trpc.billing.deleteDraftInvoice.useMutation({
    onSuccess: () => {
      toast.success("Invoice deleted");
      utils.billing.listInvoices.invalidate();
      setExpandedId(null);
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const convertEstimate = trpc.billing.convertEstimateToInvoice.useMutation({
    onSuccess: () => {
      toast.success("Estimate converted to invoice");
      utils.billing.listInvoices.invalidate();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const undoPaidInvoice = trpc.billing.undoPaidInvoice.useMutation({
    onSuccess: (result) => {
      toast.success(
        result.removedPayments > 0
          ? `Payment undone — invoice is ${result.status}`
          : `Paid status cleared — invoice is ${result.status}`
      );
      utils.billing.listInvoices.invalidate();
      utils.billing.getInvoice.invalidate();
      utils.billing.listPayments.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const handleFinalize = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    updateStatus.mutate({ id, status: "finalized" });
  };

  const handleVoid = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (
      !window.confirm(
        "Void this invoice? It will remain in the list as voided and cannot be emailed."
      )
    ) {
      return;
    }
    updateStatus.mutate({ id, status: "void" });
  };

  const handleUndoPaid = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (
      !window.confirm(
        "Undo paid on this invoice? Any recorded payments will be removed and the invoice will reopen as unpaid."
      )
    ) {
      return;
    }
    undoPaidInvoice.mutate({ invoiceId: id });
  };

  const handleDeleteDraft = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (
      !window.confirm(
        "Delete this draft invoice? It will be removed from the list and cannot be undone."
      )
    ) {
      return;
    }
    deleteDraft.mutate({ id });
  };

  const handleRecordPayment = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setExpandedId(id);
    // Sticky until the payment form is cancelled or saved — survives detail
    // loading and React remounts (unlike a one-shot autoOpen pulse).
    setOpenPaymentForId(id);
  };

  const handleConvertEstimate = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    convertEstimate.mutate({ id });
  };

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading text-xl font-semibold">Billing</h2>
          <p className="text-sm text-muted-foreground">
            Invoices, estimates, and payment plan enrollments
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link href="/billing/packages">Payment plans</Link>
          </Button>
          <Button asChild>
            <Link href="/billing/new">
              <Plus className="mr-1 h-4 w-4" />
              New Invoice
            </Link>
          </Button>
        </div>
      </div>

      {/* Status filter tabs */}
      <div className="mt-6 flex items-center gap-1 border-b border-border">
        {STATUS_TABS.map((t, idx) => (
          <button
            key={t.label}
            onClick={() => {
              setActiveTab(idx);
              setOffset(0);
            }}
            className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
              activeTab === idx
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-6 rounded-lg border border-destructive bg-destructive/10 p-4 text-sm text-destructive">
          {error.message}
        </div>
      )}

      {isLoading ? (
        <TableSkeleton rows={8} cols={7} />
      ) : data && data.items.length > 0 ? (
        <>
          <div className="mt-6 overflow-hidden rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  <th className="w-8 px-2 py-3" />
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Client
                  </th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Patient
                  </th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Status
                  </th>
                  <th className="px-4 py-3 text-right font-medium text-muted-foreground">
                    Total
                  </th>
                  <th className="px-4 py-3 text-right font-medium text-muted-foreground">
                    Paid
                  </th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Due Date
                  </th>
                  <th className="px-4 py-3 text-left font-medium text-muted-foreground">
                    Invoice date
                  </th>
                  <th className="px-4 py-3 text-right font-medium text-muted-foreground">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((invoice) => (
                  <InvoiceRow
                    key={invoice.id}
                    invoice={invoice}
                    isExpanded={expandedId === invoice.id}
                    onToggle={() => {
                      const collapsing = expandedId === invoice.id;
                      setExpandedId(collapsing ? null : invoice.id);
                      if (collapsing && openPaymentForId === invoice.id) {
                        setOpenPaymentForId(null);
                      }
                    }}
                    onFinalize={handleFinalize}
                    onVoid={handleVoid}
                    onUndoPaid={handleUndoPaid}
                    onDeleteDraft={handleDeleteDraft}
                    onRecordPayment={handleRecordPayment}
                    openPaymentForm={openPaymentForId === invoice.id}
                    onPaymentFormClose={() => {
                      if (openPaymentForId === invoice.id) {
                        setOpenPaymentForId(null);
                      }
                    }}
                    onConvertEstimate={handleConvertEstimate}
                    isMutating={
                      updateStatus.isPending ||
                      convertEstimate.isPending ||
                      deleteDraft.isPending ||
                      undoPaidInvoice.isPending
                    }
                    practiceName={
                      billingSettings.data?.practiceName || "Your Practice"
                    }
                    practicePhone={billingSettings.data?.practicePhone}
                    practiceAddress={billingSettings.data?.practiceAddress}
                    venmoHandle={billingSettings.data?.venmoHandle}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
            <p>
              Showing {offset + 1}--{Math.min(offset + limit, data.total)} of{" "}
              {data.total}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + limit >= data.total}
                onClick={() => setOffset(offset + limit)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      ) : (
        <div className="mt-6 rounded-lg border border-dashed border-border bg-card p-12 text-center">
          <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
          <p className="mt-2 text-muted-foreground">
            {tab.isEstimate
              ? "No estimates yet"
              : statusFilter
                ? "No invoices with this status"
                : "No invoices yet"}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {tab.isEstimate ? (
              <>
                <Button size="sm" asChild>
                  <Link href="/billing/new?estimate=1">New estimate</Link>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/catalog?tab=visitPlans">
                    Start from visit plan
                  </Link>
                </Button>
              </>
            ) : !statusFilter ? (
              <>
                <Button size="sm" asChild>
                  <Link href="/billing/new">New invoice</Link>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/billing/packages/sell">
                    Enroll in payment plan
                  </Link>
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/catalog?tab=visitPlans">Browse visit plans</Link>
                </Button>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function InvoiceRow({
  invoice,
  isExpanded,
  onToggle,
  onFinalize,
  onVoid,
  onUndoPaid,
  onDeleteDraft,
  onRecordPayment,
  openPaymentForm,
  onPaymentFormClose,
  onConvertEstimate,
  isMutating,
  practiceName,
  practicePhone,
  practiceAddress,
  venmoHandle,
}: {
  invoice: {
    id: string;
    status: string;
    subtotal: string | null;
    tax: string | null;
    total: string | null;
    paidAmount: string | null;
    dueDate: string | null;
    invoiceDate?: string | null;
    sentAt?: Date | string | null;
    createdAt: Date | string | null;
    isEstimate: boolean;
    isTemplate?: boolean;
    name?: string | null;
    invoiceNumber?: number | null;
    clientFirstName: string | null;
    clientLastName: string | null;
    patientName: string | null;
  };
  isExpanded: boolean;
  onToggle: () => void;
  onFinalize: (e: React.MouseEvent, id: string) => void;
  onVoid: (e: React.MouseEvent, id: string) => void;
  onUndoPaid: (e: React.MouseEvent, id: string) => void;
  onDeleteDraft: (e: React.MouseEvent, id: string) => void;
  onRecordPayment: (e: React.MouseEvent, id: string) => void;
  openPaymentForm: boolean;
  onPaymentFormClose: () => void;
  onConvertEstimate: (e: React.MouseEvent, id: string) => void;
  isMutating: boolean;
  practiceName: string;
  practicePhone?: string;
  practiceAddress?: string;
  venmoHandle?: string;
}) {
  const practiceTimezone = usePracticeTimezone();
  const detail = trpc.billing.getInvoice.useQuery(
    { id: invoice.id },
    { enabled: isExpanded }
  );

  const displayStatus = getDisplayStatus(invoice);

  return (
    <>
      <tr
        onClick={onToggle}
        className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/30 transition-colors"
      >
        <td className="px-2 py-3 text-muted-foreground">
          {isExpanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </td>
        <td className="px-4 py-3 font-medium">
          {invoice.invoiceNumber != null && !invoice.isEstimate ? (
            <span className="mr-2 font-mono text-xs text-muted-foreground">
              #{String(invoice.invoiceNumber).padStart(4, "0")}
            </span>
          ) : null}
          {invoice.clientFirstName
            ? `${invoice.clientFirstName} ${invoice.clientLastName}`
            : invoice.name || "Untitled template"}
          {invoice.isTemplate && invoice.clientFirstName ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {invoice.name}
            </span>
          ) : null}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.patientName || "\u2014"}
        </td>
        <td className="px-4 py-3">
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${displayStatus.style}`}
          >
            {displayStatus.label}
          </span>
        </td>
        <td className="px-4 py-3 text-right tabular-nums">
          {formatCurrency(invoice.total)}
        </td>
        <td className="px-4 py-3 text-right tabular-nums">
          {formatCurrency(invoice.paidAmount)}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.dueDate ? formatVisitDate(invoice.dueDate) : "\u2014"}
        </td>
        <td className="px-4 py-3 text-muted-foreground">
          {invoice.invoiceDate
            ? formatVisitDate(invoice.invoiceDate)
            : invoice.createdAt
              ? formatPracticeShortDate(invoice.createdAt, practiceTimezone)
              : "\u2014"}
        </td>
        <td className="px-4 py-3 text-right">
          <div className="flex items-center justify-end gap-1">
            {invoice.isEstimate && (
              <>
                <Button variant="ghost" size="sm" asChild title="Edit estimate">
                  <Link
                    href={`/billing/new?id=${invoice.id}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Link>
                </Button>
                {invoice.isTemplate ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    asChild
                    title="Open in Catalog"
                  >
                    <Link
                      href={`/catalog?tab=visitPlans`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isMutating}
                    onClick={(e) => onConvertEstimate(e, invoice.id)}
                    title="Convert to Invoice"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                  </Button>
                )}
              </>
            )}
            {!invoice.isEstimate && invoice.status === "draft" && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isMutating}
                  onClick={(e) => onFinalize(e, invoice.id)}
                  title="Finalize invoice"
                >
                  <CheckCircle className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isMutating}
                  onClick={(e) => onDeleteDraft(e, invoice.id)}
                  title="Delete draft"
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              </>
            )}
            {!invoice.isEstimate &&
              (invoice.status === "finalized" ||
                invoice.status === "sent" ||
                invoice.status === "overdue") && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => onRecordPayment(e, invoice.id)}
                    title="Record payment"
                  >
                    <DollarSign className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isMutating}
                    onClick={(e) => onVoid(e, invoice.id)}
                    title="Void invoice"
                  >
                    <Ban className="h-3.5 w-3.5" />
                  </Button>
                </>
              )}
            {!invoice.isEstimate && invoice.status === "paid" && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isMutating}
                  onClick={(e) => onUndoPaid(e, invoice.id)}
                  title="Undo paid"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isMutating}
                  onClick={(e) => onVoid(e, invoice.id)}
                  title="Void invoice"
                >
                  <Ban className="h-3.5 w-3.5" />
                </Button>
              </>
            )}
          </div>
        </td>
      </tr>
      {isExpanded && (
        <tr className="border-b border-border last:border-0">
          <td colSpan={9} className="bg-muted/20 px-8 py-4">
            {detail.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading invoice details...
              </div>
            ) : detail.data ? (
              <div className="space-y-4">
                {/* Estimate Approval Card */}
                {invoice.isEstimate && (
                  <div className="flex items-center justify-between rounded-lg border border-purple-200 bg-purple-50 p-4 dark:border-purple-900 dark:bg-purple-950/30">
                    <div className="flex items-center gap-2">
                      <FileText className="h-5 w-5 text-purple-600 dark:text-purple-400" />
                      <span className="text-sm font-medium text-purple-800 dark:text-purple-300">
                        {invoice.isTemplate
                          ? "Legacy estimate template — open Catalog to migrate into Visit plans"
                          : "This is an estimate"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" asChild>
                        <Link
                          href={`/billing/new?id=${invoice.id}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          Edit
                        </Link>
                      </Button>
                      {!invoice.isTemplate && (
                        <SaveAsVisitPlanButton
                          invoiceId={invoice.id}
                          defaultName={invoice.name}
                        />
                      )}
                      {invoice.isTemplate && (
                        <Button variant="outline" size="sm" asChild>
                          <Link
                            href={`/catalog?tab=visitPlans`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Copy className="mr-1 h-3.5 w-3.5" />
                            Visit plans
                          </Link>
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async (e) => {
                          e.stopPropagation();
                          const d = detail.data!;
                          const clientName =
                            [d.clientFirstName, d.clientLastName]
                              .filter(Boolean)
                              .join(" ") ||
                            d.name ||
                            invoice.name ||
                            "Estimate";
                          const doc = await generateInvoicePdf({
                            practiceName,
                            practicePhone: practicePhone || undefined,
                            practiceAddress: practiceAddress || undefined,
                            clientName,
                            clientEmail: d.clientEmail ?? undefined,
                            clientAddress: d.clientAddress ?? undefined,
                            clientCity: d.clientCity ?? undefined,
                            clientState: d.clientState ?? undefined,
                            clientZip: d.clientZip ?? undefined,
                            clientDisplayId: d.clientDisplayId ?? undefined,
                            patientName: d.patientName ?? undefined,
                            invoiceNumber: d.invoiceNumber ?? undefined,
                            invoiceDate: d.invoiceDate
                              ? formatVisitDate(d.invoiceDate)
                              : d.createdAt
                                ? formatPracticeShortDate(d.createdAt, practiceTimezone)
                                : formatVisitDate(todayDateInput(practiceTimezone)),
                            dueDate: d.dueDate
                              ? formatVisitDate(d.dueDate)
                              : undefined,
                            status: "estimate",
                            items: buildInvoicePdfItems(d.items, formatCurrency),
                            subtotal: formatCurrency(d.subtotal),
                            tax: formatCurrency(d.tax),
                            total: formatCurrency(d.total),
                            paidAmount: formatCurrency(d.paidAmount),
                            venmoHandle: venmoHandle || undefined,
                          });
                          doc.save(`estimate-${clientName || "unknown"}.pdf`);
                        }}
                      >
                        <Download className="mr-1 h-3.5 w-3.5" />
                        Present to Client
                      </Button>
                      {!invoice.isTemplate && (
                        <Button
                          size="sm"
                          disabled={isMutating}
                          onClick={(e) => onConvertEstimate(e, invoice.id)}
                        >
                          <CheckCircle className="mr-1 h-3.5 w-3.5" />
                          Approve &amp; Convert
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-6 text-sm">
                  <span className="text-muted-foreground">
                    Client:{" "}
                    <span className="text-foreground font-medium">
                      {detail.data.clientFirstName}{" "}
                      {detail.data.clientLastName}
                    </span>
                  </span>
                  {detail.data.clientEmail && (
                    <span className="text-muted-foreground">
                      {detail.data.clientEmail}
                    </span>
                  )}
                </div>
                {detail.data.items.length > 0 ? (
                  <InvoiceLineItemsTable
                    invoiceId={invoice.id}
                    status={detail.data.status}
                    paidAmount={detail.data.paidAmount}
                    isEstimate={Boolean(detail.data.isEstimate)}
                    items={detail.data.items}
                    subtotal={detail.data.subtotal}
                    tax={detail.data.tax}
                    total={detail.data.total}
                    onChanged={() => {
                      void detail.refetch();
                    }}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No line items on this invoice.
                  </p>
                )}

                <PromptPaymentDiscountPanel
                  invoiceId={invoice.id}
                  status={detail.data.status}
                  paidAmount={detail.data.paidAmount}
                  items={detail.data.items}
                  onChanged={() => {
                    void detail.refetch();
                  }}
                />

                {/* Balance Summary */}
                {!invoice.isEstimate && (
                  <div className="flex items-center justify-between rounded-lg border border-border bg-background p-3 text-sm">
                    <div className="flex items-center gap-6">
                      <span>
                        Total: <span className="font-semibold">{formatCurrency(detail.data.total)}</span>
                      </span>
                      <span>
                        Paid: <span className="font-semibold text-green-600">{formatCurrency(detail.data.paidAmount)}</span>
                      </span>
                      <span>
                        Balance:{" "}
                        <span className="font-semibold text-red-600">
                          {formatCurrency(
                            Number(detail.data.total ?? 0) -
                              Number(detail.data.paidAmount ?? 0)
                          )}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={async (e) => {
                          e.stopPropagation();
                          const d = detail.data!;
                          const clientName = [d.clientFirstName, d.clientLastName]
                            .filter(Boolean)
                            .join(" ");
                          const doc = await generateInvoicePdf({
                            practiceName,
                            practicePhone: practicePhone || undefined,
                            practiceAddress: practiceAddress || undefined,
                            clientName,
                            clientEmail: d.clientEmail ?? undefined,
                            clientAddress: d.clientAddress ?? undefined,
                            clientCity: d.clientCity ?? undefined,
                            clientState: d.clientState ?? undefined,
                            clientZip: d.clientZip ?? undefined,
                            clientDisplayId: d.clientDisplayId ?? undefined,
                            patientName: d.patientName ?? undefined,
                            invoiceNumber: d.invoiceNumber ?? undefined,
                            invoiceDate: d.invoiceDate
                              ? formatVisitDate(d.invoiceDate)
                              : d.createdAt
                                ? formatPracticeShortDate(d.createdAt, practiceTimezone)
                                : formatVisitDate(todayDateInput(practiceTimezone)),
                            dueDate: d.dueDate
                              ? formatVisitDate(d.dueDate)
                              : undefined,
                            status: d.status,
                            isPaid:
                              d.status === "paid" ||
                              Number(d.total ?? 0) - Number(d.paidAmount ?? 0) <=
                                0.009,
                            items: buildInvoicePdfItems(d.items, formatCurrency),
                            subtotal: formatCurrency(d.subtotal),
                            tax: formatCurrency(d.tax),
                            total: formatCurrency(d.total),
                            paidAmount: formatCurrency(d.paidAmount),
                            venmoHandle: venmoHandle || undefined,
                          });
                          window.open(doc.output("bloburl"), "_blank");
                        }}
                      >
                        <FileText className="mr-1 h-3.5 w-3.5" />
                        PDF Preview
                      </Button>
                      {detail.data.status === "draft" ? (
                        <p className="text-xs text-muted-foreground self-center">
                          Finalize before emailing to client
                        </p>
                      ) : detail.data.status === "void" ? (
                        <p className="text-xs text-muted-foreground self-center">
                          Voided invoices cannot be emailed
                        </p>
                      ) : (
                        <EmailInvoiceButton
                          invoiceId={invoice.id}
                          preview={{
                            clientName: [
                              detail.data.clientFirstName,
                              detail.data.clientLastName,
                            ]
                              .filter(Boolean)
                              .join(" "),
                            clientEmail: detail.data.clientEmail,
                            patientName: detail.data.patientName,
                            total: formatCurrency(detail.data.total),
                            paid: formatCurrency(detail.data.paidAmount),
                            balance: formatCurrency(
                              Number(detail.data.total ?? 0) -
                                Number(detail.data.paidAmount ?? 0)
                            ),
                            dueDate: detail.data.dueDate
                              ? formatVisitDate(detail.data.dueDate)
                              : null,
                            status: detail.data.status,
                            venmoHandle: venmoHandle || null,
                          }}
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* Payment History & Record Payment */}
                {!invoice.isEstimate && (
                  <PaymentSection
                    invoiceId={invoice.id}
                    invoiceTotal={detail.data.total}
                    invoicePaidAmount={detail.data.paidAmount}
                    invoiceStatus={
                      detail.data.status ?? invoice.status
                    }
                    forceOpen={openPaymentForm}
                    onForceOpenClose={onPaymentFormClose}
                  />
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Failed to load invoice details.
              </p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

type InvoiceLineItemRow = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: string;
  total: string;
  itemType: string;
  discountKind?: string | null;
  linkedItemId?: string | null;
};

function InvoiceLineItemsTable({
  invoiceId,
  status,
  paidAmount,
  isEstimate,
  items,
  subtotal,
  tax,
  total,
  onChanged,
}: {
  invoiceId: string;
  status: string;
  paidAmount: string | null;
  isEstimate: boolean;
  items: InvoiceLineItemRow[];
  subtotal: string;
  tax: string;
  total: string;
  onChanged: () => void;
}) {
  const utils = trpc.useUtils();
  const paid = Number(paidAmount ?? 0);
  const canEditCredits =
    !isEstimate && status !== "void" && status !== "paid" && paid <= 0;

  const creditByLinked = useMemo(() => {
    const map = new Map<string, InvoiceLineItemRow>();
    for (const item of items) {
      if (isLineCreditDiscount(item) && item.linkedItemId) {
        map.set(item.linkedItemId, item);
      }
    }
    return map;
  }, [items]);

  const [draftLabels, setDraftLabels] = useState<Record<string, string>>({});
  const [draftAmounts, setDraftAmounts] = useState<Record<string, string>>({});

  useEffect(() => {
    const nextLabels: Record<string, string> = {};
    const nextAmounts: Record<string, string> = {};
    for (const [linkedId, credit] of creditByLinked) {
      nextLabels[linkedId] = credit.description;
      nextAmounts[linkedId] = Math.abs(
        Number(credit.total ?? 0)
      ).toFixed(2);
    }
    setDraftLabels(nextLabels);
    setDraftAmounts(nextAmounts);
  }, [creditByLinked]);

  const applyCredit = trpc.billing.applyLineCredit.useMutation({
    onSuccess: (result) => {
      toast.success(`Applied “${result.label}”`);
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });
  const updateCredit = trpc.billing.updateLineCredit.useMutation({
    onSuccess: (result) => {
      toast.success(`Updated “${result.label}” (−$${result.amount})`);
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });
  const removeCredit = trpc.billing.removeLineCredit.useMutation({
    onSuccess: () => {
      toast.success("Line credit removed");
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });
  const removeItem = trpc.billing.removeInvoiceItem.useMutation({
    onSuccess: () => {
      toast.success("Line item removed");
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });

  const busy =
    applyCredit.isPending ||
    updateCredit.isPending ||
    removeCredit.isPending ||
    removeItem.isPending;

  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border">
          <th className="py-2 text-left font-medium text-muted-foreground">
            Description
          </th>
          <th className="py-2 text-right font-medium text-muted-foreground">
            Price
          </th>
          {canEditCredits ? <th className="py-2 w-28" /> : null}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => {
          const isCredit = isLineCreditDiscount(item);
          const isPrompt = isPromptPaymentDiscount(item);
          const linkedCredit =
            item.itemType !== "discount" ? creditByLinked.get(item.id) : undefined;
          const lineAmount = Number(item.total ?? 0);

          if (isCredit) {
            // Rendered under the linked positive line when present.
            if (item.linkedItemId && items.some((row) => row.id === item.linkedItemId)) {
              return null;
            }
          }

          return (
            <tr
              key={item.id}
              className="border-b border-border/50 last:border-0 align-top"
            >
              <td className="py-2">
                <div>{item.description}</div>
                {linkedCredit && canEditCredits ? (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Input
                      className="h-8 max-w-xs text-sm"
                      value={
                        draftLabels[item.id] ?? linkedCredit.description
                      }
                      onChange={(e) =>
                        setDraftLabels((prev) => ({
                          ...prev,
                          [item.id]: e.target.value,
                        }))
                      }
                      placeholder={DEFAULT_LINE_CREDIT_LABEL}
                      aria-label="Credit label shown on invoice"
                    />
                    <div className="inline-flex items-center gap-1">
                      <span className="text-muted-foreground text-xs">−$</span>
                      <Input
                        className="h-8 w-24 text-right text-sm tabular-nums"
                        type="number"
                        min="0.01"
                        step="0.01"
                        max={lineAmount > 0 ? lineAmount : undefined}
                        value={
                          draftAmounts[item.id] ??
                          Math.abs(Number(linkedCredit.total ?? 0)).toFixed(2)
                        }
                        onChange={(e) =>
                          setDraftAmounts((prev) => ({
                            ...prev,
                            [item.id]: e.target.value,
                          }))
                        }
                        aria-label="Credit amount"
                      />
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={(() => {
                        const label = (
                          draftLabels[item.id] ?? linkedCredit.description
                        ).trim();
                        const amountRaw = parseFloat(
                          draftAmounts[item.id] ??
                            Math.abs(Number(linkedCredit.total ?? 0)).toFixed(2)
                        );
                        const savedAmount = Math.abs(
                          Number(linkedCredit.total ?? 0)
                        );
                        const unchanged =
                          label === linkedCredit.description &&
                          Number.isFinite(amountRaw) &&
                          Math.abs(amountRaw - savedAmount) < 0.001;
                        return (
                          busy ||
                          !label ||
                          !Number.isFinite(amountRaw) ||
                          amountRaw <= 0 ||
                          amountRaw > lineAmount + 0.001 ||
                          unchanged
                        );
                      })()}
                      onClick={() => {
                        const label = (
                          draftLabels[item.id] ?? linkedCredit.description
                        ).trim();
                        const amount = parseFloat(
                          draftAmounts[item.id] ??
                            Math.abs(Number(linkedCredit.total ?? 0)).toFixed(2)
                        );
                        updateCredit.mutate({
                          invoiceId,
                          discountItemId: linkedCredit.id,
                          label,
                          amount,
                        });
                      }}
                    >
                      Save
                    </Button>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                      disabled={busy}
                      onClick={() =>
                        removeCredit.mutate({
                          invoiceId,
                          itemId: item.id,
                        })
                      }
                    >
                      Remove credit
                    </button>
                  </div>
                ) : linkedCredit ? (
                  <div className="mt-1 text-xs text-muted-foreground">
                    {linkedCredit.description}:{" "}
                    {formatCurrency(linkedCredit.total)}
                  </div>
                ) : null}
                {isPrompt ? (
                  <div className="mt-1 text-xs text-muted-foreground">
                    Prompt payment
                  </div>
                ) : null}
              </td>
              <td className="py-2 text-right tabular-nums">
                {formatCurrency(item.total)}
                {linkedCredit && !canEditCredits ? (
                  <div className="text-muted-foreground">
                    {formatCurrency(linkedCredit.total)}
                  </div>
                ) : null}
              </td>
              {canEditCredits ? (
                <td className="py-2 text-right">
                  {item.itemType !== "discount" ? (
                    <div className="flex items-center justify-end gap-2">
                      {!linkedCredit && lineAmount > 0 ? (
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground transition-colors"
                          disabled={busy}
                          title="Add line credit"
                          aria-label="Add line credit"
                          onClick={(e) => {
                            e.stopPropagation();
                            applyCredit.mutate({
                              invoiceId,
                              itemId: item.id,
                              label: DEFAULT_LINE_CREDIT_LABEL,
                              amount: lineAmount,
                            });
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-destructive transition-colors"
                        disabled={busy}
                        title="Delete line item"
                        aria-label="Delete line item"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            !window.confirm(
                              `Remove “${item.description}” from this invoice?`
                            )
                          ) {
                            return;
                          }
                          removeItem.mutate({
                            invoiceId,
                            itemId: item.id,
                          });
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ) : null}
                </td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr className="border-t border-border">
          <td className="py-2 text-right font-medium">Subtotal</td>
          <td className="py-2 text-right tabular-nums">
            {formatCurrency(subtotal)}
          </td>
          {canEditCredits ? <td /> : null}
        </tr>
        <tr>
          <td className="py-1 text-right text-muted-foreground">Tax</td>
          <td className="py-1 text-right tabular-nums text-muted-foreground">
            {formatCurrency(tax)}
          </td>
          {canEditCredits ? <td /> : null}
        </tr>
        <tr className="font-semibold">
          <td className="py-2 text-right">Total</td>
          <td className="py-2 text-right tabular-nums">
            {formatCurrency(total)}
          </td>
          {canEditCredits ? <td /> : null}
        </tr>
      </tfoot>
    </table>
  );
}

function PromptPaymentDiscountPanel({
  invoiceId,
  status,
  paidAmount,
  items,
  onChanged,
}: {
  invoiceId: string;
  status: string;
  paidAmount: string | null;
  items: Array<{
    id: string;
    itemType: string;
    description: string;
    discountKind?: string | null;
  }>;
  onChanged: () => void;
}) {
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"percent" | "fixed">("percent");
  const [value, setValue] = useState("");

  const applyDiscount = trpc.billing.applyPromptPaymentDiscount.useMutation({
    onSuccess: (result) => {
      toast.success(`Applied ${result.description}`);
      setOpen(false);
      setValue("");
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });
  const removeDiscount = trpc.billing.removePromptPaymentDiscount.useMutation({
    onSuccess: () => {
      toast.success("Prompt payment discount removed");
      void utils.billing.listInvoices.invalidate();
      void utils.billing.getInvoice.invalidate({ id: invoiceId });
      onChanged();
    },
    onError: (err) => toast.error(err.message),
  });

  const hasDiscount = items.some((item) => isPromptPaymentDiscount(item));
  const paid = Number(paidAmount ?? 0);
  const canEdit =
    status !== "void" && status !== "paid" && paid <= 0;

  if (!canEdit && !hasDiscount) return null;

  return (
    <div className="rounded-lg border border-border bg-background p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Prompt payment discount</span>
        <div className="flex items-center gap-2">
          {hasDiscount && canEdit && (
            <Button
              variant="outline"
              size="sm"
              disabled={removeDiscount.isPending || applyDiscount.isPending}
              onClick={(e) => {
                e.stopPropagation();
                removeDiscount.mutate({ invoiceId });
              }}
            >
              {removeDiscount.isPending ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : null}
              Remove discount
            </Button>
          )}
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                setOpen((v) => !v);
              }}
            >
              {hasDiscount ? "Change discount" : "Apply discount"}
            </Button>
          )}
        </div>
      </div>
      {open && canEdit && (
        <div
          className="mt-3 flex flex-wrap items-end gap-2"
          onClick={(e) => e.stopPropagation()}
        >
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Type</span>
            <select
              className="flex h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={mode}
              onChange={(e) => setMode(e.target.value as "percent" | "fixed")}
            >
              <option value="percent">Percent</option>
              <option value="fixed">Dollars</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">
              {mode === "percent" ? "Percent" : "Amount"}
            </span>
            <Input
              className="h-9 w-28"
              type="number"
              min="0"
              step="0.01"
              placeholder={mode === "percent" ? "e.g. 5" : "e.g. 25"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <Button
            size="sm"
            disabled={applyDiscount.isPending || !value.trim()}
            onClick={() => {
              const parsed = parseFloat(value);
              if (!Number.isFinite(parsed) || parsed <= 0) {
                toast.error("Enter a valid discount value");
                return;
              }
              applyDiscount.mutate({ invoiceId, mode, value: parsed });
            }}
          >
            {applyDiscount.isPending ? (
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
            ) : null}
            Apply
          </Button>
        </div>
      )}
    </div>
  );
}

function SaveAsVisitPlanButton({
  invoiceId,
  defaultName,
}: {
  invoiceId: string;
  defaultName?: string | null;
}) {
  const savePlan = trpc.templates.createFromInvoice.useMutation({
    onSuccess: (plan) => {
      toast.success(`Saved visit plan “${plan.name}”`);
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={savePlan.isPending}
      onClick={(e) => {
        e.stopPropagation();
        const name = window.prompt(
          "Name for this visit plan",
          defaultName?.trim() || "Visit plan"
        );
        if (!name?.trim()) return;
        savePlan.mutate({ invoiceId, name: name.trim() });
      }}
    >
      {savePlan.isPending ? (
        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
      ) : (
        <Copy className="mr-1 h-3.5 w-3.5" />
      )}
      Save as visit plan
    </Button>
  );
}

function EmailInvoiceButton({
  invoiceId,
  preview,
}: {
  invoiceId: string;
  preview: {
    clientName: string;
    clientEmail: string | null;
    patientName: string | null;
    total: string;
    paid: string;
    balance: string;
    dueDate: string | null;
    status: string;
    venmoHandle: string | null;
  };
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const sendInvoiceEmail = trpc.notifications.sendInvoiceEmail.useMutation({
    onSuccess: (data) => {
      toast.success(
        data.emailId
          ? `Invoice emailed (Resend id: ${data.emailId})`
          : "Invoice emailed"
      );
      setConfirmOpen(false);
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={(e) => {
          e.stopPropagation();
          setConfirmOpen(true);
        }}
      >
        <Mail className="mr-1 h-3.5 w-3.5" />
        Email Invoice
      </Button>
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            e.stopPropagation();
            if (!sendInvoiceEmail.isPending) setConfirmOpen(false);
          }}
        >
          <div
            className="w-full max-w-md rounded-lg border border-border bg-background p-5 shadow-lg space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-base font-semibold">Preview before sending</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Confirm what the client will see, then send.
              </p>
            </div>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">To</dt>
                <dd className="text-right font-medium">
                  {preview.clientEmail || "No email on file"}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Client</dt>
                <dd className="text-right">{preview.clientName || "—"}</dd>
              </div>
              {preview.patientName && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Patient</dt>
                  <dd className="text-right">{preview.patientName}</dd>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Status</dt>
                <dd className="text-right capitalize">{preview.status}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Total</dt>
                <dd className="text-right tabular-nums">{preview.total}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Paid</dt>
                <dd className="text-right tabular-nums text-green-600">
                  {preview.paid}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-t border-border pt-2">
                <dt className="font-medium">Balance due</dt>
                <dd className="text-right tabular-nums font-semibold">
                  {preview.balance}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Due date</dt>
                <dd className="text-right">{preview.dueDate || "—"}</dd>
              </div>
              {preview.venmoHandle && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Venmo</dt>
                  <dd className="text-right">{preview.venmoHandle}</dd>
                </div>
              )}
            </dl>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={sendInvoiceEmail.isPending}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={
                  sendInvoiceEmail.isPending || !preview.clientEmail
                }
                onClick={(e) => {
                  e.stopPropagation();
                  sendInvoiceEmail.mutate({ invoiceId });
                }}
              >
                {sendInvoiceEmail.isPending ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="mr-1 h-3.5 w-3.5" />
                )}
                Send email
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function PaymentSection({
  invoiceId,
  invoiceTotal,
  invoicePaidAmount,
  invoiceStatus,
  forceOpen,
  onForceOpenClose,
}: {
  invoiceId: string;
  invoiceTotal: string | null;
  invoicePaidAmount: string | null;
  invoiceStatus: string;
  /** Keep true until the form is cancelled/saved so open survives loading/remounts. */
  forceOpen?: boolean;
  onForceOpenClose?: () => void;
}) {
  const practiceTimezone = usePracticeTimezone();
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<string>("cash");
  const [paymentNotes, setPaymentNotes] = useState("");
  const formRef = useRef<HTMLDivElement | null>(null);

  const utils = trpc.useUtils();

  const paymentsQuery = trpc.billing.listPayments.useQuery({ invoiceId });

  const closeForm = () => {
    setShowPaymentForm(false);
    setPaymentAmount("");
    setPaymentMethod("cash");
    setPaymentNotes("");
    onForceOpenClose?.();
  };

  const invalidateInvoice = () => {
    utils.billing.listPayments.invalidate({ invoiceId });
    utils.billing.listInvoices.invalidate();
    utils.billing.getInvoice.invalidate({ id: invoiceId });
  };

  const recordPayment = trpc.billing.recordPayment.useMutation({
    onSuccess: () => {
      toast.success("Payment recorded");
      invalidateInvoice();
      closeForm();
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const removePayment = trpc.billing.removePayment.useMutation({
    onSuccess: (result) => {
      toast.success(
        result.status === "paid"
          ? "Payment removed"
          : `Payment undone — invoice is ${result.status}`
      );
      invalidateInvoice();
    },
    onError: (err) => toast.error(err.message),
  });

  const undoPaidInvoice = trpc.billing.undoPaidInvoice.useMutation({
    onSuccess: (result) => {
      toast.success(
        result.removedPayments > 0
          ? `Payment undone — invoice is ${result.status}`
          : `Paid status cleared — invoice is ${result.status}`
      );
      invalidateInvoice();
    },
    onError: (err) => toast.error(err.message),
  });

  const remaining = Math.max(
    0,
    Number(invoiceTotal ?? 0) - Number(invoicePaidAmount ?? 0)
  );
  const hasPayments = (paymentsQuery.data?.length ?? 0) > 0;
  /** Allow documenting method when status was marked paid without a payment row. */
  const canRecord =
    invoiceStatus !== "draft" &&
    invoiceStatus !== "void" &&
    (remaining > 0.009 ||
      (!hasPayments &&
        !paymentsQuery.isLoading &&
        invoiceStatus === "paid" &&
        Number(invoicePaidAmount ?? 0) > 0));
  const canUndoPayments =
    invoiceStatus !== "draft" &&
    invoiceStatus !== "void" &&
    !removePayment.isPending &&
    !undoPaidInvoice.isPending;
  const canUndoPaid =
    invoiceStatus === "paid" && !undoPaidInvoice.isPending;

  const handleOpenForm = () => {
    setPaymentAmount(
      (remaining > 0.009
        ? remaining
        : Number(invoicePaidAmount ?? invoiceTotal ?? 0)
      ).toFixed(2)
    );
    setShowPaymentForm(true);
  };

  useEffect(() => {
    if (!forceOpen) return;
    // Wait until we know whether a zero-balance "paid without rows" case applies.
    if (paymentsQuery.isLoading && remaining <= 0.009) return;

    if (!canRecord) {
      toast.error("Nothing left to record on this invoice");
      onForceOpenClose?.();
      return;
    }

    if (!showPaymentForm) {
      handleOpenForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sticky forceOpen from Actions $
  }, [forceOpen, canRecord, paymentsQuery.isLoading, remaining, showPaymentForm]);

  useEffect(() => {
    if (!showPaymentForm || !formRef.current) return;
    formRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [showPaymentForm]);

  const handleRecordPayment = () => {
    if (!paymentAmount || parseFloat(paymentAmount) <= 0) return;
    recordPayment.mutate({
      invoiceId,
      amount: paymentAmount,
      method: paymentMethod as
        | "cash"
        | "credit_card"
        | "debit_card"
        | "check"
        | "venmo"
        | "online"
        | "other",
      notes: paymentNotes || undefined,
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Payment History</h4>
        <div className="flex items-center gap-2">
          {canUndoPaid && (
            <Button
              variant="outline"
              size="sm"
              disabled={undoPaidInvoice.isPending}
              onClick={() => {
                if (
                  !window.confirm(
                    hasPayments
                      ? "Undo all payments on this invoice and reopen it as unpaid?"
                      : "Clear paid status and reopen this invoice as unpaid?"
                  )
                ) {
                  return;
                }
                undoPaidInvoice.mutate({ invoiceId });
              }}
            >
              {undoPaidInvoice.isPending ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : null}
              Undo paid
            </Button>
          )}
          {canRecord && !showPaymentForm && (
            <Button variant="outline" size="sm" onClick={handleOpenForm}>
              <DollarSign className="mr-1 h-3.5 w-3.5" />
              Record Payment
            </Button>
          )}
        </div>
      </div>

      {showPaymentForm && (
        <div
          ref={formRef}
          className="rounded-lg border border-border bg-background p-4 space-y-3"
        >
          <p className="text-xs text-muted-foreground">
            Enter the amount received and how it was paid. This updates the
            invoice balance and status.
          </p>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                Amount
              </label>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                Method
              </label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                Notes (optional)
              </label>
              <Input
                value={paymentNotes}
                onChange={(e) => setPaymentNotes(e.target.value)}
                placeholder="Reference, check #, etc."
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={handleRecordPayment}
              disabled={
                !paymentAmount ||
                parseFloat(paymentAmount) <= 0 ||
                recordPayment.isPending
              }
            >
              {recordPayment.isPending ? "Recording..." : "Record Payment"}
            </Button>
            <Button variant="ghost" size="sm" onClick={closeForm}>
              Cancel
            </Button>
          </div>
          {recordPayment.isError && (
            <p className="text-xs text-destructive">
              {recordPayment.error.message}
            </p>
          )}
        </div>
      )}

      {paymentsQuery.isLoading ? (
        <p className="text-xs text-muted-foreground">Loading payments...</p>
      ) : paymentsQuery.data && paymentsQuery.data.length > 0 ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className="py-2 text-left font-medium text-muted-foreground">
                Date
              </th>
              <th className="py-2 text-right font-medium text-muted-foreground">
                Amount
              </th>
              <th className="py-2 text-left font-medium text-muted-foreground">
                Method
              </th>
              <th className="py-2 text-left font-medium text-muted-foreground">
                Received By
              </th>
              <th className="py-2 text-left font-medium text-muted-foreground">
                Notes
              </th>
              {canUndoPayments ? (
                <th className="py-2 w-24 text-right font-medium text-muted-foreground">
                  Undo
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {paymentsQuery.data.map((payment) => (
              <tr
                key={payment.id}
                className="border-b border-border/50 last:border-0"
              >
                <td className="py-2 text-muted-foreground">
                  {payment.receivedAt
                    ? formatPracticeShortDate(payment.receivedAt, practiceTimezone)
                    : "\u2014"}
                </td>
                <td className="py-2 text-right tabular-nums font-medium text-green-600">
                  {formatCurrency(payment.amount)}
                </td>
                <td className="py-2 capitalize text-muted-foreground">
                  {payment.method?.replace(/_/g, " ") ?? "\u2014"}
                </td>
                <td className="py-2 text-muted-foreground">
                  {payment.receivedByName ?? "\u2014"}
                </td>
                <td className="py-2 text-muted-foreground">
                  {payment.notes || "\u2014"}
                </td>
                {canUndoPayments ? (
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-destructive underline-offset-2 hover:underline"
                      disabled={removePayment.isPending}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Undo payment of ${formatCurrency(payment.amount)}? The invoice will reopen if it is no longer fully paid.`
                          )
                        ) {
                          return;
                        }
                        removePayment.mutate({
                          invoiceId,
                          paymentId: payment.id,
                        });
                      }}
                    >
                      Undo
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-muted-foreground">
          No payments recorded yet.
          {invoiceStatus === "paid"
            ? " Use Undo paid to reopen this invoice."
            : ""}
        </p>
      )}
    </div>
  );
}
