import React, { useMemo, useState } from 'react';
import { Banknote, Plus, Receipt, Users, X } from 'lucide-react';
import { Company, INDIAN_STATES, Party, PartyType, SupplyType, Voucher } from '../types';
import { computePartyBalances, formatDateDMY, formatINR, getTodayIso } from '../utils/accounting';
import { recordExpenseOrSettlement, saveParty } from '../services/firestoreService';
import { AnimatedTabStrip } from './AnimatedPrimitives';
import { DateInputDMY } from './DateInputDMY';

interface PartiesExpensesModuleProps {
  company: Company;
  uid: string;
  parties: Party[];
  vouchers: Voucher[];
}

export const PartiesExpensesModule: React.FC<PartiesExpensesModuleProps> = ({
  company,
  uid,
  parties,
  vouchers,
}) => {
  const [subTab, setSubTab] = useState<'parties' | 'expenses'>('parties');
  const [showPartyModal, setShowPartyModal] = useState(false);
  const [showSettlementModal, setShowSettlementModal] = useState<{
    party: Party;
    type: 'receipt' | 'payment';
    suggestedAmount: number;
  } | null>(null);
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [busy, setBusy] = useState(false);

  // Party form
  const [name, setName] = useState('');
  const [type, setType] = useState<PartyType>('customer');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState(company.stateCode);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [openingBalance, setOpeningBalance] = useState('0');

  // Settlement form
  const [settleAmount, setSettleAmount] = useState('0');
  const [settleMode, setSettleMode] = useState<'bank' | 'cash'>('bank');
  const [settleDate, setSettleDate] = useState(getTodayIso());
  const [settleNotes, setSettleNotes] = useState('');

  // Expense form
  const [expDate, setExpDate] = useState(getTodayIso());
  const [expCategory, setExpCategory] = useState('Office Rent');
  const [expVendor, setExpVendor] = useState('');
  const [expAmount, setExpAmount] = useState('0');
  const [expGstRate, setExpGstRate] = useState('0');
  const [expSupplyType, setExpSupplyType] = useState<SupplyType>('intra');
  const [expMode, setExpMode] = useState<'bank' | 'cash'>('bank');
  const [expReverseCharge, setExpReverseCharge] = useState(false);
  const [expNotes, setExpNotes] = useState('');

  const balanceMap = useMemo(
    () => computePartyBalances(parties, vouchers),
    [parties, vouchers],
  );

  const expenseVouchers = useMemo(
    () =>
      vouchers.filter(
        (v) =>
          v.voucherType === 'expense' ||
          v.voucherType === 'receipt' ||
          v.voucherType === 'payment',
      ),
    [vouchers],
  );

  const handleSaveParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === stateCode) || INDIAN_STATES[0];
      await saveParty(company.id, uid, {
        name,
        type,
        gstin,
        stateCode: st.code,
        stateName: st.name,
        phone,
        email,
        address,
        openingBalance: Number(openingBalance) || 0,
      });
      setName('');
      setGstin('');
      setPhone('');
      setEmail('');
      setAddress('');
      setOpeningBalance('0');
      setShowPartyModal(false);
    } finally {
      setBusy(false);
    }
  };

  const handlePostSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showSettlementModal) return;
    const amt = Math.max(0, Number(settleAmount) || 0);
    if (amt <= 0) return;
    setBusy(true);
    try {
      const prefix = showSettlementModal.type === 'receipt' ? 'RCPT' : 'PAY';
      await recordExpenseOrSettlement(company.id, uid, {
        voucherType: showSettlementModal.type,
        voucherNumber: `${prefix}-${Date.now().toString().slice(-5)}`,
        date: settleDate,
        partyId: showSettlementModal.party.id,
        partyName: showSettlementModal.party.name,
        paymentMode: settleMode,
        taxableAmount: amt,
        gstRate: 0,
        supplyType: 'na',
        expenseCategory: '',
        notes: settleNotes || `Account settlement (${showSettlementModal.type})`,
      });
      setShowSettlementModal(null);
    } finally {
      setBusy(false);
    }
  };

  const handlePostExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Math.max(0, Number(expAmount) || 0);
    if (amt <= 0) return;
    setBusy(true);
    try {
      const gstRateNum = Number(expGstRate) || 0;
      await recordExpenseOrSettlement(company.id, uid, {
        voucherType: 'expense',
        voucherNumber: `EXP-${Date.now().toString().slice(-5)}`,
        date: expDate,
        partyId: '',
        partyName: expVendor.trim() || expCategory,
        paymentMode: expMode,
        taxableAmount: amt,
        gstRate: gstRateNum,
        supplyType: gstRateNum > 0 ? expSupplyType : 'na',
        expenseCategory: expCategory,
        reverseCharge: gstRateNum > 0 && expReverseCharge,
        notes: expNotes,
      });
      setExpAmount('0');
      setExpVendor('');
      setExpReverseCharge(false);
      setExpNotes('');
      setShowExpenseModal(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <AnimatedTabStrip
          layoutGroup="parties-expenses-tabs"
          activeId={subTab}
          onChange={setSubTab}
          tabs={[
            { id: 'parties', label: `Customers & Suppliers (${parties.length})` },
            { id: 'expenses', label: `Operating Expenses & Settlements (${expenseVouchers.length})` },
          ]}
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowExpenseModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Receipt className="w-3.5 h-3.5" />
            Record Expense
          </button>
          <button
            type="button"
            onClick={() => setShowPartyModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add Customer / Supplier
          </button>
        </div>
      </div>

      {subTab === 'parties' ? (
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
          {parties.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <Users className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-sm font-medium text-slate-900">No parties added yet</div>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Add customers and suppliers with their GSTIN and state codes to automate B2B GST
                filing and credit tracking.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left font-medium px-4 py-3">Party Name</th>
                    <th className="text-left font-medium px-4 py-3">Type</th>
                    <th className="text-left font-medium px-4 py-3">GSTIN &amp; State</th>
                    <th className="text-left font-medium px-4 py-3">Contact</th>
                    <th className="text-right font-medium px-4 py-3">Net Balance</th>
                    <th className="text-right font-medium px-4 py-3">Settle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {parties.map((p) => {
                    const bal = balanceMap.get(p.id) || 0;
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-medium text-slate-900">{p.name}</td>
                        <td className="px-4 py-3 text-xs capitalize text-slate-600">{p.type}</td>
                        <td className="px-4 py-3 text-xs">
                          <span className="font-mono text-slate-800">{p.gstin || 'Unregistered'}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="text-slate-500">
                            {p.stateCode} {p.stateName}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {p.phone || p.email || '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                          {bal > 0.01 ? (
                            <span className="text-emerald-700">
                              {formatINR(bal)} <span className="text-xs font-normal">(Receivable)</span>
                            </span>
                          ) : bal < -0.01 ? (
                            <span className="text-amber-700">
                              {formatINR(Math.abs(bal))}{' '}
                              <span className="text-xs font-normal">(Payable)</span>
                            </span>
                          ) : (
                            <span className="text-slate-500">Settled</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSettleAmount(String(Math.max(0, bal)));
                              setSettleNotes('');
                              setShowSettlementModal({
                                party: p,
                                type: 'receipt',
                                suggestedAmount: Math.max(0, bal),
                              });
                            }}
                            className="px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200 rounded hover:bg-emerald-50"
                          >
                            Receive
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const sug = bal < 0 ? Math.abs(bal) : 0;
                              setSettleAmount(String(sug));
                              setSettleNotes('');
                              setShowSettlementModal({
                                party: p,
                                type: 'payment',
                                suggestedAmount: sug,
                              });
                            }}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            Pay
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
          {expenseVouchers.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <Banknote className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-sm font-medium text-slate-900">
                No operating expenses or settlements recorded
              </div>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Record office rent, payroll, utilities, or party payments so your Profit &amp; Loss
                and Cash/Bank balances stay accurate.
              </p>
            </div>
          ) : (
            <div className="overflow-auto max-h-[540px]">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-xs text-slate-600 shadow-[inset_0_-1px_0_rgb(226,232,240)]">
                  <tr>
                    <th className="text-left font-medium px-4 py-3">Voucher #</th>
                    <th className="text-left font-medium px-4 py-3">Date</th>
                    <th className="text-left font-medium px-4 py-3">Type / Category</th>
                    <th className="text-left font-medium px-4 py-3">Party / Payee</th>
                    <th className="text-left font-medium px-4 py-3">Mode</th>
                    <th className="text-right font-medium px-4 py-3">Taxable</th>
                    <th className="text-right font-medium px-4 py-3">GST ITC</th>
                    <th className="text-right font-medium px-4 py-3">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {expenseVouchers.map((v) => {
                    const fwdGst = v.cgstAmount + v.sgstAmount + v.igstAmount;
                    const rcmGst = (v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0);
                    return (
                      <tr key={v.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {v.voucherNumber}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {formatDateDMY(v.date)}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium text-slate-800 capitalize">
                          {v.voucherType === 'expense'
                            ? v.expenseCategory || 'Operating Expense'
                            : v.voucherType}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{v.partyName}</td>
                        <td className="px-4 py-3 text-xs capitalize text-slate-600">
                          {v.paymentMode}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(v.taxableAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          <div>{formatINR(fwdGst + rcmGst)}</div>
                          {rcmGst > 0 && (
                            <div className="text-[11px] font-sans font-medium text-amber-700">
                              RCM (Cash GSTR-3B)
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {formatINR(v.totalAmount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add Party Modal */}
      {showPartyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveParty}
            className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Add Customer or Supplier</h3>
              <button
                type="button"
                onClick={() => setShowPartyModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Party Name *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Account Type *</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as PartyType)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="customer">Customer (Debtor)</option>
                  <option value="supplier">Supplier (Creditor)</option>
                  <option value="both">Both Customer &amp; Supplier</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                <input
                  type="text"
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State *</label>
                <select
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Opening Bal (+Recv / -Pay)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={openingBalance}
                  onChange={(e) => setOpeningBalance(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowPartyModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-md"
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

      {/* Settlement Modal */}
      {showSettlementModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handlePostSettlement}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 capitalize">
                Record {showSettlementModal.type} — {showSettlementModal.party.name}
              </h3>
              <button
                type="button"
                onClick={() => setShowSettlementModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Amount (₹) *</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={settleAmount}
                  onChange={(e) => setSettleAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mode</label>
                <select
                  value={settleMode}
                  onChange={(e) => setSettleMode(e.target.value as 'bank' | 'cash')}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="bank">Bank / UPI</option>
                  <option value="cash">Cash</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                <DateInputDMY
                  required
                  value={settleDate}
                  onChange={setSettleDate}
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Reference / Notes</label>
                <input
                  type="text"
                  value={settleNotes}
                  onChange={(e) => setSettleNotes(e.target.value)}
                  placeholder="UTR / Cheque # / Cash receipt"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowSettlementModal(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Post {showSettlementModal.type === 'receipt' ? 'Receipt' : 'Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Record Operating Expense Modal */}
      {showExpenseModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handlePostExpense}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Record Operating Expense</h3>
              <button
                type="button"
                onClick={() => setShowExpenseModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category *</label>
                <select
                  value={expCategory}
                  onChange={(e) => setExpCategory(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="Office Rent">Office Rent</option>
                  <option value="Salaries & Wages">Salaries &amp; Wages</option>
                  <option value="Electricity & Internet">Electricity &amp; Internet</option>
                  <option value="Freight & Logistics">Freight &amp; Logistics</option>
                  <option value="Software & Subscriptions">Software &amp; Subscriptions</option>
                  <option value="Marketing & Advertising">Marketing &amp; Advertising</option>
                  <option value="General Operating Expense">General Operating Expense</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date *</label>
                <DateInputDMY
                  required
                  value={expDate}
                  onChange={setExpDate}
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Payee / Vendor</label>
                <input
                  type="text"
                  value={expVendor}
                  onChange={(e) => setExpVendor(e.target.value)}
                  placeholder="Landlord, Utility Provider, Staff..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Taxable Amount (₹) *
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GST ITC %</label>
                <select
                  value={expGstRate}
                  onChange={(e) => setExpGstRate(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {[0, 5, 12, 18, 28].map((g) => (
                    <option key={g} value={g}>
                      {g}%
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Paid From</label>
                <select
                  value={expMode}
                  onChange={(e) => setExpMode(e.target.value as 'bank' | 'cash')}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="bank">Bank Account</option>
                  <option value="cash">Cash in Hand</option>
                </select>
              </div>
              {Number(expGstRate) > 0 && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">GST Supply</label>
                    <select
                      value={expSupplyType}
                      onChange={(e) => setExpSupplyType(e.target.value as SupplyType)}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                    >
                      <option value="intra">Intra-State (CGST+SGST)</option>
                      <option value="inter">Inter-State (IGST)</option>
                    </select>
                  </div>
                  <div className="col-span-2 bg-amber-50/70 border border-amber-200 rounded-md p-3 space-y-2">
                    <label className="flex items-start gap-2 cursor-pointer text-xs text-slate-800">
                      <input
                        type="checkbox"
                        checked={expReverseCharge}
                        onChange={(e) => setExpReverseCharge(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <span>
                        <span className="font-semibold">Reverse Charge Mechanism (RCM)</span>
                        <span className="block text-[11px] text-slate-600 mt-0.5">
                          For GTA Freight / Logistics, Advocate, or notified services. GST is paid
                          directly in cash under GSTR-3B 3.1(d) (not paid to vendor) and claimed as
                          ITC under 4(A)(3).
                        </span>
                      </span>
                    </label>
                    {(Number(expAmount) || 0) > 0 && (
                      <div className="pt-1.5 border-t border-amber-200/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-700">
                        <span>
                          {expReverseCharge
                            ? `Paid to Vendor (${expMode}): ${formatINR(Math.max(0, Number(expAmount) || 0))}`
                            : `Total Paid (${expMode}): ${formatINR(Math.max(0, Number(expAmount) || 0) * (1 + (Number(expGstRate) || 0) / 100))}`}
                        </span>
                        {expReverseCharge && (
                          <span className="font-semibold text-amber-800">
                            RCM Cash Tax: {formatINR(Math.max(0, Number(expAmount) || 0) * ((Number(expGstRate) || 0) / 100))}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowExpenseModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Post Expense
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
