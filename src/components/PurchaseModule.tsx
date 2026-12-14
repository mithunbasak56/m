import React, { useMemo, useState } from 'react';
import {
  Ban,
  ChevronDown,
  ChevronRight,
  PackagePlus,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Company,
  ExtraChargeMode,
  INDIAN_STATES,
  InventoryItem,
  Party,
  PaymentMode,
  Voucher,
  VoucherLine,
} from '../types';
import {
  formatDateDMY,
  formatINR,
  formatNumber,
  getTodayIso,
  isImportedVoucher,
  round2,
} from '../utils/accounting';
import {
  bulkDeleteVouchers,
  createInvoiceOrPurchase,
  fetchVoucherLinesByVoucherId,
  LineDraftInput,
  saveInventoryItem,
  saveParty,
  updateInvoiceOrPurchase,
  voidVoucherAndReverseStock,
} from '../services/firestoreService';
import { isOfflineCompanyId } from '../services/offlineStore';
import { AnimatedTabStrip } from './AnimatedPrimitives';
import { AnimatePresence, motion } from 'motion/react';
import { BulkImportModal } from './BulkImportModal';
import { DateInputDMY } from './DateInputDMY';

interface PurchaseModuleProps {
  company: Company;
  uid: string;
  items: InventoryItem[];
  parties: Party[];
  vouchers: Voucher[];
  voucherLines: VoucherLine[];
}

interface DraftRow {
  key: string;
  itemId: string;
  qty: string;
  rate: string;
  discountPct: string;
  gstRate: string;
  taxableOverride?: number;
  taxableInput?: string;
}

