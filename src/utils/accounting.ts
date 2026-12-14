import { Company, InventoryItem, Party, Voucher, VoucherLine } from '../types';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatINR(amount: number): string {
  const isNeg = amount < 0;
  const abs = Math.abs(round2(amount));
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(abs);
  return `${isNeg ? '-' : ''}₹${formatted}`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(round2(n));
}

export function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateDMY(value?: string | null): string {
  const s = (value || '').trim();
  if (!s) return '';
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return `${iso[3]}-${iso[2]}-${iso[1]}`;
  }
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) {
    return `${dmy[1]}-${dmy[2]}-${dmy[3]}`;
  }
  return s;
}

export function formatDateTimeDMY(value: unknown): string {
  if (!value) return 'Active';
  let dt: Date | null = null;
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    dt = (value as { toDate: () => Date }).toDate();
  } else if (typeof value === 'string' || typeof value === 'number') {
    dt = new Date(value);
  }
  if (!dt || Number.isNaN(dt.getTime())) return 'Active';
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  return `${dd}-${mm}-${yyyy} ${hh}:${min}`;
}

export function isImportedVoucher(v: Pick<Voucher, 'id' | 'notes'>): boolean {
  const notes = (v.notes || '').toLowerCase();
  return (
    v.id.startsWith('IMP_') ||
    notes.includes('bulk imported') ||
    notes.includes('bulk stock purchase')
  );
}

export interface ProfitAndLossReport {
  salesRevenue: number;
  openingStockValue: number;
  purchasesTotal: number;
  closingStockValue: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  expensesByCategory: { category: string; amount: number }[];
  totalIndirectExpenses: number;
  netProfit: number;
  netMarginPct: number;
  invoiceCount: number;
  purchaseCount: number;
}

export function computeProfitAndLoss(
  items: InventoryItem[],
  vouchers: Voucher[],
  startDate?: string,
  endDate?: string,
): ProfitAndLossReport {
  const inRange = (d: string) => {
    if (startDate && d < startDate) return false;
    if (endDate && d > endDate) return false;
    return true;
  };

  const activeVouchers = vouchers.filter((v) => v.status !== 'void' && inRange(v.date));

  let salesRevenue = 0;
  let purchasesTotal = 0;
  let cogsFromSales = 0;
  let stockLossOrGain = 0;
  let invoiceCount = 0;
  let purchaseCount = 0;
  const expenseMap = new Map<string, number>();

  for (const v of activeVouchers) {
    const extraAmt = v.extraChargeAmount || 0;
    const extraMode = v.extraChargeMode || 'cash';
    if (v.voucherType === 'sales') {
      salesRevenue += v.taxableAmount;
      if (extraAmt > 0) {
        if (extraMode === 'bill') {
          salesRevenue += extraAmt;
        } else {
          const cat = v.extraChargeLabel?.trim() || 'Freight & Loading (Sales)';
          expenseMap.set(cat, round2((expenseMap.get(cat) || 0) + extraAmt));
        }
      }
      cogsFromSales += v.cogsAmount || 0;
      invoiceCount += 1;
    } else if (v.voucherType === 'purchase') {
      purchasesTotal += v.taxableAmount;
      if (extraAmt > 0) {
        const cat = v.extraChargeLabel?.trim() || 'Freight & Loading (Purchase)';
        expenseMap.set(cat, round2((expenseMap.get(cat) || 0) + extraAmt));
      }
      purchaseCount += 1;
    } else if (v.voucherType === 'expense') {
      const cat = v.expenseCategory?.trim() || 'General Operating Expense';
      expenseMap.set(cat, round2((expenseMap.get(cat) || 0) + v.taxableAmount));
    } else if (v.voucherType === 'stock_adjustment') {
      // Positive cogsAmount = shrinkage/damage expense; negative = surplus gain
      stockLossOrGain += v.cogsAmount || 0;
    }
  }

  const openingStockValue = round2(
    items.reduce((acc, it) => acc + it.openingStock * it.purchasePrice, 0),
  );
  const closingStockValue = round2(
    items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.purchasePrice, 0),
  );

  const expensesByCategory = Array.from(expenseMap.entries())
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);

  if (Math.abs(stockLossOrGain) > 0.009) {
    expensesByCategory.push({
      category: stockLossOrGain > 0 ? 'Inventory Shrinkage & Write-offs' : 'Inventory Audit Gain',
      amount: round2(stockLossOrGain),
    });
  }

  const totalIndirectExpenses = round2(
    expensesByCategory.reduce((acc, e) => acc + e.amount, 0),
  );

  salesRevenue = round2(salesRevenue);
  purchasesTotal = round2(purchasesTotal);
  const cogs = round2(cogsFromSales);
  const grossProfit = round2(salesRevenue - cogs);
  const grossMarginPct = salesRevenue > 0 ? round2((grossProfit / salesRevenue) * 100) : 0;
  const netProfit = round2(grossProfit - totalIndirectExpenses);
  const netMarginPct = salesRevenue > 0 ? round2((netProfit / salesRevenue) * 100) : 0;

  return {
    salesRevenue,
    openingStockValue,
    purchasesTotal,
    closingStockValue,
    cogs,
    grossProfit,
    grossMarginPct,
    expensesByCategory,
    totalIndirectExpenses,
    netProfit,
    netMarginPct,
    invoiceCount,
    purchaseCount,
  };
}

