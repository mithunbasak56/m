import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Printer } from 'lucide-react';
import { Company, InventoryItem, Party, Voucher } from '../types';
import {
  computeBalanceSheet,
  computeProfitAndLoss,
  downloadTextFile,
  formatDateDMY,
  formatINR,
  getTodayIso,
} from '../utils/accounting';
import { AnimatedCounter, AnimatedTabStrip } from './AnimatedPrimitives';
import { AnimatePresence, motion } from 'motion/react';
import { DateInputDMY } from './DateInputDMY';

interface FinancialReportsModuleProps {
  company: Company;
  items: InventoryItem[];
  parties: Party[];
  vouchers: Voucher[];
}

export const FinancialReportsModule: React.FC<FinancialReportsModuleProps> = ({
  company,
  items,
  parties,
  vouchers,
}) => {
  const [reportTab, setReportTab] = useState<'pnl' | 'bs' | 'daybook'>('pnl');
  const [startDate, setStartDate] = useState('2026-04-01');
  const [endDate, setEndDate] = useState(getTodayIso());

  const pnl = useMemo(
    () => computeProfitAndLoss(items, vouchers, startDate, endDate),
    [items, vouchers, startDate, endDate],
  );

  const bs = useMemo(
    () => computeBalanceSheet(company, items, parties, vouchers, endDate),
    [company, items, parties, vouchers, endDate],
  );

  const daybook = useMemo(
    () =>
      vouchers
        .filter((v) => v.status !== 'void' && v.date >= startDate && v.date <= endDate)
        .sort((a, b) => (b.date > a.date ? 1 : -1)),
    [vouchers, startDate, endDate],
  );

  const handleExportCsv = () => {
    if (reportTab === 'pnl') {
      const lines = [
        ['Profit & Loss Statement', company.name, `${formatDateDMY(startDate)} to ${formatDateDMY(endDate)}`],
        ['Particulars', 'Amount (INR)'],
        ['Sales Revenue (Excl. GST)', String(pnl.salesRevenue)],
        ['Cost of Goods Sold (COGS)', String(-pnl.cogs)],
        ['Gross Profit', String(pnl.grossProfit)],
        ...pnl.expensesByCategory.map((e) => [e.category, String(-e.amount)]),
        ['Net Profit / (Loss)', String(pnl.netProfit)],
      ];
      downloadTextFile(
        `Profit_And_Loss_${formatDateDMY(startDate)}_to_${formatDateDMY(endDate)}.csv`,
        lines.map((r) => r.join(',')).join('\n'),
        'text/csv;charset=utf-8',
      );
    } else if (reportTab === 'bs') {
      const lines = [
        ['Balance Sheet', company.name, `As of ${formatDateDMY(endDate)}`],
        ['Side', 'Account', 'Amount (INR)'],
        ['Assets', 'Closing Inventory Stock', String(bs.assets.closingStock)],
        ['Assets', 'Sundry Debtors (Receivables)', String(bs.assets.sundryDebtors)],
        ['Assets', 'Cash in Hand', String(bs.assets.cashInHand)],
        ['Assets', 'Bank Balance', String(bs.assets.bankBalance)],
        ['Assets', 'Input GST Credit Asset', String(bs.assets.inputGstCredit)],
        ['Assets', 'Total Assets', String(bs.assets.totalAssets)],
        ['Liabilities & Equity', 'Opening Capital', String(bs.liabilitiesAndEquity.openingCapital)],
        ['Liabilities & Equity', 'Retained Net Profit', String(bs.liabilitiesAndEquity.retainedProfit)],
        ['Liabilities & Equity', 'Sundry Creditors (Payables)', String(bs.liabilitiesAndEquity.sundryCreditors)],
        ['Liabilities & Equity', 'Output GST Payable', String(bs.liabilitiesAndEquity.outputGstPayable)],
        ['Liabilities & Equity', 'Total Liabilities & Equity', String(bs.liabilitiesAndEquity.totalLiabilitiesAndEquity)],
      ];
      downloadTextFile(
        `Balance_Sheet_${formatDateDMY(endDate)}.csv`,
        lines.map((r) => r.join(',')).join('\n'),
        'text/csv;charset=utf-8',
      );
    } else {
      const lines = [
        ['Date', 'Voucher #', 'Type', 'Party', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'],
        ...daybook.map((v) => [
          formatDateDMY(v.date),
          v.voucherNumber,
          v.voucherType,
          `"${v.partyName.replace(/"/g, '""')}"`,
          String(v.taxableAmount),
          String(v.cgstAmount),
          String(v.sgstAmount),
          String(v.igstAmount),
          String(v.totalAmount),
        ]),
      ];
      downloadTextFile(
        `Daybook_${formatDateDMY(startDate)}_to_${formatDateDMY(endDate)}.csv`,
        lines.map((r) => r.join(',')).join('\n'),
        'text/csv;charset=utf-8',
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <AnimatedTabStrip
          layoutGroup="financial-report-tabs"
          activeId={reportTab}
          onChange={setReportTab}
          tabs={[
            { id: 'pnl', label: 'Profit & Loss' },
            { id: 'bs', label: 'Balance Sheet' },
            { id: 'daybook', label: 'Daybook Ledger' },
          ]}
        />

        <div className="flex flex-wrap items-center gap-3">
          {reportTab !== 'bs' && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">From</span>
              <DateInputDMY
                compact
                value={startDate}
                onChange={setStartDate}
                className="w-36"
              />
            </div>
          )}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500">{reportTab === 'bs' ? 'As of' : 'To'}</span>
            <DateInputDMY
              compact
              value={endDate}
              onChange={setEndDate}
              className="w-36"
            />
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Statement
          </button>
        </div>
      </div>

      {/* Profit & Loss Statement */}
      <AnimatePresence mode="wait">
      {reportTab === 'pnl' && (
        <motion.div
          key="pnl"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
        >
          <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Trading &amp; Profit &amp; Loss Statement
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {company.name} · Period {formatDateDMY(startDate)} to {formatDateDMY(endDate)} · Exclusive of GST
              </p>
            </div>
            <div className="text-right">
              <div className="text-xs text-slate-500">Net Profit / (Loss)</div>
              <div
                className={`text-xl font-bold ${
                  pnl.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                <AnimatedCounter value={pnl.netProfit} />
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-200">
            {/* Trading Account Section */}
            <div className="p-6 space-y-3">
              <h3 className="text-xs font-semibold text-slate-500 tracking-wide">
                01. Trading Account &amp; Gross Margin
              </h3>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 text-slate-700">
                      Sales Revenue ({pnl.invoiceCount} active invoices)
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatINR(pnl.salesRevenue)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2.5 text-slate-700">
                      Less: Cost of Goods Sold (COGS on sold units)
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-red-700">
                      -{formatINR(pnl.cogs)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 font-semibold">
                    <td className="py-3 px-2 text-slate-900">
                      Gross Profit ({pnl.grossMarginPct}% margin)
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums text-slate-900">
                      {formatINR(pnl.grossProfit)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 text-xs text-slate-600">
                <div>
                  Opening Stock Valuation:{' '}
                  <span className="font-mono font-medium text-slate-900">
                    {formatINR(pnl.openingStockValue)}
                  </span>
                </div>
                <div>
                  Period Purchases ({pnl.purchaseCount} bills):{' '}
                  <span className="font-mono font-medium text-slate-900">
                    {formatINR(pnl.purchasesTotal)}
                  </span>
                </div>
                <div>
                  Closing Stock Valuation:{' '}
                  <span className="font-mono font-medium text-slate-900">
                    {formatINR(pnl.closingStockValue)}
                  </span>
                </div>
              </div>
            </div>

            {/* Operating Expenses Section */}
            <div className="p-6 space-y-3">
              <h3 className="text-xs font-semibold text-slate-500 tracking-wide">
                02. Indirect Operating Expenses
              </h3>
              {pnl.expensesByCategory.length === 0 ? (
                <p className="text-xs text-slate-500 py-2">
                  No indirect operating expenses recorded in this date range.
                </p>
              ) : (
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-slate-100">
                    {pnl.expensesByCategory.map((exp) => (
                      <tr key={exp.category}>
                        <td className="py-2.5 text-slate-700">{exp.category}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                          {formatINR(exp.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="pt-3 border-t border-slate-200 flex justify-between text-sm font-semibold">
                <span className="text-slate-700">Total Operating Expenses</span>
                <span className="font-mono tabular-nums text-slate-900">
                  {formatINR(pnl.totalIndirectExpenses)}
                </span>
              </div>
            </div>

            {/* Net Profit Summary */}
            <div className="px-6 py-5 bg-slate-50 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-base font-bold text-slate-900">
                  Net Profit / (Loss) Carried to Balance Sheet
                </div>
                <div className="text-xs text-slate-500">
                  Net Margin: {pnl.netMarginPct}% of taxable revenue
                </div>
              </div>
              <div
                className={`text-2xl font-bold font-mono tabular-nums ${
                  pnl.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatINR(pnl.netProfit)}
              </div>
            </div>
          </div>
        </motion.div>
      )}

      {/* Balance Sheet */}
      {reportTab === 'bs' && (
        <motion.div
          key="bs"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
        >
          <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Balance Sheet</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {company.name} · Statement of Financial Position as of {formatDateDMY(endDate)}
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs font-medium">
              <CheckCircle2
                className={`w-4 h-4 ${
                  Math.abs(bs.difference) < 0.05 ? 'text-emerald-600' : 'text-amber-600'
                }`}
              />
              <span className="font-mono tabular-nums text-slate-700">
                Accounting Difference: {formatINR(bs.difference)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Liabilities & Equity */}
            <div className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-200 pb-2">
                  Liabilities &amp; Owner&apos;s Equity
                </h3>
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2.5 text-slate-700">Owner&apos;s Opening Capital</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.liabilitiesAndEquity.openingCapital)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Retained Net Profit / (Loss)</td>
                      <td
                        className={`py-2.5 text-right font-mono tabular-nums font-medium ${
                          bs.liabilitiesAndEquity.retainedProfit >= 0
                            ? 'text-emerald-700'
                            : 'text-red-700'
                        }`}
                      >
                        {formatINR(bs.liabilitiesAndEquity.retainedProfit)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Sundry Creditors (Accounts Payable)</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.liabilitiesAndEquity.sundryCreditors)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Duties &amp; Taxes (Net Output GST)</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.liabilitiesAndEquity.outputGstPayable)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="pt-4 border-t border-slate-300 flex justify-between font-bold text-slate-900">
                <span>Total Liabilities &amp; Equity</span>
                <span className="font-mono tabular-nums">
                  {formatINR(bs.liabilitiesAndEquity.totalLiabilitiesAndEquity)}
                </span>
              </div>
            </div>

            {/* Assets */}
            <div className="p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-200 pb-2">
                  Assets
                </h3>
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2.5 text-slate-700">Closing Inventory Stock</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.assets.closingStock)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Sundry Debtors (Accounts Receivable)</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.assets.sundryDebtors)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Cash in Hand</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.assets.cashInHand)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Bank Account Balance</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.assets.bankBalance)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 text-slate-700">Input GST Credit Receivable (ITC)</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(bs.assets.inputGstCredit)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="pt-4 border-t border-slate-300 flex justify-between font-bold text-slate-900">
                <span>Total Assets</span>
                <span className="font-mono tabular-nums">
                  {formatINR(bs.assets.totalAssets)}
                </span>
              </div>
            </div>
          </div>
        </motion.div>
      )}

      {/* Daybook Ledger */}
      {reportTab === 'daybook' && (
        <motion.div
          key="daybook"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
        >
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Accounting Daybook · {daybook.length} posted entries
            </h2>
          </div>
          {daybook.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No vouchers recorded in this date window.
            </div>
          ) : (
            <div className="overflow-auto max-h-[540px]">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-xs text-slate-600 shadow-[inset_0_-1px_0_rgb(226,232,240)]">
                  <tr>
                    <th className="text-left font-medium px-4 py-3">Date</th>
                    <th className="text-left font-medium px-4 py-3">Voucher #</th>
                    <th className="text-left font-medium px-4 py-3">Type</th>
                    <th className="text-left font-medium px-4 py-3">Party / Particulars</th>
                    <th className="text-right font-medium px-4 py-3">Taxable</th>
                    <th className="text-right font-medium px-4 py-3">GST</th>
                    <th className="text-right font-medium px-4 py-3">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {daybook.map((v) => (
                    <tr key={v.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateDMY(v.date)}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">
                        {v.voucherNumber}
                      </td>
                      <td className="px-4 py-2.5 text-xs capitalize text-slate-700">
                        {v.voucherType.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-2.5 text-slate-800">{v.partyName}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                        {formatINR(v.taxableAmount)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatINR(v.cgstAmount + v.sgstAmount + v.igstAmount)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatINR(v.totalAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
};
