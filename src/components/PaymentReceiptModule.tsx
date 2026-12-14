import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  Plus,
  Printer,
  Search,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { Company, INDIAN_STATES, Party, PartyType, Voucher } from '../types';
import {
  computePartyBalances,
  formatDateDMY,
  formatINR,
  getTodayIso,
  round2,
} from '../utils/accounting';
import {
  bulkDeleteVouchers,
  recordExpenseOrSettlement,
  saveParty,
  voidVoucherAndReverseStock,
} from '../services/firestoreService';
import { isOfflineCompanyId } from '../services/offlineStore';
import { AnimatedTabStrip } from './AnimatedPrimitives';
import { DateInputDMY } from './DateInputDMY';

interface PaymentReceiptModuleProps {
  company: Company;
  uid: string;
  parties: Party[];
  vouchers: Voucher[];
}

function nextVoucherCode(vouchers: Voucher[], type: 'receipt' | 'payment'): string {
  const prefix = type === 'receipt' ? 'RCPT' : 'PAY';
  let maxNum = 0;
  for (const v of vouchers) {
    if (v.voucherType !== type) continue;
    const match = v.voucherNumber.match(/(\d+)$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum && n < 99999) {
        maxNum = n;
      }
    }
  }
  const fallbackCount = vouchers.filter((v) => v.voucherType === type).length;
  const next = Math.max(maxNum, fallbackCount) + 1;
  return `${prefix}-${String(next).padStart(4, '0')}`;
}