export interface BalanceSheetReport {
  assets: {
    closingStock: number;
    sundryDebtors: number;
    cashInHand: number;
    bankBalance: number;
    inputGstCredit: number;
    totalAssets: number;
  };
  liabilitiesAndEquity: {
    openingCapital: number;
    retainedProfit: number;
    sundryCreditors: number;
    outputGstPayable: number;
    totalLiabilitiesAndEquity: number;
  };
  netGstPosition: number; // +ve = Payable, -ve = ITC Credit
  difference: number;
}

export function computePartyBalances(parties: Party[], vouchers: Voucher[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of parties) {
    map.set(p.id, p.openingBalance || 0);
  }
  for (const v of vouchers) {
    if (v.status === 'void' || !v.partyId) continue;
    const prev = map.get(v.partyId) || 0;
    if (v.voucherType === 'sales') {
      // Unpaid sales increase customer receivable (+ve)
      const unpaid = round2(v.totalAmount - v.paidAmount);
      map.set(v.partyId, round2(prev + unpaid));
    } else if (v.voucherType === 'purchase') {
      // Unpaid purchases increase supplier payable (-ve)
      const unpaid = round2(v.totalAmount - v.paidAmount);
      map.set(v.partyId, round2(prev - unpaid));
    } else if (v.voucherType === 'receipt') {
      // Receipt from customer reduces receivable
      map.set(v.partyId, round2(prev - v.totalAmount));
    } else if (v.voucherType === 'payment') {
      // Payment to supplier reduces payable (increases towards 0)
      map.set(v.partyId, round2(prev + v.totalAmount));
    }
  }
  return map;
}