export const PurchaseModule: React.FC<PurchaseModuleProps> = ({
  company,
  uid,
  items,
  parties,
  vouchers,
  voucherLines,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [editingVoucher, setEditingVoucher] = useState<Voucher | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'imported' | 'paid' | 'payable' | 'void'>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importNotice, setImportNotice] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [expandAllItems, setExpandAllItems] = useState(false);
  const [fetchedLinesByVoucher, setFetchedLinesByVoucher] = useState<Record<string, VoucherLine[]>>({});
  const [printVoucher, setPrintVoucher] = useState<Voucher | null>(null);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Quick Add Supplier
  const [showQuickSupplier, setShowQuickSupplier] = useState(false);
  const [suppName, setSuppName] = useState('');
  const [suppGstin, setSuppGstin] = useState('');
  const [suppState, setSuppState] = useState(company.stateCode);

  // Quick Add Item
  const [showQuickItem, setShowQuickItem] = useState(false);
  const [newSku, setNewSku] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newHsn, setNewHsn] = useState('8471');
  const [newUnit, setNewUnit] = useState('NOS');
  const [newCost, setNewCost] = useState('0');
  const [newSell, setNewSell] = useState('0');
  const [newGst, setNewGst] = useState('18');

  // Purchase form
  const today = getTodayIso();
  const [voucherNumber, setVoucherNumber] = useState(
    `PUR-${String(company.nextPurchaseSeq).padStart(4, '0')}`,
  );
  const [date, setDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [partyId, setPartyId] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('bank');
  const [paidAmount, setPaidAmount] = useState('0');
  const [notes, setNotes] = useState('');
  const [reverseCharge, setReverseCharge] = useState(false);
  const [extraChargeLabel, setExtraChargeLabel] = useState('Transportation & Loading');
  const [extraChargeAmount, setExtraChargeAmount] = useState('0');
  const [extraChargeGstRate, setExtraChargeGstRate] = useState('0');
  const [extraChargeRcm, setExtraChargeRcm] = useState(false);
  const [extraChargeMode, setExtraChargeMode] = useState<ExtraChargeMode>('cash');
  const [rows, setRows] = useState<DraftRow[]>([
    { key: 'p1', itemId: '', qty: '1', rate: '0', discountPct: '0', gstRate: '18' },
  ]);

  const suppliers = useMemo(
    () => parties.filter((p) => p.type === 'supplier' || p.type === 'both'),
    [parties],
  );
  const selectedParty = useMemo(
    () => suppliers.find((p) => p.id === partyId) || null,
    [suppliers, partyId],
  );
  const editingFallbackParty = useMemo(() => {
    if (!editingVoucher || !editingVoucher.partyId) return null;
    if (suppliers.some((s) => s.id === editingVoucher.partyId)) return null;
    return {
      id: editingVoucher.partyId,
      name: editingVoucher.partyName,
      gstin: editingVoucher.partyGstin || '',
      stateCode: editingVoucher.partyStateCode || company.stateCode,
      stateName: editingVoucher.partyStateCode || company.stateName,
    };
  }, [editingVoucher, suppliers, company.stateCode, company.stateName]);
  const supplyType = useMemo(() => {
    const activeParty =
      selectedParty ||
      (editingFallbackParty && partyId === editingFallbackParty.id ? editingFallbackParty : null);
    if (!activeParty) return 'intra' as const;
    return activeParty.stateCode === company.stateCode ? ('intra' as const) : ('inter' as const);
  }, [selectedParty, editingFallbackParty, partyId, company.stateCode]);

  const itemMap = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  const linesByVoucherId = useMemo(() => {
    const map = new Map<string, VoucherLine[]>();
    for (const ln of voucherLines) {
      const list = map.get(ln.voucherId) || [];
      list.push(ln);
      map.set(ln.voucherId, list);
    }
    for (const [vid, extra] of Object.entries(fetchedLinesByVoucher)) {
      if (!map.has(vid) && extra.length > 0) {
        map.set(vid, extra);
      }
    }
    return map;
  }, [voucherLines, fetchedLinesByVoucher]);

  const ensureLinesLoaded = async (voucherId: string): Promise<VoucherLine[]> => {
    const cached = linesByVoucherId.get(voucherId);
    if (cached && cached.length > 0) return cached;
    if (isOfflineCompanyId(company.id)) return [];
    try {
      const loaded = await fetchVoucherLinesByVoucherId(company.id, voucherId);
      if (loaded.length > 0) {
        setFetchedLinesByVoucher((prev) => ({ ...prev, [voucherId]: loaded }));
      }
      return loaded;
    } catch {
      return [];
    }
  };

  const toggleExpandVoucher = async (voucherId: string) => {
    const currentlyExpanded = expandAllItems
      ? !expandedIds.has(voucherId)
      : expandedIds.has(voucherId);
    if (!currentlyExpanded) {
      await ensureLinesLoaded(voucherId);
    }
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(voucherId)) next.delete(voucherId);
      else next.add(voucherId);
      return next;
    });
  };

  const canDeleteVouchers = isOfflineCompanyId(company.id) || company.ownerId === uid;

  const purchaseVouchers = useMemo(() => {
    return vouchers
      .filter((v) => v.voucherType === 'purchase')
      .filter((v) => {
        if (statusFilter === 'imported') return isImportedVoucher(v);
        if (statusFilter === 'paid') return v.status === 'paid';
        if (statusFilter === 'payable') return v.status === 'posted' || v.status === 'partial';
        if (statusFilter === 'void') return v.status === 'void';
        return true;
      })
      .filter((v) => {
        if (fromDate && v.date < fromDate) return false;
        if (toDate && v.date > toDate) return false;
        return true;
      })
      .filter((v) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          v.voucherNumber.toLowerCase().includes(q) ||
          v.partyName.toLowerCase().includes(q) ||
          formatDateDMY(v.date).toLowerCase().includes(q) ||
          (v.notes || '').toLowerCase().includes(q) ||
          (v.partyGstin || '').toLowerCase().includes(q)
        );
      });
  }, [vouchers, statusFilter, fromDate, toDate, search]);

  const applyDatePreset = (preset: string) => {
    const now = new Date();
    const toIso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (preset === 'all') {
      setFromDate('');
      setToDate('');
    } else if (preset === 'today') {
      const t = toIso(now);
      setFromDate(t);
      setToDate(t);
    } else if (preset === 'this_month') {
      setFromDate(toIso(new Date(now.getFullYear(), now.getMonth(), 1)));
      setToDate(toIso(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
    } else if (preset === 'last_month') {
      setFromDate(toIso(new Date(now.getFullYear(), now.getMonth() - 1, 1)));
      setToDate(toIso(new Date(now.getFullYear(), now.getMonth(), 0)));
    } else if (preset === 'this_fy') {
      const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      setFromDate(`${fyStartYear}-04-01`);
      setToDate(`${fyStartYear + 1}-03-31`);
    }
  };

  const filteredTotals = useMemo(() => {
    const source =
      statusFilter === 'void'
        ? purchaseVouchers
        : purchaseVouchers.filter((v) => v.status !== 'void');
    let taxable = 0;
    let igst = 0;
    let cgst = 0;
    let sgst = 0;
    let rcmGst = 0;
    let grandTotal = 0;
    for (const v of source) {
      const billedExtra =
        (v.extraChargeAmount || 0) > 0 && (v.extraChargeMode || 'cash') === 'bill'
          ? v.extraChargeAmount || 0
          : 0;
      taxable = round2(taxable + v.taxableAmount + billedExtra);
      igst = round2(igst + v.igstAmount);
      cgst = round2(cgst + v.cgstAmount);
      sgst = round2(sgst + v.sgstAmount);
      rcmGst = round2(
        rcmGst + (v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0),
      );
      grandTotal = round2(grandTotal + v.totalAmount);
    }
    return {
      count: source.length,
      taxable,
      igst,
      cgst,
      sgst,
      totalGst: round2(igst + cgst + sgst),
      rcmGst,
      grandTotal,
    };
  }, [purchaseVouchers, statusFilter]);

  const importedVisibleVouchers = useMemo(
    () => purchaseVouchers.filter((v) => isImportedVoucher(v)),
    [purchaseVouchers],
  );

  const selectedVisibleVouchers = useMemo(
    () => purchaseVouchers.filter((v) => selectedIds.has(v.id)),
    [purchaseVouchers, selectedIds],
  );

  const allVisibleSelected =
    purchaseVouchers.length > 0 && selectedVisibleVouchers.length === purchaseVouchers.length;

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
        for (const v of purchaseVouchers) next.delete(v.id);
      } else {
        for (const v of purchaseVouchers) next.add(v.id);
      }
      return next;
    });
  };

  const selectImportedVisible = () => {
    setSelectedIds(new Set(importedVisibleVouchers.map((v) => v.id)));
  };

  const totals = useMemo(() => {
    let taxable = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    let rcmTax = 0;
    for (const r of rows) {
      if (!r.itemId) continue;
      const qty = Math.max(0, Number(r.qty) || 0);
      const rate = Math.max(0, Number(r.rate) || 0);
      const disc = Math.min(100, Math.max(0, Number(r.discountPct) || 0));
      const gst = Math.min(28, Math.max(0, Number(r.gstRate) || 0));
      const lineTaxable =
        r.taxableOverride !== undefined
          ? round2(r.taxableOverride)
          : round2(qty * rate * (1 - disc / 100));
      const lineGst = round2(lineTaxable * (gst / 100));
      taxable = round2(taxable + lineTaxable);
      if (reverseCharge) {
        rcmTax = round2(rcmTax + lineGst);
      } else if (supplyType === 'intra') {
        const c = round2(lineGst / 2);
        cgst = round2(cgst + c);
        sgst = round2(sgst + (lineGst - c));
      } else {
        igst = round2(igst + lineGst);
      }
    }

    const extraAmt = Math.max(0, round2(Number(extraChargeAmount) || 0));
    const extraRate =
      extraAmt > 0 ? Math.min(28, Math.max(0, round2(Number(extraChargeGstRate) || 0))) : 0;
    const extraGst = extraAmt > 0 ? round2(extraAmt * (extraRate / 100)) : 0;
    if (extraAmt > 0) {
      if (extraChargeRcm) {
        rcmTax = round2(rcmTax + extraGst);
      } else if (extraChargeMode === 'bill') {
        if (supplyType === 'intra') {
          const c = round2(extraGst / 2);
          cgst = round2(cgst + c);
          sgst = round2(sgst + (extraGst - c));
        } else {
          igst = round2(igst + extraGst);
        }
      }
    }
    const billedExtra = extraAmt > 0 && extraChargeMode === 'bill' ? extraAmt : 0;

    return {
      taxable,
      billedExtra,
      separateExtra: extraAmt > 0 && extraChargeMode !== 'bill' ? extraAmt : 0,
      extraAmt,
      cgst,
      sgst,
      igst,
      rcmTax,
      grandTotal: round2(taxable + billedExtra + cgst + sgst + igst),
    };
  }, [rows, supplyType, reverseCharge, extraChargeAmount, extraChargeGstRate, extraChargeRcm, extraChargeMode]);

  const openNewPurchase = () => {
    const nowDay = getTodayIso();
    setEditingVoucher(null);
    setVoucherNumber(`PUR-${String(company.nextPurchaseSeq).padStart(4, '0')}`);
    setDate(nowDay);
    setDueDate(nowDay);
    setPartyId(suppliers[0]?.id || '');
    setPaymentMode('bank');
    setPaidAmount('0');
    setNotes('');
    setReverseCharge(false);
    setExtraChargeLabel('Transportation & Loading');
    setExtraChargeAmount('0');
    setExtraChargeGstRate('0');
    setExtraChargeRcm(false);
    setExtraChargeMode('cash');
    setRows([
      {
        key: `p_${Date.now()}`,
        itemId: items[0]?.id || '',
        qty: '1',
        rate: items[0] ? String(items[0].purchasePrice) : '0',
        discountPct: '0',
        gstRate: items[0] ? String(items[0].gstRate) : '18',
      },
    ]);
    setErrorMsg('');
    setShowCreate(true);
  };

  const openEditPurchase = async (v: Voucher) => {
    const lines = await ensureLinesLoaded(v.id);
    setEditingVoucher(v);
    setVoucherNumber(v.voucherNumber);
    setDate(v.date);
    setDueDate(v.dueDate || v.date);
    setPartyId(v.partyId || '');
    setPaymentMode(v.paymentMode === 'na' ? 'bank' : v.paymentMode);
    setPaidAmount(String(v.paidAmount ?? 0));
    setNotes(v.notes || '');
    setReverseCharge(Boolean(v.reverseCharge));
    setExtraChargeLabel(v.extraChargeLabel || 'Transportation & Loading');
    setExtraChargeAmount(String(v.extraChargeAmount ?? 0));
    setExtraChargeGstRate(String(v.extraChargeGstRate ?? 0));
    setExtraChargeRcm(Boolean(v.extraChargeRcm));
    setExtraChargeMode(v.extraChargeMode || 'cash');
    setRows(
      lines.length > 0
        ? lines.map((ln, idx) => {
            const disc = ln.discountPct ?? 0;
            const discFactor = 1 - disc / 100;
            const displayRate =
              ln.rate === 0 && ln.taxableValue > 0 && ln.qty > 0 && discFactor > 0
                ? round2(ln.taxableValue / (ln.qty * discFactor))
                : ln.rate;
            return {
              key: ln.id || `edit_p_${idx}_${Date.now()}`,
              itemId: ln.itemId,
              qty: String(ln.qty),
              rate: String(displayRate),
              discountPct: String(disc),
              gstRate: String(ln.gstRate ?? 18),
              taxableOverride: round2(ln.taxableValue),
            };
          })
        : [
            {
              key: `p_${Date.now()}`,
              itemId: items[0]?.id || '',
              qty: '1',
              rate: items[0] ? String(items[0].purchasePrice) : '0',
              discountPct: '0',
              gstRate: items[0] ? String(items[0].gstRate) : '18',
            },
          ],
    );
    setErrorMsg('');
    setShowCreate(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRowItemChange = (key: string, nextItemId: string) => {
    const it = itemMap.get(nextItemId);
    setRows((prev) =>
      prev.map((r) =>
        r.key === key
          ? {
              ...r,
              itemId: nextItemId,
              rate: it ? String(it.purchasePrice) : '0',
              gstRate: it ? String(it.gstRate) : '18',
              taxableOverride: undefined,
              taxableInput: undefined,
            }
          : r,
      ),
    );
  };

  const handleSaveQuickSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!suppName.trim()) return;
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === suppState) || INDIAN_STATES[0];
      const id = await saveParty(company.id, uid, {
        name: suppName,
        type: 'supplier',
        gstin: suppGstin,
        stateCode: st.code,
        stateName: st.name,
        phone: '',
        email: '',
        address: '',
        openingBalance: 0,
      });
      setPartyId(id);
      setSuppName('');
      setSuppGstin('');
      setShowQuickSupplier(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveQuickItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemName.trim() || !newSku.trim()) return;
    setBusy(true);
    try {
      await saveInventoryItem(company.id, uid, {
        sku: newSku,
        name: newItemName,
        category: 'General',
        hsnCode: newHsn,
        unit: newUnit,
        purchasePrice: Number(newCost) || 0,
        sellingPrice: Number(newSell) || 0,
        gstRate: Number(newGst) || 18,
        openingStock: 0,
        currentStock: 0,
        reorderLevel: 5,
      });
      setNewSku('');
      setNewItemName('');
      setShowQuickItem(false);
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const validLines: LineDraftInput[] = [];
    for (const r of rows) {
      if (!r.itemId) continue;
      const item = itemMap.get(r.itemId);
      const qty = Number(r.qty);
      const rate = Number(r.rate);
      const discountPct = Number(r.discountPct) || 0;
      const gstRate = Number(r.gstRate) || 0;
      if (!item || qty <= 0 || rate < 0) {
        setErrorMsg('Each line item requires quantity greater than 0.');
        return;
      }
      validLines.push({
        item,
        qty,
        rate,
        discountPct,
        gstRate,
        ...(r.taxableOverride !== undefined ? { taxableValue: r.taxableOverride } : {}),
      });
    }

    if (validLines.length === 0) {
      setErrorMsg('Add at least one inventory item to record the purchase.');
      return;
    }

    const activeParty =
      selectedParty ||
      (editingFallbackParty && partyId === editingFallbackParty.id ? editingFallbackParty : null);

    const payload = {
      voucherType: 'purchase' as const,
      voucherNumber: voucherNumber.trim() || `PUR-${String(company.nextPurchaseSeq).padStart(4, '0')}`,
      date,
      dueDate: dueDate || date,
      partyId: activeParty?.id || '',
      partyName: activeParty?.name || 'Cash Purchase Supplier',
      partyGstin: activeParty?.gstin || '',
      partyStateCode: activeParty?.stateCode || company.stateCode,
      supplyType,
      paymentMode,
      paidAmount: paymentMode === 'credit' ? Number(paidAmount) || 0 : totals.grandTotal,
      notes,
      reverseCharge,
      extraChargeLabel: (Number(extraChargeAmount) || 0) > 0 ? extraChargeLabel : '',
      extraChargeAmount: Math.max(0, Number(extraChargeAmount) || 0),
      extraChargeGstRate: Math.max(0, Number(extraChargeGstRate) || 0),
      extraChargeRcm,
      extraChargeMode,
      lines: validLines,
    };

    setBusy(true);
    try {
      if (editingVoucher) {
        await updateInvoiceOrPurchase(company, uid, editingVoucher, items, payload);
        setImportNotice(`Updated purchase bill ${payload.voucherNumber}.`);
      } else {
        await createInvoiceOrPurchase(company, uid, payload);
      }
      setEditingVoucher(null);
      setShowCreate(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to post purchase bill.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoid = async (v: Voucher) => {
    setBusy(true);
    try {
      await voidVoucherAndReverseStock(company.id, v, voucherLines, items);
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedVisibleVouchers.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await bulkDeleteVouchers(company.id, selectedVisibleVouchers, items);
      setSelectedIds(new Set());
      setShowBulkDeleteConfirm(false);
      setImportNotice(
        `Deleted ${res.deletedVouchers} purchase bill${res.deletedVouchers === 1 ? '' : 's'} (${res.deletedLines} line items) and reversed stock quantities.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to bulk delete purchase bills.');
      setShowBulkDeleteConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  const printLines = useMemo(
    () => (printVoucher ? linesByVoucherId.get(printVoucher.id) || [] : []),
    [printVoucher, linesByVoucherId],
  );

  const openPrintPreview = async (v: Voucher) => {
    await ensureLinesLoaded(v.id);
    setPrintVoucher(v);
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search bill #, supplier, date..."
              className="pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-md w-full focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <AnimatedTabStrip
            layoutGroup="purchase-status-filter"
            activeId={statusFilter}
            onChange={setStatusFilter}
            tabs={[
              { id: 'all', label: 'All Bills' },
              { id: 'imported', label: 'Imported' },
              { id: 'paid', label: 'Paid' },
              { id: 'payable', label: 'Payable' },
              { id: 'void', label: 'Voided' },
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4" />
            Import Purchases (Excel / CSV)
          </button>
          <button
            type="button"
            onClick={openNewPurchase}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Purchase Bill
          </button>
        </div>
      </div>

      {/* Date Range Filter Bar */}
      <div className="bg-white/80 backdrop-blur-sm border border-slate-200/80 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-3 text-xs">
        <span className="font-medium text-slate-600">Date Range:</span>
        <select
          aria-label="Purchase date preset"
          value=""
          onChange={(e) => {
            if (e.target.value) applyDatePreset(e.target.value);
          }}
          className="px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-700"
        >
          <option value="" disabled>
            Quick Select...
          </option>
          <option value="all">All Dates</option>
          <option value="today">Today</option>
          <option value="this_month">This Month</option>
          <option value="last_month">Last Month</option>
          <option value="this_fy">This Financial Year</option>
        </select>
        <div className="flex items-center gap-2">
          <span className="text-slate-500">From</span>
          <div className="w-36">
            <DateInputDMY
              compact
              allowEmpty
              value={fromDate}
              onChange={setFromDate}
              ariaLabel="Purchase filter from date"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-slate-500">To</span>
          <div className="w-36">
            <DateInputDMY
              compact
              allowEmpty
              value={toDate}
              onChange={setToDate}
              ariaLabel="Purchase filter to date"
            />
          </div>
        </div>
        {(fromDate || toDate) && (
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded"
          >
            <X className="w-3 h-3" />
            Clear Dates
          </button>
        )}
      </div>

      {importNotice && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          <span>{importNotice}</span>
          <button
            type="button"
            onClick={() => setImportNotice('')}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && !showCreate && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="text-red-600 hover:text-red-900"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Purchase Entry Form */}
      <AnimatePresence>
      {showCreate && (
        <motion.form
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          onSubmit={handleCreatePurchase}
          className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
        >
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {editingVoucher
                  ? `Edit Purchase Bill · ${editingVoucher.voucherNumber}`
                  : 'Record Purchase Bill (Stock In & ITC)'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {editingVoucher
                  ? 'Previous stock additions will be reversed and updated quantities applied on save.'
                  : 'Automatically adds stock quantities, recalculates weighted cost, and logs GST Input Tax Credit.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setEditingVoucher(null);
              }}
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {errorMsg && (
            <div className="mx-6 mt-4 p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {errorMsg}
            </div>
          )}

          <div className="p-6 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="lg:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700">Supplier / Vendor</label>
                  <button
                    type="button"
                    onClick={() => setShowQuickSupplier(true)}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    + Quick Add Supplier
                  </button>
                </div>
                <select
                  value={partyId}
                  onChange={(e) => setPartyId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="">Cash Purchase Vendor (Intra-State)</option>
                  {editingFallbackParty && (
                    <option value={editingFallbackParty.id}>
                      {editingFallbackParty.name} (Original Supplier)
                    </option>
                  )}
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.gstin ? `(${s.gstin})` : `— ${s.stateName}`}
                    </option>
                  ))}
                </select>
                <div className="text-xs text-slate-500 mt-1">
                  ITC Type:{' '}
                  <span className="font-medium text-slate-700">
                    {supplyType === 'intra'
                      ? 'Intra-State (CGST + SGST ITC)'
                      : `Inter-State (${selectedParty?.stateName || editingFallbackParty?.stateName} · IGST ITC)`}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Supplier Bill # *
                </label>
                <input
                  type="text"
                  required
                  value={voucherNumber}
                  onChange={(e) => setVoucherNumber(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Bill Date *</label>
                <DateInputDMY
                  required
                  value={date}
                  onChange={(next) => {
                    setDate(next);
                    setDueDate(next);
                  }}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payment Mode</label>
                <select
                  value={paymentMode}
                  onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="bank">Bank / NEFT (Paid)</option>
                  <option value="cash">Cash (Paid)</option>
                  <option value="credit">Credit Payable</option>
                </select>
              </div>
            </div>

            <div className="border border-slate-200 rounded-md overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left font-medium px-3 py-2.5 min-w-[220px]">
                      <div className="flex items-center justify-between">
                        <span>Item / SKU</span>
                        <button
                          type="button"
                          onClick={() => setShowQuickItem(true)}
                          className="text-blue-700 hover:underline font-medium"
                        >
                          + New SKU
                        </button>
                      </div>
                    </th>
                    <th className="text-right font-medium px-3 py-2.5 w-24">Qty</th>
                    <th className="text-right font-medium px-3 py-2.5 w-32">Cost Rate (₹)</th>
                    <th className="text-right font-medium px-3 py-2.5 w-24">Disc %</th>
                    <th className="text-right font-medium px-3 py-2.5 w-24">GST %</th>
                    <th className="text-right font-medium px-3 py-2.5 w-32">Taxable (₹)</th>
                    <th className="text-right font-medium px-3 py-2.5 w-32">Line Total</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {rows.map((r) => {
                    const qty = Math.max(0, Number(r.qty) || 0);
                    const rate = Math.max(0, Number(r.rate) || 0);
                    const disc = Math.min(100, Math.max(0, Number(r.discountPct) || 0));
                    const gst = Math.min(28, Math.max(0, Number(r.gstRate) || 0));
                    const taxable =
                      r.taxableOverride !== undefined
                        ? round2(r.taxableOverride)
                        : round2(qty * rate * (1 - disc / 100));
                    const total = round2(taxable * (1 + gst / 100));

                    return (
                      <tr key={r.key}>
                        <td className="px-3 py-2">
                          <select
                            value={r.itemId}
                            onChange={(e) => handleRowItemChange(r.key, e.target.value)}
                            className="w-full px-2.5 py-1.5 text-sm bg-white border border-slate-300 rounded"
                          >
                            <option value="">Select item...</option>
                            {items.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name} ({item.sku})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0.01"
                            step="any"
                            value={r.qty}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key
                                    ? { ...x, qty: e.target.value, taxableOverride: undefined, taxableInput: undefined }
                                    : x,
                                ),
                              )
                            }
                            className="w-full px-2 py-1.5 text-sm text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={r.rate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key
                                    ? { ...x, rate: e.target.value, taxableOverride: undefined, taxableInput: undefined }
                                    : x,
                                ),
                              )
                            }
                            className="w-full px-2 py-1.5 text-sm text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.1"
                            value={r.discountPct}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key
                                    ? { ...x, discountPct: e.target.value, taxableOverride: undefined, taxableInput: undefined }
                                    : x,
                                ),
                              )
                            }
                            className="w-full px-2 py-1.5 text-sm text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <select
                            value={r.gstRate}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key ? { ...x, gstRate: e.target.value } : x,
                                ),
                              )
                            }
                            className="w-full px-2 py-1.5 text-sm text-right font-mono tabular-nums bg-white border border-slate-300 rounded"
                          >
                            {[0, 5, 12, 18, 28].map((slab) => (
                              <option key={slab} value={slab}>
                                {slab}%
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={r.taxableInput !== undefined ? r.taxableInput : String(taxable)}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const enteredTaxable = Math.max(0, Number(raw) || 0);
                              setRows((prev) =>
                                prev.map((x) => {
                                  if (x.key !== r.key) return x;
                                  const rowQty = Math.max(0, Number(x.qty) || 0);
                                  const rowDisc = Math.min(100, Math.max(0, Number(x.discountPct) || 0));
                                  const discFactor = 1 - rowDisc / 100;
                                  const computedRate =
                                    rowQty > 0 && discFactor > 0
                                      ? round2(enteredTaxable / (rowQty * discFactor))
                                      : 0;
                                  return {
                                    ...x,
                                    taxableInput: raw,
                                    taxableOverride: round2(enteredTaxable),
                                    rate: raw.trim() === '' ? '0' : String(computedRate),
                                  };
                                }),
                              );
                            }}
                            onBlur={() =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.key === r.key ? { ...x, taxableInput: undefined } : x,
                                ),
                              )
                            }
                            className="w-full px-2 py-1.5 text-sm text-right font-mono tabular-nums border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                          {formatINR(total)}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                              className="p-1 text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-6">
              <div className="space-y-3 flex-1 min-w-[260px]">
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) => [
                      ...prev,
                      {
                        key: `p_${Date.now()}_${prev.length}`,
                        itemId: '',
                        qty: '1',
                        rate: '0',
                        discountPct: '0',
                        gstRate: '18',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Line Item
                </button>

                {/* Transportation / Loading Charges & RCM Panel */}
                <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Transportation, Loading &amp; Reverse Charge (RCM)
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={reverseCharge}
                        onChange={(e) => setReverseCharge(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <span>Entire Purchase Bill under Reverse Charge (RCM)</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Expense / Charge Description
                      </label>
                      <input
                        type="text"
                        list="purchase-extra-charge-presets"
                        value={extraChargeLabel}
                        onChange={(e) => setExtraChargeLabel(e.target.value)}
                        placeholder="Transportation & Loading"
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                      />
                      <datalist id="purchase-extra-charge-presets">
                        <option value="Transportation & Loading" />
                        <option value="Inward Freight / GTA" />
                        <option value="Loading & Unloading" />
                        <option value="Coolie & Cartage" />
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Amount (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={extraChargeAmount}
                        onChange={(e) => setExtraChargeAmount(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        GST % on Charge
                      </label>
                      <select
                        value={extraChargeGstRate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setExtraChargeGstRate(val);
                          if (Number(val) > 0 && extraChargeMode !== 'bill') {
                            setExtraChargeRcm(true);
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                      >
                        {[0, 5, 12, 18, 28].map((g) => (
                          <option key={g} value={g}>
                            {g}%
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center pt-1">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        How Freight / Loading is Paid
                      </label>
                      <select
                        value={extraChargeMode}
                        onChange={(e) => {
                          const nextMode = e.target.value as ExtraChargeMode;
                          setExtraChargeMode(nextMode);
                          if (nextMode !== 'bill' && Number(extraChargeGstRate) > 0 && !extraChargeRcm) {
                            setExtraChargeRcm(true);
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                      >
                        <option value="cash">Paid Separately — Cash (Transporter/Loader)</option>
                        <option value="bank">Paid Separately — Bank / UPI (Transporter/Loader)</option>
                        <option value="bill">Included in Supplier Bill</option>
                      </select>
                    </div>
                    <div className="pt-3 sm:pt-4">
                      <label className="inline-flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={extraChargeRcm}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setExtraChargeRcm(checked);
                            if (checked && Number(extraChargeGstRate) === 0) {
                              setExtraChargeGstRate('5');
                            } else if (!checked && extraChargeMode !== 'bill') {
                              setExtraChargeGstRate('0');
                            }
                          }}
                          className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                        />
                        <span>
                          <span className="font-medium">Apply Reverse Charge (RCM) on Freight</span>
                          <span className="block text-[11px] text-slate-500">
                            GTA / freight RCM GST is remitted in cash under GSTR-3B 3.1(d) &amp;
                            auto-credited as ITC under 4(A)(3)
                          </span>
                        </span>
                      </label>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {paymentMode === 'credit' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Paid Now (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max={totals.grandTotal}
                        step="0.01"
                        value={paidAmount}
                        onChange={(e) => setPaidAmount(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>
                  )}
                  <div className={paymentMode === 'credit' ? '' : 'sm:col-span-2'}>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="GRN number, freight details..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              </div>

              <div className="w-full sm:w-80 border border-slate-200 rounded-md p-4 bg-slate-50 space-y-2 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Items Taxable Cost</span>
                  <span className="font-mono tabular-nums">{formatINR(totals.taxable)}</span>
                </div>
                {totals.billedExtra > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span className="truncate pr-2">+ {extraChargeLabel || 'Freight & Loading'}</span>
                    <span className="font-mono tabular-nums">{formatINR(totals.billedExtra)}</span>
                  </div>
                )}
                {reverseCharge ? (
                  <div className="flex justify-between text-amber-700 text-xs font-medium">
                    <span>Vendor GST (Paid via RCM)</span>
                    <span className="font-mono tabular-nums">₹0.00</span>
                  </div>
                ) : supplyType === 'intra' ? (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <span>Input CGST (ITC)</span>
                      <span className="font-mono tabular-nums">{formatINR(totals.cgst)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Input SGST (ITC)</span>
                      <span className="font-mono tabular-nums">{formatINR(totals.sgst)}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-slate-600">
                    <span>Input IGST (ITC)</span>
                    <span className="font-mono tabular-nums">{formatINR(totals.igst)}</span>
                  </div>
                )}
                <div className="pt-2 border-t border-slate-200 flex justify-between font-semibold text-slate-900 text-base">
                  <span>Supplier Bill Total</span>
                  <span className="font-mono tabular-nums">{formatINR(totals.grandTotal)}</span>
                </div>
                {(totals.separateExtra > 0 || totals.rcmTax > 0) && (
                  <div className="pt-2 border-t border-amber-200 bg-amber-50/70 -mx-4 -mb-4 px-4 py-2.5 rounded-b-md space-y-1 text-xs">
                    {totals.separateExtra > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>Freight Paid ({extraChargeMode})</span>
                        <span className="font-mono tabular-nums">{formatINR(totals.separateExtra)}</span>
                      </div>
                    )}
                    {totals.rcmTax > 0 && (
                      <div className="flex justify-between font-semibold text-amber-800">
                        <span>RCM GST Payable (Cash) + ITC</span>
                        <span className="font-mono tabular-nums">{formatINR(totals.rcmTax)}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  setShowCreate(false);
                  setEditingVoucher(null);
                }}
                className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 text-sm font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-60"
              >
                {editingVoucher
                  ? busy
                    ? 'Updating Purchase...'
                    : 'Save Purchase Changes'
                  : busy
                    ? 'Posting Purchase...'
                    : 'Post Purchase Bill'}
              </button>
            </div>
          </div>
        </motion.form>
      )}
      </AnimatePresence>

      {/* Purchase Register Table */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Purchase Register · {purchaseVouchers.length} bills
            </h2>
            {purchaseVouchers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setExpandAllItems((prev) => !prev);
                  setExpandedIds(new Set());
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded hover:bg-slate-200/70"
              >
                {expandAllItems ? (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" />
                    Collapse All Items
                  </>
                ) : (
                  <>
                    <ChevronRight className="w-3.5 h-3.5" />
                    Show Item Breakdown
                  </>
                )}
              </button>
            )}
            {canDeleteVouchers && importedVisibleVouchers.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={selectImportedVisible}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 disabled:opacity-50"
              >
                Select Imported ({importedVisibleVouchers.length})
              </button>
            )}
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
          <span className="text-xs font-mono tabular-nums text-slate-600">
            {statusFilter === 'void' ? 'Voided Total' : 'Total Purchases'}:{' '}
            {formatINR(filteredTotals.grandTotal)}
          </span>
        </div>

        {/* Filtered Tax & Taxable Totals Strip */}
        <div className="px-6 py-3.5 bg-emerald-50 border-y border-emerald-200 border-l-4 border-l-emerald-700 flex flex-wrap items-center justify-between gap-4 text-sm font-bold">
          <div className="text-emerald-950 font-bold">
            {fromDate || toDate
              ? `Period: ${fromDate ? formatDateDMY(fromDate) : 'Start'} to ${toDate ? formatDateDMY(toDate) : 'Latest'}`
              : 'All Dates'}{' '}
            <span className="text-emerald-400 mx-1">·</span>{' '}
            <span className="font-mono tabular-nums font-bold">
              {filteredTotals.count} {filteredTotals.count === 1 ? 'bill' : 'bills'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono tabular-nums font-bold">
            <div>
              <span className="font-sans font-bold text-slate-700 mr-1.5">Taxable Value:</span>
              <span className="font-bold text-slate-950">{formatINR(filteredTotals.taxable)}</span>
            </div>
            <div>
              <span className="font-sans font-bold text-slate-700 mr-1.5">IGST:</span>
              <span className="font-bold text-emerald-800">{formatINR(filteredTotals.igst)}</span>
            </div>
            <div>
              <span className="font-sans font-bold text-slate-700 mr-1.5">CGST:</span>
              <span className="font-bold text-emerald-800">{formatINR(filteredTotals.cgst)}</span>
            </div>
            <div>
              <span className="font-sans font-bold text-slate-700 mr-1.5">SGST:</span>
              <span className="font-bold text-emerald-800">{formatINR(filteredTotals.sgst)}</span>
            </div>
            <div>
              <span className="font-sans font-bold text-emerald-900 mr-1.5">Total ITC GST:</span>
              <span className="font-bold text-emerald-800">{formatINR(filteredTotals.totalGst)}</span>
            </div>
            {filteredTotals.rcmGst > 0 && (
              <div>
                <span className="font-sans font-bold text-amber-800 mr-1.5">RCM GST:</span>
                <span className="font-bold text-amber-900">{formatINR(filteredTotals.rcmGst)}</span>
              </div>
            )}
            <div className="pl-4 border-l-2 border-emerald-300">
              <span className="font-sans font-bold text-emerald-950 mr-1.5">Grand Total:</span>
              <span className="font-bold text-emerald-950">{formatINR(filteredTotals.grandTotal)}</span>
            </div>
          </div>
        </div>

        {purchaseVouchers.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <PackagePlus className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-900">
              {search || statusFilter !== 'all' || fromDate || toDate
                ? 'No purchase bills match the current filters'
                : 'No purchase bills recorded'}
            </div>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {search || statusFilter !== 'all' || fromDate || toDate
                ? 'Try widening your date range, changing the status tab, or clearing your search query.'
                : 'Log supplier purchase bills to replenish inventory stock and claim Input Tax Credit in GSTR-3B.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {(search || statusFilter !== 'all' || fromDate || toDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setStatusFilter('all');
                    setFromDate('');
                    setToDate('');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-300 rounded-md hover:bg-slate-200/70"
                >
                  <X className="w-3.5 h-3.5" />
                  Reset Filters
                </button>
              )}
              <button
                type="button"
                onClick={openNewPurchase}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Record First Purchase
              </button>
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                <Upload className="w-3.5 h-3.5" />
                Import Purchases (CSV)
              </button>
            </div>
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
                        title="Select or deselect all visible purchase bills"
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="text-left font-medium px-4 py-3">Bill #</th>
                  <th className="text-left font-medium px-4 py-3">Date</th>
                  <th className="text-left font-medium px-4 py-3">Supplier</th>
                  <th className="text-right font-medium px-4 py-3">Taxable</th>
                  <th className="text-right font-medium px-4 py-3">ITC GST</th>
                  <th className="text-right font-medium px-4 py-3">Total</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-right font-medium px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {purchaseVouchers.map((v) => {
                  const gst = round2(v.cgstAmount + v.sgstAmount + v.igstAmount);
                  const isSelected = selectedIds.has(v.id);
                  const imported = isImportedVoucher(v);
                  const vLines = linesByVoucherId.get(v.id) || [];
                  const isExpanded = expandAllItems ? !expandedIds.has(v.id) : expandedIds.has(v.id);
                  const colCount = canDeleteVouchers ? 9 : 8;
                  return (
                    <React.Fragment key={v.id}>
                      <tr
                        className={isSelected ? 'bg-blue-50/50 hover:bg-blue-50/70' : 'hover:bg-slate-50/70'}
                      >
                        {canDeleteVouchers && (
                          <td className="px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectOne(v.id)}
                              aria-label={`Select purchase bill ${v.voucherNumber}`}
                              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 cursor-pointer"
                            />
                          </td>
                        )}
                        <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => toggleExpandVoucher(v.id)}
                              title={isExpanded ? 'Hide item taxable breakdown' : 'View item taxable breakdown'}
                              className="p-0.5 text-slate-400 hover:text-blue-700 rounded"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <span>{v.voucherNumber}</span>
                          </div>
                          <div className="flex items-center gap-2 pl-5 text-[11px] font-sans font-normal">
                            <button
                              type="button"
                              onClick={() => toggleExpandVoucher(v.id)}
                              className="text-slate-500 hover:text-blue-700"
                            >
                              {vLines.length} {vLines.length === 1 ? 'item' : 'items'}
                            </button>
                            {imported && <span className="text-blue-600">· Imported</span>}
                            {(v.reverseCharge || v.extraChargeRcm) && (
                              <span className="text-amber-700 font-medium">· RCM</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {formatDateDMY(v.date)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{v.partyName}</div>
                          {v.partyGstin && (
                            <div className="text-xs font-mono text-slate-500">{v.partyGstin}</div>
                          )}
                          {(v.extraChargeAmount || 0) > 0 && (
                            <div className="text-[11px] text-slate-500">
                              +{v.extraChargeLabel || 'Freight'}: {formatINR(v.extraChargeAmount || 0)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(v.taxableAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                          <div>{formatINR(gst)}</div>
                          {((v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0)) > 0 && (
                            <div className="text-[11px] text-amber-700">
                              RCM {formatINR((v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0))}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {formatINR(v.totalAmount)}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                          {v.status === 'paid' && <span className="text-emerald-700">Paid</span>}
                          {(v.status === 'posted' || v.status === 'partial') && (
                            <span className="text-amber-700">
                              Payable {formatINR(v.totalAmount - v.paidAmount)}
                            </span>
                          )}
                          {v.status === 'void' && <span className="text-red-700">Voided</span>}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => openPrintPreview(v)}
                            title="View / Print Purchase Bill"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Print
                          </button>
                          {v.status !== 'void' && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openEditPurchase(v)}
                                title="Edit Purchase Bill"
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded hover:bg-blue-50 disabled:opacity-50"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleVoid(v)}
                                title="Void Purchase Bill & Reverse Stock"
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded hover:bg-red-50 disabled:opacity-50"
                              >
                                <Ban className="w-3.5 h-3.5" />
                                Void
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={colCount} className="px-6 py-3">
                            {vLines.length === 0 ? (
                              <div className="text-xs text-slate-500">
                                No line items recorded for this purchase bill.
                              </div>
                            ) : (
                              <table className="w-full text-xs border border-slate-200 rounded bg-white">
                                <thead className="bg-slate-100/80 text-slate-600 border-b border-slate-200">
                                  <tr>
                                    <th className="text-left font-medium px-3 py-1.5">Item</th>
                                    <th className="text-left font-medium px-3 py-1.5">SKU / HSN</th>
                                    <th className="text-right font-medium px-3 py-1.5">Qty</th>
                                    <th className="text-right font-medium px-3 py-1.5">Cost Rate</th>
                                    <th className="text-right font-medium px-3 py-1.5">Disc %</th>
                                    <th className="text-right font-medium px-3 py-1.5">Taxable Amt</th>
                                    <th className="text-right font-medium px-3 py-1.5">ITC GST</th>
                                    <th className="text-right font-medium px-3 py-1.5">Line Total</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {vLines.map((ln) => (
                                    <tr key={ln.id}>
                                      <td className="px-3 py-1.5 font-medium text-slate-900">
                                        {ln.itemName}
                                      </td>
                                      <td className="px-3 py-1.5 font-mono text-slate-500">
                                        {ln.sku} · HSN {ln.hsnCode}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700">
                                        {formatNumber(ln.qty)} {ln.unit}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-700">
                                        {formatINR(ln.rate)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-500">
                                        {ln.discountPct}%
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                                        {formatINR(ln.taxableValue)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-emerald-700">
                                        {formatINR(ln.cgstAmount + ln.sgstAmount + ln.igstAmount)} ({ln.gstRate}%)
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                                        {formatINR(ln.lineTotal)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                            {((v.extraChargeAmount || 0) > 0 || v.reverseCharge || (v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0) > 0) && (
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs bg-white border border-slate-200 rounded text-slate-700">
                                <span>
                                  {(v.extraChargeAmount || 0) > 0
                                    ? `${v.extraChargeLabel || 'Transportation & Loading'}: ${formatINR(v.extraChargeAmount || 0)} (${v.extraChargeMode === 'bill' ? 'Included in Supplier Bill' : `Paid Separately via ${v.extraChargeMode || 'cash'}`})`
                                    : 'Reverse Charge (RCM) Purchase'}
                                </span>
                                {((v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0)) > 0 && (
                                  <span className="font-mono font-semibold text-amber-800">
                                    RCM GST Payable (GSTR-3B Cash) &amp; ITC:{' '}
                                    {formatINR((v.rcmCgstAmount || 0) + (v.rcmSgstAmount || 0) + (v.rcmIgstAmount || 0))}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bulk Delete Confirmation Modal */}
      {showBulkDeleteConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Delete {selectedVisibleVouchers.length} Purchase Bill
                  {selectedVisibleVouchers.length === 1 ? '' : 's'}?
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  This permanently deletes the selected purchase bills and their line items, and
                  reverses inventory stock added by non-voided bills. This cannot be undone.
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
                <span>Selected bills</span>
                <span className="font-mono font-semibold text-slate-900">
                  {selectedVisibleVouchers.length}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Total bill value</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatINR(selectedVisibleVouchers.reduce((s, v) => s + v.totalAmount, 0))}
                </span>
              </div>
              <div className="pt-1 border-t border-slate-200 text-[11px] font-mono text-slate-500">
                {selectedVisibleVouchers
                  .slice(0, 6)
                  .map((v) => v.voucherNumber)
                  .join(', ')}
                {selectedVisibleVouchers.length > 6
                  ? ` +${selectedVisibleVouchers.length - 6} more`
                  : ''}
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

      {/* Quick Add Supplier Modal */}
      {showQuickSupplier && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveQuickSupplier}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Quick Add Supplier</h3>
              <button
                type="button"
                onClick={() => setShowQuickSupplier(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Supplier Name *</label>
              <input
                type="text"
                required
                value={suppName}
                onChange={(e) => setSuppName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
                <input
                  type="text"
                  maxLength={15}
                  value={suppGstin}
                  onChange={(e) => setSuppGstin(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State *</label>
                <select
                  value={suppState}
                  onChange={(e) => setSuppState(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {INDIAN_STATES.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowQuickSupplier(false)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Save Supplier
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quick Add SKU Modal */}
      {showQuickItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveQuickItem}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Quick Add Product SKU</h3>
              <button
                type="button"
                onClick={() => setShowQuickItem(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SKU Code *</label>
                <input
                  type="text"
                  required
                  value={newSku}
                  onChange={(e) => setNewSku(e.target.value.toUpperCase())}
                  placeholder="PRD-001"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">HSN Code *</label>
                <input
                  type="text"
                  required
                  value={newHsn}
                  onChange={(e) => setNewHsn(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Product Name *</label>
                <input
                  type="text"
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
                <input
                  type="text"
                  value={newUnit}
                  onChange={(e) => setNewUnit(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GST Rate %</label>
                <select
                  value={newGst}
                  onChange={(e) => setNewGst(e.target.value)}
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Cost Price (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={newCost}
                  onChange={(e) => setNewCost(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Selling Price (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={newSell}
                  onChange={(e) => setNewSell(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowQuickItem(false)}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Create SKU
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Printable Purchase Bill Modal */}
      {printVoucher && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full p-8 space-y-6">
            <div className="flex items-center justify-between no-print border-b border-slate-200 pb-4">
              <h3 className="text-base font-semibold text-slate-900">Purchase Bill Preview</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPrintVoucher(null)}
                  className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-md"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="space-y-6">
              <div className="flex justify-between items-start border-b border-slate-200 pb-4">
                <div>
                  <div className="text-lg font-bold text-slate-900">{company.name}</div>
                  {company.address && <div className="text-xs text-slate-600">{company.address}</div>}
                  <div className="text-xs text-slate-600 mt-1">
                    State: {company.stateName} ({company.stateCode})
                    {company.gstin ? ` · GSTIN: ${company.gstin}` : ''}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold text-slate-900">PURCHASE BILL</div>
                  <div className="text-sm font-mono font-semibold text-blue-700">
                    {printVoucher.voucherNumber}
                  </div>
                  <div className="text-xs font-mono text-slate-600 mt-0.5">
                    Date: {formatDateDMY(printVoucher.date)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="font-semibold text-slate-700">Supplier / Vendor</div>
                  <div className="text-sm font-medium text-slate-900 mt-0.5">
                    {printVoucher.partyName}
                  </div>
                  {printVoucher.partyGstin && (
                    <div className="font-mono text-slate-600">GSTIN: {printVoucher.partyGstin}</div>
                  )}
                </div>
                <div className="text-right">
                  <div className="font-semibold text-slate-700">Payment Status</div>
                  <div className="text-sm font-medium text-slate-900 mt-0.5 capitalize">
                    {printVoucher.status} ({printVoucher.paymentMode})
                  </div>
                  <div className="text-slate-600">Paid: {formatINR(printVoucher.paidAmount)}</div>
                  <div className="text-slate-600">
                    Reverse Charge (RCM): {printVoucher.reverseCharge || printVoucher.extraChargeRcm ? 'Yes' : 'No'}
                  </div>
                </div>
              </div>

              <table className="w-full text-xs border border-slate-200">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="text-left p-2.5">Item</th>
                    <th className="text-left p-2.5">HSN</th>
                    <th className="text-right p-2.5">Qty</th>
                    <th className="text-right p-2.5">Cost Rate</th>
                    <th className="text-right p-2.5">Taxable</th>
                    <th className="text-right p-2.5">ITC GST</th>
                    <th className="text-right p-2.5">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {printLines.map((ln) => (
                    <tr key={ln.id}>
                      <td className="p-2.5 font-medium text-slate-900">{ln.itemName}</td>
                      <td className="p-2.5 font-mono text-slate-600">{ln.hsnCode}</td>
                      <td className="p-2.5 text-right font-mono tabular-nums">
                        {ln.qty} {ln.unit}
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums">
                        {formatINR(ln.rate)}
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums font-semibold">
                        {formatINR(ln.taxableValue)}
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums">
                        {formatINR(ln.cgstAmount + ln.sgstAmount + ln.igstAmount)} ({ln.gstRate}%)
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums font-semibold">
                        {formatINR(ln.lineTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="flex justify-end">
                <div className="w-72 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Items Taxable Cost</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(printVoucher.taxableAmount)}
                    </span>
                  </div>
                  {(printVoucher.extraChargeAmount || 0) > 0 && printVoucher.extraChargeMode === 'bill' && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">
                        {printVoucher.extraChargeLabel || 'Transportation & Loading'}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatINR(printVoucher.extraChargeAmount || 0)}
                      </span>
                    </div>
                  )}
                  {printVoucher.cgstAmount > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Input CGST</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(printVoucher.cgstAmount)}
                      </span>
                    </div>
                  )}
                  {printVoucher.sgstAmount > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Input SGST</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(printVoucher.sgstAmount)}
                      </span>
                    </div>
                  )}
                  {printVoucher.igstAmount > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Input IGST</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(printVoucher.igstAmount)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between pt-2 border-t border-slate-300 text-sm font-bold text-slate-900">
                    <span>Bill Total</span>
                    <span className="font-mono tabular-nums">
                      {formatINR(printVoucher.totalAmount)}
                    </span>
                  </div>
                  {((printVoucher.rcmCgstAmount || 0) + (printVoucher.rcmSgstAmount || 0) + (printVoucher.rcmIgstAmount || 0)) > 0 && (
                    <div className="flex justify-between text-amber-800 font-semibold pt-1">
                      <span>RCM GST Payable (Cash GSTR-3B)</span>
                      <span className="font-mono tabular-nums">
                        {formatINR((printVoucher.rcmCgstAmount || 0) + (printVoucher.rcmSgstAmount || 0) + (printVoucher.rcmIgstAmount || 0))}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <BulkImportModal
        open={showImport}
        mode="purchases"
        company={company}
        uid={uid}
        items={items}
        parties={parties}
        vouchers={vouchers}
        onClose={() => setShowImport(false)}
        onSuccess={(msg) => setImportNotice(msg)}
      />
    </div>
  );
};