export const PaymentReceiptModule: React.FC<PaymentReceiptModuleProps> = ({
  company,
  uid,
  parties,
  vouchers,
}) => {
  const [entryType, setEntryType] = useState<'receipt' | 'payment'>('receipt');
  const [partyId, setPartyId] = useState('');
  const [voucherNumber, setVoucherNumber] = useState(() => nextVoucherCode(vouchers, 'receipt'));
  const [date, setDate] = useState(getTodayIso());
  const [paymentMode, setPaymentMode] = useState<'bank' | 'cash'>('bank');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');

  // Quick Add Party modal
  const [showQuickParty, setShowQuickParty] = useState(false);
  const [newPartyName, setNewPartyName] = useState('');
  const [newPartyType, setNewPartyType] = useState<PartyType>('customer');
  const [newPartyGstin, setNewPartyGstin] = useState('');
  const [newPartyState, setNewPartyState] = useState(company.stateCode);
  const [newPartyPhone, setNewPartyPhone] = useState('');

  // Register filters & actions
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'receipt' | 'payment' | 'void'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [printVoucher, setPrintVoucher] = useState<Voucher | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const canDeleteVouchers = isOfflineCompanyId(company.id) || company.ownerId === uid;

  const balanceMap = useMemo(
    () => computePartyBalances(parties, vouchers),
    [parties, vouchers],
  );

  const eligibleParties = useMemo(() => {
    const primary = parties.filter((p) =>
      entryType === 'receipt'
        ? p.type === 'customer' || p.type === 'both'
        : p.type === 'supplier' || p.type === 'both',
    );
    const others = parties.filter((p) => !primary.some((x) => x.id === p.id));
    return [...primary, ...others];
  }, [parties, entryType]);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === partyId) || null,
    [parties, partyId],
  );

  const selectedPartyBalance = selectedParty ? balanceMap.get(selectedParty.id) || 0 : 0;

  const openPartyVouchers = useMemo(() => {
    if (!selectedParty) return [];
    const targetType = entryType === 'receipt' ? 'sales' : 'purchase';
    return vouchers
      .filter(
        (v) =>
          v.status !== 'void' &&
          v.voucherType === targetType &&
          v.partyId === selectedParty.id &&
          round2(v.totalAmount - v.paidAmount) > 0.01,
      )
      .slice(0, 12);
  }, [vouchers, selectedParty, entryType]);

  const summary = useMemo(() => {
    let receiptsTotal = 0;
    let receiptsCount = 0;
    let paymentsTotal = 0;
    let paymentsCount = 0;
    for (const v of vouchers) {
      if (v.status === 'void') continue;
      if (v.voucherType === 'receipt') {
        receiptsTotal = round2(receiptsTotal + v.totalAmount);
        receiptsCount += 1;
      } else if (v.voucherType === 'payment') {
        paymentsTotal = round2(paymentsTotal + v.totalAmount);
        paymentsCount += 1;
      }
    }

    let totalReceivables = 0;
    let totalPayables = 0;
    for (const bal of balanceMap.values()) {
      if (bal > 0.01) totalReceivables = round2(totalReceivables + bal);
      else if (bal < -0.01) totalPayables = round2(totalPayables + Math.abs(bal));
    }

    return {
      receiptsTotal,
      receiptsCount,
      paymentsTotal,
      paymentsCount,
      totalReceivables,
      totalPayables,
    };
  }, [vouchers, balanceMap]);

  const settlementVouchers = useMemo(() => {
    return vouchers
      .filter((v) => v.voucherType === 'receipt' || v.voucherType === 'payment')
      .filter((v) => {
        if (filterType === 'receipt') return v.voucherType === 'receipt' && v.status !== 'void';
        if (filterType === 'payment') return v.voucherType === 'payment' && v.status !== 'void';
        if (filterType === 'void') return v.status === 'void';
        return true;
      })
      .filter((v) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          v.voucherNumber.toLowerCase().includes(q) ||
          v.partyName.toLowerCase().includes(q) ||
          formatDateDMY(v.date).toLowerCase().includes(q) ||
          (v.notes || '').toLowerCase().includes(q)
        );
      });
  }, [vouchers, filterType, search]);

  const selectedVisibleVouchers = useMemo(
    () => settlementVouchers.filter((v) => selectedIds.has(v.id)),
    [settlementVouchers, selectedIds],
  );

  const allVisibleSelected =
    settlementVouchers.length > 0 &&
    selectedVisibleVouchers.length === settlementVouchers.length;

  const handleModeSwitch = (nextType: 'receipt' | 'payment') => {
    setEntryType(nextType);
    setPartyId('');
    setAmount('');
    setNotes('');
    setErrorMsg('');
    setVoucherNumber(nextVoucherCode(vouchers, nextType));
  };

  const handlePartyChange = (nextPartyId: string) => {
    setPartyId(nextPartyId);
    setErrorMsg('');
    if (!nextPartyId) {
      setAmount('');
      return;
    }
    const bal = balanceMap.get(nextPartyId) || 0;
    if (entryType === 'receipt' && bal > 0.01) {
      setAmount(String(round2(bal)));
    } else if (entryType === 'payment' && bal < -0.01) {
      setAmount(String(round2(Math.abs(bal))));
    }
  };

  const handleSubmitEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setNotice('');

    if (!selectedParty) {
      setErrorMsg(
        `Please select a ${entryType === 'receipt' ? 'customer' : 'supplier'} account.`,
      );
      return;
    }
    const amt = round2(Number(amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Please enter an amount greater than 0.');
      return;
    }

    const vNum = voucherNumber.trim() || nextVoucherCode(vouchers, entryType);
    setBusy(true);
    try {
      await recordExpenseOrSettlement(company.id, uid, {
        voucherType: entryType,
        voucherNumber: vNum,
        date,
        partyId: selectedParty.id,
        partyName: selectedParty.name,
        paymentMode,
        taxableAmount: amt,
        gstRate: 0,
        supplyType: 'na',
        expenseCategory: '',
        notes:
          notes.trim() ||
          (entryType === 'receipt' ? 'Customer payment received' : 'Supplier payment made'),
      });
      setNotice(
        `Recorded ${entryType === 'receipt' ? 'Customer Receipt' : 'Supplier Payment'} ${vNum} (${formatINR(amt)}) for ${selectedParty.name}.`,
      );
      setAmount('');
      setNotes('');
      setPartyId('');
      setVoucherNumber(
        nextVoucherCode(
          [
            ...vouchers,
            {
              id: 'tmp',
              voucherType: entryType,
              voucherNumber: vNum,
              date,
              partyName: selectedParty.name,
              supplyType: 'na',
              paymentMode,
              paidAmount: amt,
              taxableAmount: amt,
              cgstAmount: 0,
              sgstAmount: 0,
              igstAmount: 0,
              totalAmount: amt,
              cogsAmount: 0,
              status: 'paid',
              createdBy: uid,
            },
          ],
          entryType,
        ),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveQuickParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPartyName.trim()) return;
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === newPartyState) || INDIAN_STATES[0];
      const createdId = await saveParty(company.id, uid, {
        name: newPartyName,
        type: newPartyType,
        gstin: newPartyGstin,
        stateCode: st.code,
        stateName: st.name,
        phone: newPartyPhone,
        email: '',
        address: '',
        openingBalance: 0,
      });
      setPartyId(createdId);
      setNewPartyName('');
      setNewPartyGstin('');
      setNewPartyPhone('');
      setShowQuickParty(false);
    } finally {
      setBusy(false);
    }
  };

  const handleVoid = async (v: Voucher) => {
    setBusy(true);
    setErrorMsg('');
    try {
      await voidVoucherAndReverseStock(company.id, v, [], []);
      setNotice(
        `Voided ${v.voucherType === 'receipt' ? 'receipt' : 'payment'} ${v.voucherNumber}. Party and cash/bank balances updated.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to void voucher.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedVisibleVouchers.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await bulkDeleteVouchers(company.id, selectedVisibleVouchers, []);
      setSelectedIds(new Set());
      setShowBulkDeleteConfirm(false);
      setNotice(
        `Deleted ${res.deletedVouchers} payment/receipt entr${res.deletedVouchers === 1 ? 'y' : 'ies'}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete selected entries.');
      setShowBulkDeleteConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const v of settlementVouchers) next.delete(v.id);
      } else {
        for (const v of settlementVouchers) next.add(v.id);
      }
      return next;
    });
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Customer Receipts (Money In)</div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-700">
            {formatINR(summary.receiptsTotal)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {summary.receiptsCount} receipt voucher{summary.receiptsCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Supplier Payments (Money Out)</div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900">
            {formatINR(summary.paymentsTotal)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {summary.paymentsCount} payment voucher{summary.paymentsCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Outstanding Receivables</div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-blue-700">
            {formatINR(summary.totalReceivables)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Due from customers</div>
        </div>

        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-4">
          <div className="text-xs font-medium text-slate-500">Outstanding Payables</div>
          <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-amber-700">
            {formatINR(summary.totalPayables)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Due to suppliers</div>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button
            type="button"
            onClick={() => setNotice('')}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Payment & Receipt Entry Form Card */}
      <form
        onSubmit={handleSubmitEntry}
        className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {entryType === 'receipt'
                ? 'Record Customer Receipt (Payment Received)'
                : 'Record Supplier Payment (Payment Made)'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {entryType === 'receipt'
                ? 'Reduces customer receivable balance and credits Cash in Hand or Bank Account.'
                : 'Reduces supplier payable balance and debits Cash in Hand or Bank Account.'}
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100/80 p-1">
            <button
              type="button"
              onClick={() => handleModeSwitch('receipt')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                entryType === 'receipt'
                  ? 'bg-emerald-600 text-white shadow-2xs'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              <ArrowDownLeft className="w-3.5 h-3.5" />
              Customer Receipt
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('payment')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                entryType === 'payment'
                  ? 'bg-blue-700 text-white shadow-2xs'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
              Supplier Payment
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {errorMsg && (
            <div className="p-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
            <div className="lg:col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-700">
                  {entryType === 'receipt' ? 'Customer Account *' : 'Supplier Account *'}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setNewPartyType(entryType === 'receipt' ? 'customer' : 'supplier');
                    setShowQuickParty(true);
                  }}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  + New {entryType === 'receipt' ? 'Customer' : 'Supplier'}
                </button>
              </div>
              <select
                required
                value={partyId}
                onChange={(e) => handlePartyChange(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">
                  Select {entryType === 'receipt' ? 'customer' : 'supplier'}...
                </option>
                {eligibleParties.map((p) => {
                  const bal = balanceMap.get(p.id) || 0;
                  const tag =
                    bal > 0.01
                      ? ` · Recv ${formatINR(bal)}`
                      : bal < -0.01
                        ? ` · Pay ${formatINR(Math.abs(bal))}`
                        : '';
                  return (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.type}){tag}
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Voucher # *</label>
              <input
                type="text"
                required
                maxLength={40}
                value={voucherNumber}
                onChange={(e) => setVoucherNumber(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Date (DD-MM-YYYY) *
              </label>
              <DateInputDMY required value={date} onChange={setDate} />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {entryType === 'receipt' ? 'Received In *' : 'Paid From *'}
              </label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as 'bank' | 'cash')}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="bank">Bank / UPI / NEFT</option>
                <option value="cash">Cash in Hand</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-slate-700">Amount (₹) *</label>
                {selectedParty &&
                  ((entryType === 'receipt' && selectedPartyBalance > 0.01) ||
                    (entryType === 'payment' && selectedPartyBalance < -0.01)) && (
                    <button
                      type="button"
                      onClick={() =>
                        setAmount(String(round2(Math.abs(selectedPartyBalance))))
                      }
                      className="text-[11px] font-medium text-blue-700 hover:underline"
                    >
                      Fill Due
                    </button>
                  )}
              </div>
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          {selectedParty && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="text-slate-700">
                  <span className="font-semibold text-slate-900">{selectedParty.name}</span>
                  {selectedParty.gstin && (
                    <span className="font-mono text-slate-500 ml-2">{selectedParty.gstin}</span>
                  )}
                </div>
                <div className="font-mono tabular-nums font-semibold">
                  {selectedPartyBalance > 0.01 ? (
                    <span className="text-emerald-700">
                      Net Receivable: {formatINR(selectedPartyBalance)}
                    </span>
                  ) : selectedPartyBalance < -0.01 ? (
                    <span className="text-amber-700">
                      Net Payable: {formatINR(Math.abs(selectedPartyBalance))}
                    </span>
                  ) : (
                    <span className="text-slate-500">Account Settled (₹0.00)</span>
                  )}
                </div>
              </div>

              {openPartyVouchers.length > 0 && (
                <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-600">
                    Open Credit {entryType === 'receipt' ? 'Invoices' : 'Bills'} (click to
                    auto-fill amount &amp; reference):
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {openPartyVouchers.map((ov) => {
                      const due = round2(ov.totalAmount - ov.paidAmount);
                      return (
                        <button
                          key={ov.id}
                          type="button"
                          onClick={() => {
                            setAmount(String(due));
                            setNotes(
                              `Against ${ov.voucherNumber} (${formatDateDMY(ov.date)})`,
                            );
                          }}
                          className="inline-flex items-center gap-2 px-2.5 py-1 text-[11px] bg-white border border-slate-300 rounded hover:border-blue-400 hover:bg-blue-50/50 text-slate-700"
                        >
                          <span className="font-mono font-semibold text-slate-900">
                            {ov.voucherNumber}
                          </span>
                          <span className="text-slate-500">{formatDateDMY(ov.date)}</span>
                          <span className="font-mono tabular-nums font-medium text-blue-700">
                            Due {formatINR(due)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[260px]">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reference / Narration
              </label>
              <input
                type="text"
                maxLength={500}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="UTR / Cheque # / UPI Ref / Against Invoice or Bill #..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className={`inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white rounded-lg shadow-xs disabled:opacity-50 whitespace-nowrap shrink-0 ${
                entryType === 'receipt'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-blue-700 hover:bg-blue-800'
              }`}
            >
              <Plus className="w-4 h-4" />
              {busy
                ? 'Saving...'
                : entryType === 'receipt'
                  ? 'Post Customer Receipt'
                  : 'Post Supplier Payment'}
            </button>
          </div>
        </div>
      </form>

      {/* Register Toolbar & Table */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Payment &amp; Receipt Register · {settlementVouchers.length} entries
            </h2>
            {canDeleteVouchers && selectedVisibleVouchers.length > 0 && (
              <div className="inline-flex items-center gap-2 pl-2 border-l border-slate-200">
                <span className="text-xs font-medium text-slate-700">
                  {selectedVisibleVouchers.length} selected
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelectedIds(new Set())}
                  className="text-xs text-slate-500 hover:text-slate-800"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setShowBulkDeleteConfirm(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-white bg-red-600 rounded hover:bg-red-700 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Selected ({selectedVisibleVouchers.length})
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:w-60">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search voucher #, party, date..."
                className="pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-full focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <AnimatedTabStrip
              layoutGroup="payment-receipt-filter"
              activeId={filterType}
              onChange={setFilterType}
              tabs={[
                { id: 'all', label: 'All Entries' },
                { id: 'receipt', label: 'Customer Receipts' },
                { id: 'payment', label: 'Supplier Payments' },
                { id: 'void', label: 'Voided' },
              ]}
            />
          </div>
        </div>

        {settlementVouchers.length === 0 ? (
          <div className="p-12 text-center space-y-2.5">
            <Wallet className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-900">
              No payment or receipt vouchers found
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Use the form above to record customer receipts or supplier payments in Cash or Bank
              mode. Balances update across party accounts and your Balance Sheet automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-auto max-h-[540px]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-xs text-slate-600 shadow-[inset_0_-1px_0_rgb(226,232,240)]">
                <tr>
                  {canDeleteVouchers && (
                    <th className="w-10 px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        title="Select or deselect all visible entries"
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="text-left font-medium px-4 py-3">Voucher #</th>
                  <th className="text-left font-medium px-4 py-3">Date</th>
                  <th className="text-left font-medium px-4 py-3">Type</th>
                  <th className="text-left font-medium px-4 py-3">Party Account</th>
                  <th className="text-left font-medium px-4 py-3">Mode</th>
                  <th className="text-left font-medium px-4 py-3">Reference / Notes</th>
                  <th className="text-right font-medium px-4 py-3">Amount</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-right font-medium px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {settlementVouchers.map((v) => {
                  const isReceipt = v.voucherType === 'receipt';
                  const isSelected = selectedIds.has(v.id);
                  return (
                    <tr
                      key={v.id}
                      className={
                        isSelected
                          ? 'bg-blue-50/50 hover:bg-blue-50/70'
                          : 'hover:bg-slate-50/70'
                      }
                    >
                      {canDeleteVouchers && (
                        <td className="px-3 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOne(v.id)}
                            aria-label={`Select voucher ${v.voucherNumber}`}
                            className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                        {v.voucherNumber}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateDMY(v.date)}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                        {isReceipt ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <ArrowDownLeft className="w-3.5 h-3.5" />
                            Customer Receipt
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-blue-700">
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            Supplier Payment
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">{v.partyName}</td>
                      <td className="px-4 py-3 text-xs uppercase font-mono text-slate-600 whitespace-nowrap">
                        {v.paymentMode}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 max-w-[260px] truncate">
                        {v.notes || '—'}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          v.status === 'void'
                            ? 'text-slate-400 line-through'
                            : isReceipt
                              ? 'text-emerald-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {formatINR(v.totalAmount)}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                        {v.status === 'void' ? (
                          <span className="text-red-700">Voided</span>
                        ) : (
                          <span className="text-emerald-700">Posted</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => setPrintVoucher(v)}
                          title="Print Voucher"
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Print
                        </button>
                        {v.status !== 'void' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleVoid(v)}
                            title="Void Voucher & Reverse Balance"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded hover:bg-red-50 disabled:opacity-50"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            Void
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick Add Customer / Supplier Modal */}
      {showQuickParty && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveQuickParty}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Quick Add {newPartyType === 'customer' ? 'Customer' : 'Supplier'}
              </h3>
              <button
                type="button"
                onClick={() => setShowQuickParty(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Party Name *</label>
              <input
                type="text"
                required
                value={newPartyName}
                onChange={(e) => setNewPartyName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Type</label>
                <select
                  value={newPartyType}
                  onChange={(e) => setNewPartyType(e.target.value as PartyType)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="customer">Customer</option>
                  <option value="supplier">Supplier</option>
                  <option value="both">Both</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State *</label>
                <select
                  value={newPartyState}
                  onChange={(e) => setNewPartyState(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {INDIAN_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                <input
                  type="text"
                  maxLength={15}
                  value={newPartyGstin}
                  onChange={(e) => setNewPartyGstin(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={newPartyPhone}
                  onChange={(e) => setNewPartyPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowQuickParty(false)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Save Party
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {showBulkDeleteConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Delete {selectedVisibleVouchers.length} Payment / Receipt Entr
                  {selectedVisibleVouchers.length === 1 ? 'y' : 'ies'}?
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  This permanently removes the selected entries and updates party, cash, and bank
                  balances. This cannot be undone.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowBulkDeleteConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Selected entries</span>
                <span className="font-mono font-semibold text-slate-900">
                  {selectedVisibleVouchers.length}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Combined value</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatINR(selectedVisibleVouchers.reduce((s, v) => s + v.totalAmount, 0))}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowBulkDeleteConfirm(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleBulkDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {busy
                  ? 'Deleting...'
                  : `Permanently Delete (${selectedVisibleVouchers.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Receipt / Payment Voucher Modal */}
      {printVoucher && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-lg max-w-xl w-full overflow-hidden">
            <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between no-print">
              <span className="text-xs font-semibold text-slate-700">
                {printVoucher.voucherType === 'receipt' ? 'Receipt Voucher' : 'Payment Voucher'} ·{' '}
                {printVoucher.voucherNumber}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-700 text-white rounded hover:bg-blue-800"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <button
                  type="button"
                  onClick={() => setPrintVoucher(null)}
                  className="p-1 text-slate-500 hover:text-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-8 space-y-5 text-xs">
              <div className="flex justify-between items-start border-b border-slate-300 pb-4">
                <div>
                  <div className="text-lg font-bold text-slate-900">{company.name}</div>
                  {company.gstin && (
                    <div className="font-mono text-slate-700 mt-0.5">GSTIN: {company.gstin}</div>
                  )}
                  <div className="text-slate-600 mt-0.5">
                    {company.address || `${company.stateName} (${company.stateCode})`}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold uppercase tracking-wider text-blue-800">
                    {printVoucher.voucherType === 'receipt' ? 'Receipt Voucher' : 'Payment Voucher'}
                  </div>
                  <div className="font-mono font-semibold text-slate-900 mt-1">
                    # {printVoucher.voucherNumber}
                  </div>
                  <div className="text-slate-600">Date: {formatDateDMY(printVoucher.date)}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-slate-50 p-4 rounded border border-slate-200">
                <div>
                  <div className="text-[11px] uppercase text-slate-500 font-semibold">
                    {printVoucher.voucherType === 'receipt' ? 'Received From' : 'Paid To'}
                  </div>
                  <div className="text-sm font-semibold text-slate-900 mt-1">
                    {printVoucher.partyName}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] uppercase text-slate-500 font-semibold">
                    Payment Mode
                  </div>
                  <div className="text-sm font-mono uppercase font-semibold text-slate-900 mt-1">
                    {printVoucher.paymentMode === 'bank' ? 'Bank / UPI / NEFT' : 'Cash'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-y border-slate-300 py-4">
                <div>
                  <div className="text-slate-500">Particulars / Reference</div>
                  <div className="text-sm text-slate-900 font-medium mt-0.5">
                    {printVoucher.notes || 'On account settlement'}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-slate-500">Amount</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                    {formatINR(printVoucher.totalAmount)}
                  </div>
                </div>
              </div>

              <div className="pt-4 flex justify-between text-[11px] text-slate-500">
                <span>Status: {printVoucher.status === 'void' ? 'VOIDED' : 'POSTED'}</span>
                <span>Authorised Signatory</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