export function computeBalanceSheet(
  company: Company,
  items: InventoryItem[],
  parties: Party[],
  vouchers: Voucher[],
  asOfDate?: string,
): BalanceSheetReport {
  const filteredVouchers = vouchers.filter(
    (v) => v.status !== 'void' && (!asOfDate || v.date <= asOfDate),
  );

  let cashInHand = company.openingCash || 0;
  let bankBalance = company.openingBank || 0;
  let outputGst = 0;
  let inputGst = 0;
  let rcmGstPayable = 0;

  let salesTaxable = 0;
  let cogsTotal = 0;
  let expenseTaxable = 0;
  let stockAdjLoss = 0;

  // Track receivables and payables mathematically from vouchers + party openings
  let sundryDebtors = parties
    .filter((p) => p.openingBalance > 0)
    .reduce((acc, p) => acc + p.openingBalance, 0);
  let sundryCreditors = parties
    .filter((p) => p.openingBalance < 0)
    .reduce((acc, p) => acc + Math.abs(p.openingBalance), 0);

  for (const v of filteredVouchers) {
    const gst = round2(v.cgstAmount + v.sgstAmount + v.igstAmount);
    const rcmGst = round2((v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0));
    const extraAmt = v.extraChargeAmount || 0;
    const extraMode = v.extraChargeMode || 'cash';

    if (rcmGst > 0) {
      rcmGstPayable = round2(rcmGstPayable + rcmGst);
      inputGst = round2(inputGst + rcmGst);
    }

    if (v.voucherType === 'sales') {
      salesTaxable += v.taxableAmount;
      if (extraAmt > 0) {
        if (extraMode === 'bill') {
          salesTaxable += extraAmt;
        } else {
          expenseTaxable += extraAmt;
          if (extraMode === 'cash') cashInHand -= extraAmt;
          else if (extraMode === 'bank') bankBalance -= extraAmt;
        }
      }
      cogsTotal += v.cogsAmount || 0;
      outputGst += gst;
      if (v.paymentMode === 'cash') cashInHand += v.paidAmount;
      else if (v.paymentMode === 'bank') bankBalance += v.paidAmount;
      sundryDebtors += round2(v.totalAmount - v.paidAmount);
    } else if (v.voucherType === 'purchase') {
      if (extraAmt > 0) {
        expenseTaxable += extraAmt;
        if (extraMode === 'cash') cashInHand -= extraAmt;
        else if (extraMode === 'bank') bankBalance -= extraAmt;
      }
      inputGst += gst;
      if (v.paymentMode === 'cash') cashInHand -= v.paidAmount;
      else if (v.paymentMode === 'bank') bankBalance -= v.paidAmount;
      sundryCreditors += round2(v.totalAmount - v.paidAmount);
    } else if (v.voucherType === 'expense') {
      expenseTaxable += v.taxableAmount;
      inputGst += gst;
      if (v.paymentMode === 'cash') cashInHand -= v.paidAmount;
      else if (v.paymentMode === 'bank') bankBalance -= v.paidAmount;
      sundryCreditors += round2(v.totalAmount - v.paidAmount);
    } else if (v.voucherType === 'receipt') {
      if (v.paymentMode === 'cash') cashInHand += v.totalAmount;
      else if (v.paymentMode === 'bank') bankBalance += v.totalAmount;
      sundryDebtors -= v.totalAmount;
    } else if (v.voucherType === 'payment') {
      if (v.paymentMode === 'cash') cashInHand -= v.totalAmount;
      else if (v.paymentMode === 'bank') bankBalance -= v.totalAmount;
      sundryCreditors -= v.totalAmount;
    } else if (v.voucherType === 'stock_adjustment') {
      stockAdjLoss += v.cogsAmount || 0;
    }
  }

  // Closing stock derived from current stock value (or opening + purchases - cogs - adj)
  const closingStock = round2(
    items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.purchasePrice, 0),
  );

  // Derive opening capital so initial opening stock + cash + bank + net party openings balance exactly if user kept default,
  // OR compute using company.openingCapital + opening stock delta
  const openingStockVal = round2(
    items.reduce((acc, it) => acc + it.openingStock * it.purchasePrice, 0),
  );
  const openingNetParty = round2(
    parties.reduce((acc, p) => acc + (p.openingBalance || 0), 0),
  );
  const effectiveOpeningCapital =
    company.openingCapital && company.openingCapital !== 0
      ? company.openingCapital
      : round2((company.openingCash || 0) + (company.openingBank || 0) + openingStockVal + openingNetParty);

  const retainedProfit = round2(salesTaxable - cogsTotal - expenseTaxable - stockAdjLoss);
  const netForwardGst = round2(outputGst - inputGst);
  const outputGstPayable = round2((netForwardGst > 0 ? netForwardGst : 0) + rcmGstPayable);
  const inputGstCredit = netForwardGst < 0 ? Math.abs(netForwardGst) : 0;
  const netGstPosition = round2(outputGstPayable - inputGstCredit);

  cashInHand = round2(cashInHand);
  bankBalance = round2(bankBalance);
  sundryDebtors = round2(sundryDebtors);
  sundryCreditors = round2(sundryCreditors);

  const totalAssets = round2(
    closingStock + sundryDebtors + cashInHand + bankBalance + inputGstCredit,
  );
  const totalLiabilitiesAndEquity = round2(
    effectiveOpeningCapital + retainedProfit + sundryCreditors + outputGstPayable,
  );
  const difference = round2(totalAssets - totalLiabilitiesAndEquity);

  return {
    assets: {
      closingStock,
      sundryDebtors,
      cashInHand,
      bankBalance,
      inputGstCredit,
      totalAssets,
    },
    liabilitiesAndEquity: {
      openingCapital: round2(effectiveOpeningCapital),
      retainedProfit,
      sundryCreditors,
      outputGstPayable,
      totalLiabilitiesAndEquity,
    },
    netGstPosition,
    difference,
  };
}

