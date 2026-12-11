"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { trpc } from "@/lib/trpc";
import {
  formatPracticeShortDate,
  formatVisitDate,
} from "@/lib/practice-datetime";

const statusStyles: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  sent: "bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300",
  paid: "bg-green-100 text-green-700 dark:bg-green-950/50 dark:text-green-300",
  overdue: "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300",
  void: "bg-muted text-muted-foreground",
};

function formatInvoiceDate(
  d: string | Date | null,
  timezone?: string | null,
  dateOnly = false,
): string {
  if (!d) return "N/A";
  if (dateOnly || (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.trim()))) {
    return formatVisitDate(d);
  }
  return formatPracticeShortDate(d, timezone) || "N/A";
}

function formatCurrency(amount: string | number | null): string {
  const n = typeof amount === "string" ? parseFloat(amount) : amount ?? 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(n);
}

function PayButton({ token, invoiceId }: { token: string; invoiceId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePay = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/portal/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, invoiceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : "Unable to start checkout. Please try again or contact the clinic."
        );
        setLoading(false);
        return;
      }
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      setError("Checkout is unavailable right now.");
      setLoading(false);
    } catch {
      setError("Network error. Please try again.");
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={handlePay}
        disabled={loading}
        className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-700 disabled:opacity-50 transition-colors"
      >
        {loading ? "Redirecting..." : "Pay Online"}
      </button>
      {error && <p className="max-w-[12rem] text-right text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

export default function InvoicesPage() {
  const params = useParams();
  const token = params.token as string;

  const { data, isLoading, error } = trpc.portal.getInvoices.useQuery({ token });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-teal-600 border-t-transparent" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-20">
        <p className="text-lg text-muted-foreground">Unable to load invoices.</p>
      </div>
    );
  }

  const timezone = data?.practiceTimezone;
  const invoices = data?.invoices ?? [];

  return (
    <div>
      <Link
        href={`/portal/${token}`}
        className="mb-6 inline-flex items-center gap-1 text-sm text-teal-600 hover:text-teal-700 dark:text-teal-400 dark:hover:text-teal-300"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
        </svg>
        Back to portal
      </Link>

      <h1 className="text-2xl font-bold text-foreground mb-8">Invoices</h1>

      {invoices.length === 0 ? (
        <p className="text-muted-foreground text-center py-12">No invoices yet.</p>
      ) : (
        <>
          {/* Mobile cards */}
          <div className="sm:hidden space-y-3">
            {invoices.map((inv) => {
              const balance = parseFloat(String(inv.total)) - parseFloat(String(inv.paidAmount));
              return (
                <div key={inv.id} className="rounded-xl border border-border p-4">
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <p className="font-medium text-foreground">{formatCurrency(inv.total)}</p>
                      <p className="text-sm text-muted-foreground">{formatInvoiceDate(inv.createdAt, timezone)}</p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                        statusStyles[inv.status] || "bg-muted text-muted-foreground"
                      }`}
                    >
                      {inv.status}
                    </span>
                  </div>
                  {inv.patientName && (
                    <p className="text-sm text-muted-foreground">Patient: {inv.patientName}</p>
                  )}
                  <div className="flex justify-between mt-2 text-sm">
                    <span className="text-muted-foreground">
                      Paid: {formatCurrency(inv.paidAmount)}
                    </span>
                    {balance > 0 && (
                      <span className="font-medium text-red-600 dark:text-red-400">
                        Balance: {formatCurrency(balance)}
                      </span>
                    )}
                  </div>
                  {inv.dueDate && (
                    <p className="text-xs text-muted-foreground mt-1">Due: {formatInvoiceDate(inv.dueDate, timezone, true)}</p>
                  )}
                  {balance > 0 && inv.status !== "void" && (
                    <div className="mt-3">
                      <PayButton token={token} invoiceId={inv.id} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="pb-2 font-medium">Date</th>
                  <th className="pb-2 font-medium">Patient</th>
                  <th className="pb-2 font-medium text-right">Total</th>
                  <th className="pb-2 font-medium text-right">Paid</th>
                  <th className="pb-2 font-medium text-right">Balance</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium">Due Date</th>
                  <th className="pb-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {invoices.map((inv) => {
                  const balance =
                    parseFloat(String(inv.total)) - parseFloat(String(inv.paidAmount));
                  return (
                    <tr key={inv.id}>
                      <td className="py-3 text-muted-foreground">{formatInvoiceDate(inv.createdAt, timezone)}</td>
                      <td className="py-3 text-foreground">{inv.patientName || "-"}</td>
                      <td className="py-3 text-right font-medium text-foreground">
                        {formatCurrency(inv.total)}
                      </td>
                      <td className="py-3 text-right text-muted-foreground">
                        {formatCurrency(inv.paidAmount)}
                      </td>
                      <td className={`py-3 text-right font-medium ${balance > 0 ? "text-red-600 dark:text-red-400" : "text-green-600"}`}>
                        {formatCurrency(balance)}
                      </td>
                      <td className="py-3">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${
                            statusStyles[inv.status] || "bg-muted text-muted-foreground"
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-3 text-muted-foreground">{formatInvoiceDate(inv.dueDate, timezone, true)}</td>
                      <td className="py-3">
                        {balance > 0 && inv.status !== "void" && (
                          <PayButton token={token} invoiceId={inv.id} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
