import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Boxes,
  Edit3,
  History,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { Company, InventoryItem, VoucherLine } from '../types';
import { formatDateDMY, formatINR, formatNumber, getTodayIso, round2 } from '../utils/accounting';
import {
  recordStockAdjustment,
  saveInventoryItem,
} from '../services/firestoreService';
import { AnimatedCounter, AnimatedTabStrip } from './AnimatedPrimitives';
import { BulkImportModal } from './BulkImportModal';
import { DateInputDMY } from './DateInputDMY';

interface InventoryModuleProps {
  company: Company;
  uid: string;
  items: InventoryItem[];
  voucherLines: VoucherLine[];
}

export const InventoryModule: React.FC<InventoryModuleProps> = ({
  company,
  uid,
  items,
  voucherLines,
}) => {
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all');
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [adjustItem, setAdjustItem] = useState<InventoryItem | null>(null);
  const [ledgerItem, setLedgerItem] = useState<InventoryItem | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [importNotice, setImportNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Item form fields
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('General');
  const [hsnCode, setHsnCode] = useState('8471');
  const [unit, setUnit] = useState('NOS');
  const [purchasePrice, setPurchasePrice] = useState('0');
  const [sellingPrice, setSellingPrice] = useState('0');
  const [gstRate, setGstRate] = useState('18');
  const [openingStock, setOpeningStock] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('5');

  // Stock Adjustment fields
  const [adjType, setAdjType] = useState<'add' | 'reduce'>('reduce');
  const [adjQty, setAdjQty] = useState('1');
  const [adjDate, setAdjDate] = useState(getTodayIso());
  const [adjReason, setAdjReason] = useState('Physical stock verification');

  const summary = useMemo(() => {
    const totalValuation = round2(
      items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.purchasePrice, 0),
    );
    const totalUnits = round2(items.reduce((acc, it) => acc + Math.max(0, it.currentStock), 0));
    const lowCount = items.filter(
      (it) => it.currentStock > 0 && it.currentStock <= it.reorderLevel,
    ).length;
    const outCount = items.filter((it) => it.currentStock <= 0).length;
    return { totalValuation, totalUnits, lowCount, outCount };
  }, [items]);

  const filteredItems = useMemo(() => {
    return items
      .filter((it) => {
        if (stockFilter === 'low') return it.currentStock > 0 && it.currentStock <= it.reorderLevel;
        if (stockFilter === 'out') return it.currentStock <= 0;
        return true;
      })
      .filter((it) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          it.name.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          it.hsnCode.toLowerCase().includes(q) ||
          it.category.toLowerCase().includes(q)
        );
      });
  }, [items, stockFilter, search]);

  const openAddItem = () => {
    setEditingItem(null);
    setSku(`SKU-${String(items.length + 1).padStart(3, '0')}`);
    setName('');
    setCategory('General');
    setHsnCode('8471');
    setUnit('NOS');
    setPurchasePrice('0');
    setSellingPrice('0');
    setGstRate('18');
    setOpeningStock('0');
    setReorderLevel('5');
    setShowItemModal(true);
  };

  const openEditItem = (it: InventoryItem) => {
    setEditingItem(it);
    setSku(it.sku);
    setName(it.name);
    setCategory(it.category);
    setHsnCode(it.hsnCode);
    setUnit(it.unit);
    setPurchasePrice(String(it.purchasePrice));
    setSellingPrice(String(it.sellingPrice));
    setGstRate(String(it.gstRate));
    setOpeningStock(String(it.openingStock));
    setReorderLevel(String(it.reorderLevel));
    setShowItemModal(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !sku.trim()) return;
    setBusy(true);
    try {
      const openQty = Math.max(0, Number(openingStock) || 0);
      await saveInventoryItem(
        company.id,
        uid,
        {
          sku,
          name,
          category,
          hsnCode,
          unit,
          purchasePrice: Number(purchasePrice) || 0,
          sellingPrice: Number(sellingPrice) || 0,
          gstRate: Number(gstRate) || 0,
          openingStock: openQty,
          currentStock: editingItem ? editingItem.currentStock : openQty,
          reorderLevel: Number(reorderLevel) || 0,
        },
        editingItem?.id,
      );
      setShowItemModal(false);
    } finally {
      setBusy(false);
    }
  };

  const handleStockAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustItem) return;
    const qtyVal = Math.abs(Number(adjQty) || 0);
    if (qtyVal <= 0) return;
    const delta = adjType === 'add' ? qtyVal : -qtyVal;
    setBusy(true);
    try {
      await recordStockAdjustment(company.id, uid, adjustItem, delta, adjDate, adjReason);
      setAdjustItem(null);
    } finally {
      setBusy(false);
    }
  };

  const ledgerMovements = useMemo(() => {
    if (!ledgerItem) return [];
    return voucherLines
      .filter((l) => l.itemId === ledgerItem.id)
      .sort((a, b) => (b.date > a.date ? 1 : -1));
  }, [ledgerItem, voucherLines]);

  return (
    <div className="space-y-6">
      {/* Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Inventory Asset Value</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            <AnimatedCounter value={summary.totalValuation} />
          </div>
          <div className="text-xs text-slate-500 mt-1">Weighted cost valuation</div>
        </div>
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Active SKUs &amp; Units</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {items.length} <span className="text-sm font-normal text-slate-500">SKUs</span>
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            <AnimatedCounter value={summary.totalUnits} mode="number" /> total units on hand
          </div>
        </div>
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Low Stock Alerts</div>
          <div className="text-2xl font-bold text-amber-700 mt-1">
            <AnimatedCounter value={summary.lowCount} mode="number" />
          </div>
          <div className="text-xs text-slate-500 mt-1">At or below reorder level</div>
        </div>
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Out of Stock</div>
          <div className="text-2xl font-bold text-red-700 mt-1">
            <AnimatedCounter value={summary.outCount} mode="number" />
          </div>
          <div className="text-xs text-slate-500 mt-1">Requires immediate purchase</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SKU, product, HSN..."
              className="pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg w-full focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <AnimatedTabStrip
            layoutGroup="inventory-stock-filter"
            activeId={stockFilter}
            onChange={setStockFilter}
            tabs={[
              { id: 'all', label: 'All Items' },
              { id: 'low', label: 'Low Stock' },
              { id: 'out', label: 'Out of Stock' },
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
            Import Excel / CSV
          </button>
          <button
            type="button"
            onClick={openAddItem}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Add Product SKU
          </button>
        </div>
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

      {/* Inventory Table */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <Boxes className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-900">No inventory items found</div>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Add products with HSN codes, GST slabs, cost/selling rates, and reorder thresholds.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={openAddItem}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Add First SKU
              </button>
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                <Upload className="w-3.5 h-3.5" />
                Import CSV
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="text-left font-medium px-4 py-3">SKU &amp; Product</th>
                  <th className="text-left font-medium px-4 py-3">HSN</th>
                  <th className="text-right font-medium px-4 py-3">Cost Price</th>
                  <th className="text-right font-medium px-4 py-3">Selling Price</th>
                  <th className="text-right font-medium px-4 py-3">GST %</th>
                  <th className="text-right font-medium px-4 py-3">Stock On Hand</th>
                  <th className="text-right font-medium px-4 py-3">Stock Value</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-right font-medium px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredItems.map((it) => {
                  const val = round2(Math.max(0, it.currentStock) * it.purchasePrice);
                  const isOut = it.currentStock <= 0;
                  const isLow = it.currentStock > 0 && it.currentStock <= it.reorderLevel;
                  return (
                    <tr key={it.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{it.name}</div>
                        <div className="text-xs text-slate-500">
                          <span className="font-mono">{it.sku}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{it.category}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{it.hsnCode}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                        {formatINR(it.purchasePrice)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                        {formatINR(it.sellingPrice)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                        {it.gstRate}%
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatNumber(it.currentStock)} {it.unit}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                        {formatINR(val)}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                        {isOut ? (
                          <span className="text-red-700">Out of Stock</span>
                        ) : isLow ? (
                          <span className="text-amber-700">Low Stock</span>
                        ) : (
                          <span className="text-emerald-700">In Stock</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => setLedgerItem(it)}
                          title="Stock Movement History"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          <History className="w-3.5 h-3.5" />
                          History
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAdjustItem(it);
                            setAdjQty('1');
                            setAdjType('reduce');
                          }}
                          title="Adjust Stock"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                          Adjust
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditItem(it)}
                          title="Edit SKU"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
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

      {/* Add/Edit SKU Modal */}
      {showItemModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveItem}
            className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {editingItem ? 'Edit Inventory SKU' : 'Add New Product SKU'}
              </h3>
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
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
                  value={sku}
                  onChange={(e) => setSku(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Product Name *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">HSN / SAC Code *</label>
                <input
                  type="text"
                  required
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Unit (UQC)</label>
                <input
                  type="text"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Purchase Cost (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={purchasePrice}
                  onChange={(e) => setPurchasePrice(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Selling Price (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={sellingPrice}
                  onChange={(e) => setSellingPrice(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">GST Rate %</label>
                <select
                  value={gstRate}
                  onChange={(e) => setGstRate(e.target.value)}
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Reorder Level</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={reorderLevel}
                  onChange={(e) => setReorderLevel(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                />
              </div>
              {!editingItem && (
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Opening Stock Quantity
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={openingStock}
                    onChange={(e) => setOpeningStock(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                {busy ? 'Saving...' : 'Save Product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Adjustment Modal */}
      {adjustItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleStockAdjustment}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Adjust Stock Level</h3>
              <button
                type="button"
                onClick={() => setAdjustItem(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-600">
              Item: <span className="font-semibold text-slate-900">{adjustItem.name}</span> · Current:{' '}
              <span className="font-mono font-semibold">
                {adjustItem.currentStock} {adjustItem.unit}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Adjustment Type</label>
                <select
                  value={adjType}
                  onChange={(e) => setAdjType(e.target.value as 'add' | 'reduce')}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  <option value="reduce">Reduce (Damage / Shrinkage)</option>
                  <option value="add">Add (Audit Surplus)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Quantity *</label>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  value={adjQty}
                  onChange={(e) => setAdjQty(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                <DateInputDMY
                  required
                  value={adjDate}
                  onChange={setAdjDate}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
                <input
                  type="text"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAdjustItem(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800"
              >
                Post Stock Adjustment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Movement Ledger Modal */}
      {ledgerItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Stock Movement Ledger · {ledgerItem.name}
                </h3>
                <div className="text-xs text-slate-500 font-mono">
                  Opening: {ledgerItem.openingStock} {ledgerItem.unit} · Current:{' '}
                  {ledgerItem.currentStock} {ledgerItem.unit}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLedgerItem(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1">
              {ledgerMovements.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  No sales, purchases, or adjustments recorded for this SKU yet.
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left p-2.5">Date</th>
                      <th className="text-left p-2.5">Voucher #</th>
                      <th className="text-left p-2.5">Type</th>
                      <th className="text-right p-2.5">Qty Change</th>
                      <th className="text-right p-2.5">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {ledgerMovements.map((ln) => {
                      const signed =
                        ln.voucherType === 'sales'
                          ? -ln.qty
                          : ln.voucherType === 'purchase'
                            ? ln.qty
                            : ln.qty;
                      return (
                        <tr key={ln.id}>
                          <td className="p-2.5 font-mono text-slate-600 whitespace-nowrap">
                            {formatDateDMY(ln.date)}
                          </td>
                          <td className="p-2.5 font-mono font-medium text-slate-900">
                            {ln.voucherNumber}
                          </td>
                          <td className="p-2.5 capitalize text-slate-700">
                            {ln.voucherType.replace('_', ' ')}
                          </td>
                          <td
                            className={`p-2.5 text-right font-mono tabular-nums font-semibold ${
                              signed >= 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {signed >= 0 ? `+${signed}` : signed} {ln.unit}
                          </td>
                          <td className="p-2.5 text-right font-mono tabular-nums text-slate-600">
                            {formatINR(ln.rate)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
      <BulkImportModal
        open={showImport}
        mode="items"
        company={company}
        uid={uid}
        items={items}
        parties={[]}
        onClose={() => setShowImport(false)}
        onSuccess={(msg) => setImportNotice(msg)}
      />
    </div>
  );
};
