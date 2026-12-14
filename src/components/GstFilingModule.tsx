import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, FileCheck2 } from 'lucide-react';
import { Company, GstFiling, Voucher, VoucherLine } from '../types';
import { computeGstSummary, downloadTextFile, formatDateDMY, formatINR, formatNumber, getTodayIso, round2 } from '../utils/accounting';
import { upsertGstFiling } from '../services/firestoreService';
import { AnimatedCounter, AnimatedTabStrip } from './AnimatedPrimitives';

interface GstFilingModuleProps {
  company: Company;
  uid: string;
  vouchers: Voucher[];
  voucherLines: VoucherLine[];
  gstFilings: GstFiling[];
}

export const GstFilingModule: React.FC<GstFilingModuleProps> = ({
  company,
  uid,
  vouchers,
  voucherLines,
  gstFilings,
}) => {
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [gstTab, setGstTab] = useState<'gstr1' | 'gstr3b'>('gstr1');
  const [arnInput, setArnInput] = useState('');
  const [busy, setBusy] = useState(false);

  const summary = useMemo(
    () => computeGstSummary(vouchers, voucherLines, period),
    [vouchers, voucherLines, period],
  );

  const gstr1Filing = useMemo(
    () => gstFilings.find((f) => f.returnType === 'GSTR-1' && f.period === period),
    [gstFilings, period],
  );
  const gstr3bFiling = useMemo(
    () => gstFilings.find((f) => f.returnType === 'GSTR-3B' && f.period === period),
    [gstFilings, period],
  );

  const activeFiling = gstTab === 'gstr1' ? gstr1Filing : gstr3bFiling;

  const handleDownloadGstr1Json = () => {
    const [yyyy, mm] = period.split('-');
    const fp = `${mm}${yyyy}`;
    const payload = {
      gstin: company.gstin || 'UNREGISTERED',
      fp,
      gt: summary.outward.taxable,
      cur_gt: summary.outward.taxable,
      b2b: summary.b2bInvoices.map((inv) => ({
        ctin: inv.partyGstin,
        inv: [
          {
            inum: inv.voucherNumber,
            idt: inv.date.split('-').reverse().join('-'),
            val: inv.totalAmount,
            pos: inv.partyStateCode || company.stateCode,
            rchrg: inv.reverseCharge ? 'Y' : 'N',
            inv_typ: 'R',
            itms: [
              {
                num: 1,
                itm_det: {
                  txval: round2(
                    inv.taxableAmount +
                      ((inv.extraChargeAmount || 0) > 0 && (inv.extraChargeMode || 'cash') === 'bill'
                        ? inv.extraChargeAmount || 0
                        : 0),
                  ),
                  iamt: inv.igstAmount,
                  camt: inv.cgstAmount,
                  samt: inv.sgstAmount,
                },
              },
            ],
          },
        ],
      })),
      b2cs: [
        {
          sply_ty: 'INTRA',
          pos: company.stateCode,
          txval: summary.b2cInvoices.reduce((s, i) => s + i.taxableAmount, 0),
          camt: summary.b2cInvoices.reduce((s, i) => s + i.cgstAmount, 0),
          samt: summary.b2cInvoices.reduce((s, i) => s + i.sgstAmount, 0),
          iamt: summary.b2cInvoices.reduce((s, i) => s + i.igstAmount, 0),
        },
      ],
      hsn: {
        data: summary.hsnSummary.map((h, idx) => ({
          num: idx + 1,
          hsn_sc: h.hsnCode,
          desc: h.description,
          uqc: h.uqc,
          qty: h.totalQty,
          val: h.taxableValue + h.totalTax,
          txval: h.taxableValue,
          iamt: h.igst,
          camt: h.cgst,
          samt: h.sgst,
        })),
      },
    };
    downloadTextFile(
      `GSTR1_${company.gstin || 'GST'}_${fp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8',
    );
  };

  const handleDownloadGstr3bJson = () => {
    const [yyyy, mm] = period.split('-');
    const fp = `${mm}${yyyy}`;
    const payload = {
      gstin: company.gstin || 'UNREGISTERED',
      ret_period: fp,
      sup_details: {
        osup_det: {
          txval: summary.outward.taxable,
          iamt: summary.outward.igst,
          camt: summary.outward.cgst,
          samt: summary.outward.sgst,
        },
        isup_rev: {
          txval: summary.rcm.taxable,
          iamt: summary.rcm.igst,
          camt: summary.rcm.cgst,
          samt: summary.rcm.sgst,
        },
      },
      itc_elg: {
        itc_avl: [
          {
            ty: 'ISRC',
            iamt: summary.rcm.igst,
            camt: summary.rcm.cgst,
            samt: summary.rcm.sgst,
          },
          {
            ty: 'OTH',
            iamt: round2(summary.itc.igst - summary.rcm.igst),
            camt: round2(summary.itc.cgst - summary.rcm.cgst),
            samt: round2(summary.itc.sgst - summary.rcm.sgst),
          },
        ],
      },
      tax_pmt: {
        tx_py: {
          igst_cash: summary.settlement.netCashIgst,
          cgst_cash: summary.settlement.netCashCgst,
          sgst_cash: summary.settlement.netCashSgst,
          total_cash_payable: summary.settlement.totalCashPayable,
          itc_carry_forward: summary.settlement.itcCarryForward,
        },
      },
    };
    downloadTextFile(
      `GSTR3B_${company.gstin || 'GST'}_${fp}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8',
    );
  };

  const handleUpdateFilingStatus = async (status: 'ready' | 'filed') => {
    setBusy(true);
    try {
      const returnType = gstTab === 'gstr1' ? 'GSTR-1' : 'GSTR-3B';
      await upsertGstFiling(
        company.id,
        uid,
        {
          returnType,
          period,
          status,
          arn: status === 'filed' ? arnInput.trim() || `AA${period.replace('-', '')}904128` : '',
          filedDate: status === 'filed' ? getTodayIso() : '',
          taxableTotal: summary.outward.taxable,
          taxTotal: summary.outward.totalTax,
          itcTotal: summary.itc.totalItc,
          netPayable: summary.settlement.totalCashPayable,
        },
        activeFiling,
      );
      setArnInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top GST Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <AnimatedTabStrip
            layoutGroup="gst-return-tabs"
            activeId={gstTab}
            onChange={setGstTab}
            tabs={[
              { id: 'gstr1', label: 'GSTR-1 (Outward Sales)' },
              { id: 'gstr3b', label: 'GSTR-3B (ITC & Net Tax)' },
            ]}
          />

          <div className="flex items-center gap-2 text-xs">
            <label className="text-slate-600 font-medium">Return Period</label>
            <input
              type="month"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-xs"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={gstTab === 'gstr1' ? handleDownloadGstr1Json : handleDownloadGstr3bJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export {gstTab === 'gstr1' ? 'GSTR-1' : 'GSTR-3B'} JSON
          </button>
        </div>
      </div>

      {/* GST Summary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Outward Taxable Value</div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            <AnimatedCounter value={summary.outward.taxable} />
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {summary.b2bInvoices.length} B2B · {summary.b2cInvoices.length} B2C invoices
          </div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Total Output Tax Liability</div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            <AnimatedCounter value={round2(summary.outward.totalTax + summary.rcm.totalTax)} />
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {summary.rcm.totalTax > 0
              ? `Forward ${formatINR(summary.outward.totalTax)} + RCM ${formatINR(summary.rcm.totalTax)}`
              : `CGST ${formatINR(summary.outward.cgst)} · SGST ${formatINR(summary.outward.sgst)}`}
          </div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Eligible Input Tax Credit</div>
          <div className="text-xl font-bold text-emerald-700 mt-1">
            <AnimatedCounter value={summary.itc.totalItc} />
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {summary.itc.billCount} bills
            {summary.itc.rcmItc > 0 ? ` · Incl. ${formatINR(summary.itc.rcmItc)} RCM ITC` : ''}
          </div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Net Cash GST Payable</div>
          <div className="text-xl font-bold text-blue-700 mt-1">
            <AnimatedCounter value={summary.settlement.totalCashPayable} />
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {summary.settlement.rcmCashPayable > 0
              ? `Incl. ${formatINR(summary.settlement.rcmCashPayable)} mandatory RCM cash`
              : summary.settlement.itcCarryForward > 0
                ? `ITC Credit C/F: ${formatINR(summary.settlement.itcCarryForward)}`
                : 'After Rule 88A ITC set-off'}
          </div>
        </div>
      </div>

      {/* Filing Status Bar */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <FileCheck2 className="w-5 h-5 text-slate-600" />
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {gstTab === 'gstr1' ? 'GSTR-1' : 'GSTR-3B'} Status for {period}:{' '}
              <span
                className={
                  activeFiling?.status === 'filed'
                    ? 'text-emerald-700'
                    : activeFiling?.status === 'ready'
                      ? 'text-blue-700'
                      : 'text-amber-700'
                }
              >
                {activeFiling?.status === 'filed'
                  ? `Filed (${formatDateDMY(activeFiling.filedDate)})`
                  : activeFiling?.status === 'ready'
                    ? 'Ready for GSTN Upload'
                    : 'Draft'}
              </span>
            </div>
            {activeFiling?.arn && (
              <div className="text-xs font-mono text-slate-500">
                Acknowledgement ARN: {activeFiling.arn}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={arnInput}
            onChange={(e) => setArnInput(e.target.value)}
            placeholder="GSTN ARN # (optional)"
            className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md w-44"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => handleUpdateFilingStatus('ready')}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            Mark Ready
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleUpdateFilingStatus('filed')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Record as Filed
          </button>
        </div>
      </div>

      {/* Tab Body */}
      {gstTab === 'gstr1' ? (
        <div className="space-y-6">
          {/* B2B Table */}
          <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Table 4A — B2B Supplies (Registered GSTIN Buyers · {summary.b2bInvoices.length})
              </h3>
            </div>
            {summary.b2bInvoices.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No B2B invoices with 15-digit customer GSTIN in {period}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left p-3">Customer GSTIN</th>
                      <th className="text-left p-3">Receiver Name</th>
                      <th className="text-left p-3">Invoice #</th>
                      <th className="text-left p-3">Date</th>
                      <th className="text-right p-3">Taxable</th>
                      <th className="text-right p-3">CGST</th>
                      <th className="text-right p-3">SGST</th>
                      <th className="text-right p-3">IGST</th>
                      <th className="text-right p-3">Invoice Val</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {summary.b2bInvoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="p-3 font-mono font-medium text-slate-900">
                          {inv.partyGstin}
                        </td>
                        <td className="p-3 text-slate-700">{inv.partyName}</td>
                        <td className="p-3 font-mono text-slate-700">{inv.voucherNumber}</td>
                        <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                          {formatDateDMY(inv.date)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatINR(inv.taxableAmount)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatINR(inv.cgstAmount)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatINR(inv.sgstAmount)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatINR(inv.igstAmount)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums font-semibold">
                          {formatINR(inv.totalAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* HSN Summary Table */}
          <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Table 12 — HSN-Wise Summary of Outward Supplies
              </h3>
            </div>
            {summary.hsnSummary.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No outward HSN lines recorded in {period}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left p-3">HSN Code</th>
                      <th className="text-left p-3">Description</th>
                      <th className="text-left p-3">UQC</th>
                      <th className="text-right p-3">Total Qty</th>
                      <th className="text-right p-3">Taxable Value</th>
                      <th className="text-right p-3">CGST</th>
                      <th className="text-right p-3">SGST</th>
                      <th className="text-right p-3">IGST</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {summary.hsnSummary.map((h) => (
                      <tr key={`${h.hsnCode}_${h.uqc}`}>
                        <td className="p-3 font-mono font-semibold text-slate-900">{h.hsnCode}</td>
                        <td className="p-3 text-slate-700">{h.description}</td>
                        <td className="p-3 font-mono text-slate-600">{h.uqc}</td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatNumber(h.totalQty)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">
                          {formatINR(h.taxableValue)}
                        </td>
                        <td className="p-3 text-right font-mono tabular-nums">{formatINR(h.cgst)}</td>
                        <td className="p-3 text-right font-mono tabular-nums">{formatINR(h.sgst)}</td>
                        <td className="p-3 text-right font-mono tabular-nums">{formatINR(h.igst)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* GSTR-3B Table */
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden divide-y divide-slate-200">
          <div className="p-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Table 3.1 &amp; 4 — Outward Liability vs Eligible ITC
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left p-3">Particulars</th>
                    <th className="text-right p-3">Taxable Value</th>
                    <th className="text-right p-3">IGST</th>
                    <th className="text-right p-3">CGST</th>
                    <th className="text-right p-3">SGST</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="p-3 text-slate-800 font-medium">
                      3.1(a) Outward Taxable Supplies
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.outward.taxable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.outward.igst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.outward.cgst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.outward.sgst)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 text-amber-800 font-medium">
                      3.1(d) Inward Supplies (Liable to Reverse Charge — RCM)
                      <span className="block text-[11px] font-normal text-slate-500">
                        Must be paid in cash; cannot be offset by ITC
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.rcm.taxable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.rcm.igst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.rcm.cgst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.rcm.sgst)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 text-emerald-800 font-medium">
                      4(A)(3) RCM Input Tax Credit (Inward Reverse Charge)
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.rcm.taxable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.rcm.igst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.rcm.cgst)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.rcm.sgst)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 text-emerald-800 font-medium">
                      4(A)(5) All Other Eligible ITC (Purchases &amp; Forward Expenses)
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(round2(summary.itc.taxable - summary.rcm.taxable))}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(round2(summary.itc.igst - summary.rcm.igst))}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(round2(summary.itc.cgst - summary.rcm.cgst))}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(round2(summary.itc.sgst - summary.rcm.sgst))}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="p-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Table 6.1 — Payment of Tax (After Rule 88A Cross-Utilization + Mandatory RCM Cash)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left p-3">Tax Head</th>
                    <th className="text-right p-3">Forward Output</th>
                    <th className="text-right p-3">Paid via ITC</th>
                    <th className="text-right p-3">RCM Cash (3.1(d))</th>
                    <th className="text-right p-3">Net Cash Payable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="p-3 font-medium text-slate-800">IGST</td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.settlement.igstPayable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.settlement.igstItcUsed)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.settlement.rcmIgstCash)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatINR(summary.settlement.netCashIgst)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium text-slate-800">CGST</td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.settlement.cgstPayable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.settlement.cgstItcUsed)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.settlement.rcmCgstCash)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatINR(summary.settlement.netCashCgst)}
                    </td>
                  </tr>
                  <tr>
                    <td className="p-3 font-medium text-slate-800">SGST</td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.settlement.sgstPayable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(summary.settlement.sgstItcUsed)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.settlement.rcmSgstCash)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatINR(summary.settlement.netCashSgst)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 font-bold">
                    <td className="p-3 text-slate-900">Total Cash Tax Payable</td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {formatINR(summary.outward.totalTax)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatINR(
                        round2(
                          summary.settlement.igstItcUsed +
                            summary.settlement.cgstItcUsed +
                            summary.settlement.sgstItcUsed,
                        ),
                      )}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-amber-700">
                      {formatINR(summary.settlement.rcmCashPayable)}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-blue-700">
                      {formatINR(summary.settlement.totalCashPayable)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