export interface GstHsnRow {
  hsnCode: string;
  description: string;
  uqc: string;
  totalQty: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
}

export interface GstReturnComputation {
  period: string;
  b2bInvoices: Voucher[];
  b2cInvoices: Voucher[];
  hsnSummary: GstHsnRow[];
  outward: {
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
  };
  rcm: {
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    billCount: number;
  };
  itc: {
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalItc: number;
    normalItc: number;
    rcmItc: number;
    billCount: number;
  };
  settlement: {
    igstPayable: number;
    cgstPayable: number;
    sgstPayable: number;
    igstItcUsed: number;
    cgstItcUsed: number;
    sgstItcUsed: number;
    rcmIgstCash: number;
    rcmCgstCash: number;
    rcmSgstCash: number;
    rcmCashPayable: number;
    netCashIgst: number;
    netCashCgst: number;
    netCashSgst: number;
    totalCashPayable: number;
    itcCarryForward: number;
  };
}

export function computeGstSummary(
  vouchers: Voucher[],
  voucherLines: VoucherLine[],
  period: string, // YYYY-MM
): GstReturnComputation {
  const periodVouchers = vouchers.filter(
    (v) => v.status !== 'void' && v.date.startsWith(period),
  );

  const sales = periodVouchers.filter((v) => v.voucherType === 'sales');
  const b2bInvoices = sales.filter((v) => (v.partyGstin || '').trim().length === 15);
  const b2cInvoices = sales.filter((v) => (v.partyGstin || '').trim().length !== 15);

  const outward = sales.reduce(
    (acc, v) => {
      const billedExtra =
        (v.extraChargeAmount || 0) > 0 && (v.extraChargeMode || 'cash') === 'bill'
          ? v.extraChargeAmount || 0
          : 0;
      return {
        taxable: round2(acc.taxable + v.taxableAmount + billedExtra),
        cgst: round2(acc.cgst + v.cgstAmount),
        sgst: round2(acc.sgst + v.sgstAmount),
        igst: round2(acc.igst + v.igstAmount),
        totalTax: round2(acc.totalTax + v.cgstAmount + v.sgstAmount + v.igstAmount),
      };
    },
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0 },
  );

  // Reverse Charge Mechanism (RCM) inward supplies (GSTR-3B 3.1(d) + 4(A)(3))
  const rcm = periodVouchers.reduce(
    (acc, v) => {
      const rcmCgst = v.rcmCgstAmount || 0;
      const rcmSgst = v.rcmSgstAmount || 0;
      const rcmIgst = v.rcmIgstAmount || 0;
      const rcmTotal = round2(rcmCgst + rcmSgst + rcmIgst);
      if (rcmTotal <= 0) return acc;

      let rcmTaxable = 0;
      if (v.voucherType === 'expense' && v.reverseCharge) {
        rcmTaxable = v.taxableAmount;
      } else if (v.voucherType === 'purchase') {
        rcmTaxable =
          (v.reverseCharge ? v.taxableAmount : 0) +
          (v.extraChargeRcm ? v.extraChargeAmount || 0 : 0);
      } else if (v.voucherType === 'sales' && v.extraChargeRcm) {
        rcmTaxable = v.extraChargeAmount || 0;
      }

      return {
        taxable: round2(acc.taxable + rcmTaxable),
        cgst: round2(acc.cgst + rcmCgst),
        sgst: round2(acc.sgst + rcmSgst),
        igst: round2(acc.igst + rcmIgst),
        totalTax: round2(acc.totalTax + rcmTotal),
        billCount: acc.billCount + 1,
      };
    },
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, billCount: 0 },
  );

  // Eligible ITC from Purchase Bills, Forward-Charge Expenses, and RCM Liabilities (4(A)(3) + 4(A)(5))
  const itcSources = periodVouchers.filter(
    (v) =>
      v.voucherType === 'purchase' ||
      v.voucherType === 'expense' ||
      (v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0) > 0,
  );
  const normalItcAgg = itcSources.reduce(
    (acc, v) => {
      const isFwdSource =
        v.voucherType === 'purchase' || (v.voucherType === 'expense' && !v.reverseCharge);
      if (!isFwdSource) return acc;

      const fwdCgst = v.cgstAmount;
      const fwdSgst = v.sgstAmount;
      const fwdIgst = v.igstAmount;
      const fwdTax = round2(fwdCgst + fwdSgst + fwdIgst);
      const billedPurchaseExtra =
        v.voucherType === 'purchase' &&
        !v.extraChargeRcm &&
        (v.extraChargeMode || 'cash') === 'bill' &&
        (v.extraChargeAmount || 0) > 0
          ? v.extraChargeAmount || 0
          : 0;
      const fwdTaxable =
        v.voucherType === 'purchase'
          ? (v.reverseCharge ? 0 : v.taxableAmount) + billedPurchaseExtra
          : v.taxableAmount;
      return {
        taxable: round2(acc.taxable + fwdTaxable),
        cgst: round2(acc.cgst + fwdCgst),
        sgst: round2(acc.sgst + fwdSgst),
        igst: round2(acc.igst + fwdIgst),
        total: round2(acc.total + fwdTax),
      };
    },
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 },
  );

  const itc = {
    taxable: round2(normalItcAgg.taxable + rcm.taxable),
    cgst: round2(normalItcAgg.cgst + rcm.cgst),
    sgst: round2(normalItcAgg.sgst + rcm.sgst),
    igst: round2(normalItcAgg.igst + rcm.igst),
    totalItc: round2(normalItcAgg.total + rcm.totalTax),
    normalItc: normalItcAgg.total,
    rcmItc: rcm.totalTax,
    billCount: itcSources.length,
  };

  // HSN Summary from sales lines in period
  const validSalesIds = new Set(sales.map((s) => s.id));
  const hsnMap = new Map<string, GstHsnRow>();
  for (const line of voucherLines) {
    if (line.voucherType !== 'sales' || !validSalesIds.has(line.voucherId)) continue;
    const key = `${line.hsnCode}::${line.unit}`;
    const existing = hsnMap.get(key) || {
      hsnCode: line.hsnCode || '9999',
      description: line.itemName,
      uqc: line.unit || 'NOS',
      totalQty: 0,
      taxableValue: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      totalTax: 0,
    };
    existing.totalQty = round2(existing.totalQty + line.qty);
    existing.taxableValue = round2(existing.taxableValue + line.taxableValue);
    existing.cgst = round2(existing.cgst + line.cgstAmount);
    existing.sgst = round2(existing.sgst + line.sgstAmount);
    existing.igst = round2(existing.igst + line.igstAmount);
    existing.totalTax = round2(
      existing.cgst + existing.sgst + existing.igst,
    );
    hsnMap.set(key, existing);
  }

  // Indian GST Rule 88A Cross-Utilization Order (on Forward Output Liability):
  // RCM liability CANNOT be paid via ITC — it is added directly to Cash Payable.
  let remIgstOut = outward.igst;
  let remCgstOut = outward.cgst;
  let remSgstOut = outward.sgst;

  let remIgstItc = itc.igst;
  let remCgstItc = itc.cgst;
  let remSgstItc = itc.sgst;

  // Step 1: IGST ITC -> IGST
  const igstOnIgst = Math.min(remIgstOut, remIgstItc);
  remIgstOut = round2(remIgstOut - igstOnIgst);
  remIgstItc = round2(remIgstItc - igstOnIgst);

  // Step 2: IGST ITC -> CGST, then SGST
  const igstOnCgst = Math.min(remCgstOut, remIgstItc);
  remCgstOut = round2(remCgstOut - igstOnCgst);
  remIgstItc = round2(remIgstItc - igstOnCgst);

  const igstOnSgst = Math.min(remSgstOut, remIgstItc);
  remSgstOut = round2(remSgstOut - igstOnSgst);
  remIgstItc = round2(remIgstItc - igstOnSgst);

  // Step 3: CGST ITC -> CGST, then IGST
  const cgstOnCgst = Math.min(remCgstOut, remCgstItc);
  remCgstOut = round2(remCgstOut - cgstOnCgst);
  remCgstItc = round2(remCgstItc - cgstOnCgst);

  const cgstOnIgst = Math.min(remIgstOut, remCgstItc);
  remIgstOut = round2(remIgstOut - cgstOnIgst);
  remCgstItc = round2(remCgstItc - cgstOnIgst);

  // Step 4: SGST ITC -> SGST, then IGST
  const sgstOnSgst = Math.min(remSgstOut, remSgstItc);
  remSgstOut = round2(remSgstOut - sgstOnSgst);
  remSgstItc = round2(remSgstItc - sgstOnSgst);

  const sgstOnIgst = Math.min(remIgstOut, remSgstItc);
  remIgstOut = round2(remIgstOut - sgstOnIgst);
  remSgstItc = round2(remSgstItc - sgstOnIgst);

  const netCashIgst = round2(remIgstOut + rcm.igst);
  const netCashCgst = round2(remCgstOut + rcm.cgst);
  const netCashSgst = round2(remSgstOut + rcm.sgst);
  const totalCashPayable = round2(netCashIgst + netCashCgst + netCashSgst);
  const itcCarryForward = round2(remIgstItc + remCgstItc + remSgstItc);

  return {
    period,
    b2bInvoices,
    b2cInvoices,
    hsnSummary: Array.from(hsnMap.values()).sort((a, b) => b.taxableValue - a.taxableValue),
    outward,
    rcm,
    itc,
    settlement: {
      igstPayable: outward.igst,
      cgstPayable: outward.cgst,
      sgstPayable: outward.sgst,
      igstItcUsed: round2(igstOnIgst + igstOnCgst + igstOnSgst),
      cgstItcUsed: round2(cgstOnCgst + cgstOnIgst),
      sgstItcUsed: round2(sgstOnSgst + sgstOnIgst),
      rcmIgstCash: rcm.igst,
      rcmCgstCash: rcm.cgst,
      rcmSgstCash: rcm.sgst,
      rcmCashPayable: rcm.totalTax,
      netCashIgst,
      netCashCgst,
      netCashSgst,
      totalCashPayable,
      itcCarryForward,
    },
  };
}

