import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Calendar,
  Database,
  Laptop,
  PackagePlus,
  Plus,
} from 'lucide-react';
import {
  Company,
  InventoryItem,
  NavSection,
  Party,
  Terminal,
  Voucher,
  VoucherLine,
} from '../types';
import {
  computeBalanceSheet,
  computeFyStockSummary,
  computeProfitAndLoss,
  formatDateDMY,
  formatINR,
  formatNumber,
  getAvailableFinancialYears,
  getFinancialYearRange,
  normalizeFinancialYear,
  round2,
} from '../utils/accounting';
import { seedSampleBusinessData } from '../services/firestoreService';
import {
  AnimatedCashflowChart,
  AnimatedCounter,
  AnimatedMetricBars,
  AnimatedTabStrip,
} from './AnimatedPrimitives';

interface OverviewDashboardProps {
  company: Company;
  uid: string;
  items: InventoryItem[];
  parties: Party[];
  vouchers: Voucher[];
  voucherLines: VoucherLine[];
  terminals: Terminal[];
  onNavigate: (section: NavSection) => void;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  company,
  uid,
  items,
  parties,
  vouchers,
  voucherLines,
  terminals,
  onNavigate,
}) => {
  const [seeding, setSeeding] = useState(false);
  const [breakdownView, setBreakdownView] = useState<'stock' | 'pnl'>('stock');

  const availableFys = useMemo(
    () => getAvailableFinancialYears(company.financialYear, vouchers),
    [company.financialYear, vouchers],
  );

  const [selectedFy, setSelectedFy] = useState<string>(() =>
    normalizeFinancialYear(company.financialYear),
  );

  useEffect(() => {
    setSelectedFy(normalizeFinancialYear(company.financialYear));
  }, [company.id, company.financialYear]);

  const fyRange = useMemo(() => getFinancialYearRange(selectedFy), [selectedFy]);

  const fyVouchers = useMemo(
    () =>
      vouchers.filter(
        (v) =>
          v.status !== 'void' &&
          v.date >= fyRange.startDate &&
          v.date <= fyRange.endDate,
      ),
    [vouchers, fyRange.startDate, fyRange.endDate],
  );

  const fyPnl = useMemo(
    () => computeProfitAndLoss(items, vouchers, fyRange.startDate, fyRange.endDate),
    [items, vouchers, fyRange.startDate, fyRange.endDate],
  );

  const fyStock = useMemo(
    () => computeFyStockSummary(items, vouchers, voucherLines, selectedFy),
    [items, vouchers, voucherLines, selectedFy],
  );

  const bs = useMemo(
    () => computeBalanceSheet(company, items, parties, vouchers, fyRange.endDate),
    [company, items, parties, vouchers, fyRange.endDate],
  );

  const fyTaxBreakdown = useMemo(() => {
    let salesGst = 0;
    let purchaseGst = 0;
    for (const v of fyVouchers) {
      const gst = round2(v.cgstAmount + v.sgstAmount + v.igstAmount);
      if (v.voucherType === 'sales') {
        salesGst = round2(salesGst + gst);
      } else if (v.voucherType === 'purchase') {
        purchaseGst = round2(purchaseGst + gst);
      }
    }
    return { salesGst, purchaseGst };
  }, [fyVouchers]);

  const lowStockItems = useMemo(
    () => items.filter((it) => it.currentStock <= it.reorderLevel).slice(0, 6),
    [items],
  );

  const recentVouchers = useMemo(
    () =>
      vouchers
        .filter((v) => v.date >= fyRange.startDate && v.date <= fyRange.endDate)
        .slice(0, 8),
    [vouchers, fyRange.startDate, fyRange.endDate],
  );

  // Build daily/date-grouped cashflow series for selected FY
  const cashflowSeries = useMemo(() => {
    const byDate = new Map<string, { sales: number; purchasesAndExp: number }>();
    for (const v of fyVouchers) {
      const key = v.date; // YYYY-MM-DD
      const prev = byDate.get(key) || { sales: 0, purchasesAndExp: 0 };
      if (v.voucherType === 'sales') {
        prev.sales = round2(prev.sales + v.totalAmount);
      } else if (v.voucherType === 'purchase' || v.voucherType === 'expense') {
        prev.purchasesAndExp = round2(prev.purchasesAndExp + v.totalAmount);
      }
      byDate.set(key, prev);
    }
    return Array.from(byDate.entries())
      .sort((a, b) => (a[0] > b[0] ? 1 : -1))
      .slice(-8)
      .map(([isoDate, vals]) => ({
        label: isoDate.length === 10 ? `${isoDate.slice(8, 10)}-${isoDate.slice(5, 7)}` : isoDate,
        ...vals,
      }));
  }, [fyVouchers]);

  const topStockBars = useMemo(() => {
    return [...items]
      .map((it) => ({
        label: it.name,
        sublabel: `${formatNumber(it.currentStock)} ${it.unit}`,
        value: round2(Math.max(0, it.currentStock) * it.purchasePrice),
        tone: (it.currentStock <= it.reorderLevel ? 'amber' : 'blue') as 'amber' | 'blue',
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
  }, [items]);

  const pnlBreakdownBars = useMemo(
    () => [
      {
        label: 'Net Sale Revenue',
        sublabel: `FY ${fyRange.fy} · Excl. GST`,
        value: fyPnl.salesRevenue,
        tone: 'blue' as const,
      },
      {
        label: 'Net Purchase',
        sublabel: `FY ${fyRange.fy} · Excl. GST`,
        value: fyPnl.purchasesTotal,
        tone: 'slate' as const,
      },
      {
        label: 'Operating Expenses',
        sublabel: 'Indirect Costs',
        value: fyPnl.totalIndirectExpenses,
        tone: 'amber' as const,
      },
      {
        label: 'Net Profit / (Loss)',
        sublabel: `${fyPnl.netMarginPct}% margin`,
        value: fyPnl.netProfit,
        tone: (fyPnl.netProfit >= 0 ? 'emerald' : 'red') as 'emerald' | 'red',
      },
    ],
    [fyPnl, fyRange.fy],
  );

  const handleLoadSampleData = async () => {
    setSeeding(true);
    try {
      await seedSampleBusinessData(company, uid);
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Financial Year Filter Header */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Financial Overview · FY {fyRange.fy}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            Period {formatDateDMY(fyRange.startDate)} to {formatDateDMY(fyRange.endDate)} · Opening
            stock brought forward from FY {fyStock.prevFy}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <label
            htmlFor="overview-fy-select"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap"
          >
            <Calendar className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
            Financial Year
          </label>
          <select
            id="overview-fy-select"
            value={selectedFy}
            onChange={(e) => setSelectedFy(e.target.value)}
            className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-lg hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums"
          >
            {availableFys.map((fy) => (
              <option key={fy} value={fy}>
                FY {fy}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Empty Workspace Quick-Start Prompt */}
      {items.length === 0 && vouchers.length === 0 && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Your company ledger is ready
            </h2>
            <p className="text-xs text-slate-600 max-w-xl">
              Start by adding your inventory SKUs and first invoice, or load a sample IT hardware
              dataset to explore Profit &amp; Loss, Balance Sheet, and GSTR-1 / GSTR-3B immediately.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={seeding}
              onClick={handleLoadSampleData}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5" />
              {seeding ? 'Loading Sample Data...' : 'Load Sample Dataset'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800"
            >
              <Plus className="w-3.5 h-3.5" />
              Add First Product
            </button>
          </div>
        </motion.div>
      )}

      {/* Animated KPI Strip (Selected FY) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            title: 'Net Sale Revenue',
            value: fyPnl.salesRevenue,
            sub: `${fyPnl.invoiceCount} posted invoices · Excl. GST`,
            tone: 'text-blue-700',
            surface: 'from-blue-50/90 via-white/90 to-white/90 border-blue-200/70',
          },
          {
            title: 'Net Purchase',
            value: fyPnl.purchasesTotal,
            sub: `${fyPnl.purchaseCount} purchase bills · Excl. GST`,
            tone: 'text-slate-900',
            surface: 'from-slate-50/90 via-white/90 to-white/90 border-slate-200/80',
          },
          {
            title: 'Closing Stock Valuation',
            value: fyStock.closingStockValue,
            sub: `Opening (FY ${fyStock.prevFy}): ${formatINR(fyStock.openingStockValue)}`,
            tone: 'text-amber-700',
            surface: 'from-amber-50/90 via-white/90 to-white/90 border-amber-200/70',
          },
          {
            title: 'Net Profit / (Loss)',
            value: fyPnl.netProfit,
            sub: `Gross Profit ${formatINR(fyPnl.grossProfit)} (${fyPnl.grossMarginPct}%)`,
            tone: fyPnl.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700',
            surface:
              fyPnl.netProfit >= 0
                ? 'from-emerald-50/90 via-white/90 to-white/90 border-emerald-200/70'
                : 'from-red-50/90 via-white/90 to-white/90 border-red-200/70',
          },
        ].map((kpi, idx) => (
          <motion.div
            key={kpi.title}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: idx * 0.04, ease: [0.16, 1, 0.3, 1] }}
            className={`bg-gradient-to-br ${kpi.surface} backdrop-blur-md border rounded-xl p-4 shadow-xs hover:shadow-sm transition-all`}
          >
            <div className="text-xs font-medium text-slate-600">{kpi.title}</div>
            <div className={`text-xl sm:text-2xl font-bold mt-1 ${kpi.tone}`}>
              <AnimatedCounter value={kpi.value} />
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">{kpi.sub}</div>
          </motion.div>
        ))}
      </div>

      {/* Selected Financial Year Revenue, Purchase & Stock Report */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              FY {fyRange.fy} Sales, Purchase &amp; Stock Summary Report
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {formatDateDMY(fyRange.startDate)} to {formatDateDMY(fyRange.endDate)} · Opening stock
              carried forward from FY {fyStock.prevFy} closing balance
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            Open P&amp;L &amp; Balance Sheet
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-slate-500">Net Sale Revenue (Excl. GST)</div>
            <div className="text-lg font-bold font-mono tabular-nums text-blue-700">
              {formatINR(fyPnl.salesRevenue)}
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {fyPnl.invoiceCount} {fyPnl.invoiceCount === 1 ? 'invoice' : 'invoices'} · GST{' '}
              {formatINR(fyTaxBreakdown.salesGst)}
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-slate-500">Net Purchase (Excl. GST)</div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatINR(fyPnl.purchasesTotal)}
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {fyPnl.purchaseCount} {fyPnl.purchaseCount === 1 ? 'bill' : 'bills'} · ITC GST{' '}
              {formatINR(fyTaxBreakdown.purchaseGst)}
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-slate-500">
              Opening Stock (from FY {fyStock.prevFy})
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
              {formatINR(fyStock.openingStockValue)}
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {formatNumber(fyStock.openingStockQty)} units carried forward across{' '}
              {fyStock.skuCount} SKUs
            </div>
          </div>

          <div className="p-5 space-y-1">
            <div className="text-xs font-medium text-slate-500">
              Closing Stock (As on {formatDateDMY(fyRange.endDate)})
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-amber-700">
              {formatINR(fyStock.closingStockValue)}
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {formatNumber(fyStock.closingStockQty)} units · Net change{' '}
              <span
                className={
                  fyStock.stockValueChange >= 0
                    ? 'font-semibold text-emerald-700'
                    : 'font-semibold text-red-700'
                }
              >
                {fyStock.stockValueChange >= 0 ? '+' : ''}
                {formatINR(fyStock.stockValueChange)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Animated Analytics Row: Cashflow Activity + Valuation/Margin Bars */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white/88 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Transaction Velocity &amp; Cashflow Activity · FY {fyRange.fy}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Hover bars to inspect daily sales inflows vs purchase &amp; expense outflows.
              </p>
            </div>
          </div>
          <AnimatedCashflowChart series={cashflowSeries} />
        </div>

        <div className="lg:col-span-5 bg-white/88 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {breakdownView === 'stock'
                ? 'Top Inventory Valuation'
                : `P&L Mix · FY ${fyRange.fy}`}
            </h2>
            <AnimatedTabStrip
              layoutGroup="overview-breakdown"
              activeId={breakdownView}
              onChange={setBreakdownView}
              tabs={[
                { id: 'stock', label: 'Top Stock' },
                { id: 'pnl', label: 'P&L Mix' },
              ]}
            />
          </div>
          {breakdownView === 'stock' ? (
            topStockBars.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Add inventory SKUs to visualize stock asset distribution.
              </div>
            ) : (
              <AnimatedMetricBars items={topStockBars} />
            )
          ) : (
            <AnimatedMetricBars items={pnlBreakdownBars} />
          )}
        </div>
      </div>

      {/* Recent Vouchers + Financial & Stock Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white/88 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Accounting Vouchers · FY {fyRange.fy}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
            >
              View Full Daybook
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {recentVouchers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No transactions posted in FY {fyRange.fy}. Switch Financial Year or record a Sales
              Invoice / Purchase Bill.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5">Date</th>
                    <th className="text-left px-4 py-2.5">Voucher #</th>
                    <th className="text-left px-4 py-2.5">Type</th>
                    <th className="text-left px-4 py-2.5">Party</th>
                    <th className="text-right px-4 py-2.5">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {recentVouchers.map((v) => (
                    <tr
                      key={v.id}
                      className={`hover:bg-slate-50/70 transition-colors ${
                        v.status === 'void' ? 'opacity-50' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {formatDateDMY(v.date)}
                      </td>
                      <td className="px-4 py-2.5 font-mono font-medium text-slate-900">
                        {v.voucherNumber}
                      </td>
                      <td className="px-4 py-2.5 capitalize text-slate-700">
                        {v.voucherType.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-2.5 text-slate-800">{v.partyName}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatINR(v.totalAmount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-5">
          {/* Liquidity & Balance Sheet Snapshot */}
          <div className="bg-white/88 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Balance Sheet Snapshot · As on {formatDateDMY(fyRange.endDate)}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
              >
                Open Reports
              </button>
            </div>
            <div className="space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-600">Cash &amp; Bank Liquidity</span>
                <AnimatedCounter
                  value={bs.assets.cashInHand + bs.assets.bankBalance}
                  className="font-semibold text-slate-900"
                />
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Accounts Receivable (Debtors)</span>
                <AnimatedCounter value={bs.assets.sundryDebtors} className="text-emerald-700" />
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Accounts Payable (Creditors)</span>
                <AnimatedCounter
                  value={bs.liabilitiesAndEquity.sundryCreditors}
                  className="text-amber-700"
                />
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">
                  {bs.netGstPosition >= 0 ? 'Net GST Payable' : 'Input GST Credit (ITC)'}
                </span>
                <AnimatedCounter
                  value={Math.abs(bs.netGstPosition)}
                  className={bs.netGstPosition >= 0 ? 'text-cyan-700' : 'text-emerald-700'}
                />
              </div>
              <div className="pt-2.5 border-t border-slate-200/80 flex justify-between font-semibold">
                <span className="text-slate-900">Closing Stock (FY {fyRange.fy})</span>
                <AnimatedCounter value={fyStock.closingStockValue} className="text-slate-900" />
              </div>
            </div>
          </div>

          {/* Low Stock & Quick Shortcuts */}
          <div className="bg-white/88 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">Stock &amp; Multi-PC Status</h2>
              <button
                type="button"
                onClick={() => onNavigate('windows')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
              >
                <Laptop className="w-3.5 h-3.5" />
                {terminals.length} PC{terminals.length === 1 ? '' : 's'} Synced
              </button>
            </div>

            {lowStockItems.length === 0 ? (
              <p className="text-xs text-slate-500">
                All inventory items are above reorder thresholds.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {lowStockItems.map((it) => (
                  <div key={it.id} className="py-2 flex items-center justify-between text-xs">
                    <span className="text-slate-800 font-medium truncate pr-3">{it.name}</span>
                    <span
                      className={`font-mono tabular-nums font-semibold shrink-0 ${
                        it.currentStock <= 0 ? 'text-red-700' : 'text-amber-700'
                      }`}
                    >
                      {formatNumber(it.currentStock)} {it.unit}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('sales')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Sales Entry
              </button>
              <button
                type="button"
                onClick={() => onNavigate('purchases')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                Purchase Entry
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