export function normalizeFinancialYear(fy?: string | null): string {
  const raw = (fy || '').trim();
  const m = raw.match(/^(\d{4})\s*[-/]\s*(\d{2,4})$/);
  if (m) {
    const startYear = Number(m[1]);
    const endShort = String((startYear + 1) % 100).padStart(2, '0');
    return `${startYear}-${endShort}`;
  }
  return getFinancialYearFromDate(getTodayIso());
}

export function getFinancialYearFromDate(isoDate?: string | null): string {
  const s = (isoDate || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const now = new Date();
  const year = m ? Number(m[1]) : now.getFullYear();
  const month = m ? Number(m[2]) : now.getMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export interface FinancialYearRange {
  fy: string;
  startYear: number;
  startDate: string;
  endDate: string;
  prevFy: string;
}

export function getFinancialYearRange(fy: string): FinancialYearRange {
  const norm = normalizeFinancialYear(fy);
  const startYear = Number(norm.slice(0, 4));
  const prevStart = startYear - 1;
  const prevFy = `${prevStart}-${String((prevStart + 1) % 100).padStart(2, '0')}`;
  return {
    fy: norm,
    startYear,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
    prevFy,
  };
}

export function getAvailableFinancialYears(
  companyFinancialYear: string | undefined,
  vouchers: Voucher[],
): string[] {
  const set = new Set<string>();
  const primary = normalizeFinancialYear(companyFinancialYear);
  const currentFy = getFinancialYearFromDate(getTodayIso());
  set.add(primary);
  set.add(currentFy);
  set.add(getFinancialYearRange(primary).prevFy);

  for (const v of vouchers) {
    if (v.status === 'void' || !v.date) continue;
    set.add(getFinancialYearFromDate(v.date));
  }

  return Array.from(set).sort((a, b) => Number(b.slice(0, 4)) - Number(a.slice(0, 4)));
}

export interface FyStockSummary {
  fy: string;
  prevFy: string;
  startDate: string;
  endDate: string;
  openingStockValue: number;
  openingStockQty: number;
  closingStockValue: number;
  closingStockQty: number;
  stockValueChange: number;
  inwardQty: number;
  outwardQty: number;
  skuCount: number;
}

export function computeFyStockSummary(
  items: InventoryItem[],
  vouchers: Voucher[],
  voucherLines: VoucherLine[],
  fy: string,
): FyStockSummary {
  const range = getFinancialYearRange(fy);
  const activeVoucherIds = new Set(
    vouchers.filter((v) => v.status !== 'void').map((v) => v.id),
  );

  const byItem = new Map<
    string,
    { allDelta: number; deltaBefore: number; deltaInFy: number; inwardInFy: number; outwardInFy: number }
  >();

  for (const ln of voucherLines) {
    if (!activeVoucherIds.has(ln.voucherId)) continue;
    const signed =
      ln.voucherType === 'sales'
        ? -ln.qty
        : ln.voucherType === 'purchase'
          ? ln.qty
          : ln.qty; // stock_adjustment stores signed qty

    const entry = byItem.get(ln.itemId) || {
      allDelta: 0,
      deltaBefore: 0,
      deltaInFy: 0,
      inwardInFy: 0,
      outwardInFy: 0,
    };

    entry.allDelta = round2(entry.allDelta + signed);
    if (ln.date < range.startDate) {
      entry.deltaBefore = round2(entry.deltaBefore + signed);
    } else if (ln.date <= range.endDate) {
      entry.deltaInFy = round2(entry.deltaInFy + signed);
      if (signed >= 0) {
        entry.inwardInFy = round2(entry.inwardInFy + signed);
      } else {
        entry.outwardInFy = round2(entry.outwardInFy + Math.abs(signed));
      }
    }

    byItem.set(ln.itemId, entry);
  }

  let openingStockValue = 0;
  let openingStockQty = 0;
  let closingStockValue = 0;
  let closingStockQty = 0;
  let inwardQty = 0;
  let outwardQty = 0;

  for (const it of items) {
    const agg = byItem.get(it.id) || {
      allDelta: 0,
      deltaBefore: 0,
      deltaInFy: 0,
      inwardInFy: 0,
      outwardInFy: 0,
    };

    // Derive base stock before all recorded vouchers so that currentStock reconciles cleanly
    // and Closing Stock of FY (N-1) equals Opening Stock of FY (N).
    const baseQty = round2(it.currentStock - agg.allDelta);
    const openQty = Math.max(0, round2(baseQty + agg.deltaBefore));
    const closeQty = Math.max(0, round2(baseQty + agg.deltaBefore + agg.deltaInFy));

    openingStockQty = round2(openingStockQty + openQty);
    closingStockQty = round2(closingStockQty + closeQty);
    openingStockValue = round2(openingStockValue + openQty * it.purchasePrice);
    closingStockValue = round2(closingStockValue + closeQty * it.purchasePrice);
    inwardQty = round2(inwardQty + agg.inwardInFy);
    outwardQty = round2(outwardQty + agg.outwardInFy);
  }

  return {
    fy: range.fy,
    prevFy: range.prevFy,
    startDate: range.startDate,
    endDate: range.endDate,
    openingStockValue,
    openingStockQty,
    closingStockValue,
    closingStockQty,
    stockValueChange: round2(closingStockValue - openingStockValue),
    inwardQty,
    outwardQty,
    skuCount: items.length,
  };
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
