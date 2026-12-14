import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { Company, InventoryItem, Party, Voucher } from '../types';
import { formatDateDMY, formatINR, formatNumber } from '../utils/accounting';
import {
  BulkImportMode,
  extractTextFromSpreadsheetFile,
  getSampleCsvTemplate,
  getSampleExcelTemplate,
  parseItemsImportText,
  parseVouchersImportText,
} from '../utils/csvImport';
import { bulkImportInventoryItems, bulkImportVouchers } from '../services/firestoreService';

interface BulkImportModalProps {
  open: boolean;
  mode: BulkImportMode;
  company: Company;
  uid: string;
  items: InventoryItem[];
  parties: Party[];
  vouchers?: Voucher[];
  onClose: () => void;
  onSuccess?: (summary: string) => void;
}

const MODE_COPY: Record<
  BulkImportMode,
  {
    title: string;
    subtitle: string;
    columnsHint: string;
    entitySingular: string;
    entityPlural: string;
  }
> = {
  items: {
    title: 'Bulk Import Inventory SKUs',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file, or paste rows directly from a spreadsheet to create or update products in bulk.',
    columnsHint:
      'Required: Item Name · Optional: SKU, Category, HSN Code, Unit, Purchase Price, Selling Price, GST %, Opening Stock, Reorder Level',
    entitySingular: 'SKU',
    entityPlural: 'SKUs',
  },
  sales: {
    title: 'Bulk Import Sales Invoices',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file, or paste rows from a spreadsheet. Rows sharing the same Voucher Number are grouped into one multi-line GST invoice.',
    columnsHint:
      'Required: SKU or Item Name, Qty · Optional: Voucher Number, Date (DD-MM-YYYY), Customer Name, Customer State Code, Customer GSTIN, Rate, Discount %, GST %, Taxable Value, CGST, SGST, IGST, Payment Mode, Paid Amount, Notes',
    entitySingular: 'Sales Invoice',
    entityPlural: 'Sales Invoices',
  },
  purchases: {
    title: 'Bulk Import Purchase Bills',
    subtitle:
      'Upload an Excel (.xlsx) or CSV file, or paste rows from a spreadsheet. Rows sharing the same Bill Number are grouped into one multi-line purchase bill with ITC & weighted stock cost.',
    columnsHint:
      'Required: SKU or Item Name, Qty · Optional: Bill Number, Date (DD-MM-YYYY), Supplier Name, Supplier State Code, Supplier GSTIN, Rate, Discount %, GST %, Taxable Value, CGST, SGST, IGST, Payment Mode, Paid Amount, Notes',
    entitySingular: 'Purchase Bill',
    entityPlural: 'Purchase Bills',
  },
};

export const BulkImportModal: React.FC<BulkImportModalProps> = ({
  open,
  mode,
  company,
  uid,
  items,
  parties,
  vouchers = [],
  onClose,
  onSuccess,
}) => {
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [updateExisting, setUpdateExisting] = useState(true);
  const [skipDuplicateVouchers, setSkipDuplicateVouchers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [showItemDetails, setShowItemDetails] = useState(true);
  const [collapsedPreviewKeys, setCollapsedPreviewKeys] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setSubmitError('');
      setShowItemDetails(true);
      setCollapsedPreviewKeys(new Set());
    } else {
      setRawText('');
      setFileName('');
      setSubmitError('');
      setBusy(false);
      setCollapsedPreviewKeys(new Set());
    }
  }, [open, mode]);

  const togglePreviewGroup = (groupKey: string) => {
    setCollapsedPreviewKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const copy = MODE_COPY[mode];

  const itemsPreview = useMemo(() => {
    if (!open || mode !== 'items') return null;
    return parseItemsImportText(rawText, items, updateExisting);
  }, [open, mode, rawText, items, updateExisting]);

  const vouchersPreview = useMemo(() => {
    if (!open || mode === 'items') return null;
    return parseVouchersImportText(
      rawText,
      mode === 'sales' ? 'sales' : 'purchase',
      company,
      items,
      parties,
      vouchers,
      skipDuplicateVouchers,
    );
  }, [open, mode, rawText, company, items, parties, vouchers, skipDuplicateVouchers]);

  const stats = useMemo(() => {
    if (mode === 'items' && itemsPreview) {
      const createCount = itemsPreview.rows.filter((r) => r.action === 'create').length;
      const updateCount = itemsPreview.rows.filter((r) => r.action === 'update').length;
      const skipCount = itemsPreview.rows.filter((r) => r.action === 'skip').length;
      const errorCount = itemsPreview.rows.filter((r) => r.action === 'error').length;
      return {
        readyCount: createCount + updateCount,
        createCount,
        updateCount,
        skipCount,
        errorCount,
        totalRows: itemsPreview.rows.length,
        lineCount: 0,
        newPartyCount: 0,
      };
    }
    if (mode !== 'items' && vouchersPreview) {
      const readyGroups = vouchersPreview.groups.filter(
        (g) => g.action === 'create' && g.errors.length === 0 && g.lines.length > 0,
      );
      const skipGroups = vouchersPreview.groups.filter((g) => g.action === 'skip');
      const errorGroups = vouchersPreview.groups.filter(
        (g) =>
          g.action === 'error' ||
          (g.action !== 'skip' && (g.errors.length > 0 || g.lines.length === 0)),
      );
      const lineCount = readyGroups.reduce((sum, g) => sum + g.lines.length, 0);
      const newParties = new Set(
        readyGroups
          .filter((g) => !g.partyId && g.createNewParty)
          .map((g) => g.partyName.trim().toLowerCase()),
      );
      return {
        readyCount: readyGroups.length,
        createCount: readyGroups.length,
        updateCount: 0,
        skipCount: skipGroups.length,
        errorCount: errorGroups.length,
        totalRows: vouchersPreview.groups.length,
        lineCount,
        newPartyCount: newParties.size,
      };
    }
    return {
      readyCount: 0,
      createCount: 0,
      updateCount: 0,
      skipCount: 0,
      errorCount: 0,
      totalRows: 0,
      lineCount: 0,
      newPartyCount: 0,
    };
  }, [mode, itemsPreview, vouchersPreview]);

  if (!open) return null;

  const handleDownloadSample = () => {
    const sample = getSampleCsvTemplate(mode, company, items);
    const blob = new Blob([sample.content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sample.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadExcel = () => {
    const sample = getSampleExcelTemplate(mode, company, items);
    const blob = new Blob([sample.data.slice().buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sample.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSubmitError('');
    setFileName(file.name);
    try {
      const text = await extractTextFromSpreadsheetFile(file);
      setRawText(text);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? `Could not read "${file.name}": ${err.message}`
          : `Could not read "${file.name}". Please ensure it is a valid .xlsx, .xls, or .csv file.`,
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleImport = async () => {
    if (stats.readyCount === 0 || busy) return;
    setBusy(true);
    setSubmitError('');
    try {
      if (mode === 'items' && itemsPreview) {
        const res = await bulkImportInventoryItems(company.id, uid, itemsPreview.rows);
        const parts: string[] = [];
        if (res.created > 0) parts.push(`${res.created} created`);
        if (res.updated > 0) parts.push(`${res.updated} updated`);
        const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
        onSuccess?.(`Bulk imported ${res.created + res.updated} inventory SKUs${detail}.`);
        onClose();
        return;
      }

      if (mode !== 'items' && vouchersPreview) {
        const vType = mode === 'sales' ? 'sales' : 'purchase';
        const res = await bulkImportVouchers(company, uid, vType, vouchersPreview.groups);
        const label = mode === 'sales' ? 'sales invoices' : 'purchase bills';
        const partyLabel = mode === 'sales' ? 'customers' : 'suppliers';
        const notes: string[] = [];
        if (res.partiesCreated > 0) {
          notes.push(`${res.partiesCreated} new ${partyLabel} created`);
        }
        if (stats.skipCount > 0) {
          notes.push(`${stats.skipCount} duplicate${stats.skipCount === 1 ? '' : 's'} skipped`);
        }
        const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
        onSuccess?.(`Bulk imported ${res.vouchersCreated} ${label}${suffix}.`);
        onClose();
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Bulk import failed. Please check rows.');
    } finally {
      setBusy(false);
    }
  };

  const headerError =
    mode === 'items' ? itemsPreview?.headerError : vouchersPreview?.headerError;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-5xl w-full max-h-[90dvh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0 mt-0.5">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900">{copy.title}</h3>
              <p className="text-xs text-slate-500 mt-0.5">{copy.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls + Paste Area */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 space-y-3 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadExcel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Sample Excel (.xlsx)
              </button>

              <button
                type="button"
                onClick={handleDownloadSample}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Sample CSV
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                Choose Excel / CSV File
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/tab-separated-values"
                onChange={handleFileChange}
                className="hidden"
              />

              {fileName && (
                <span className="text-xs font-mono text-slate-600 truncate max-w-[200px]">
                  {fileName}
                </span>
              )}

              {rawText.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRawText('');
                    setFileName('');
                    setSubmitError('');
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800 px-2 py-1"
                >
                  Clear
                </button>
              )}
            </div>

            {mode === 'items' ? (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={updateExisting}
                  onChange={(e) => setUpdateExisting(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Update existing items if SKU matches
              </label>
            ) : (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={skipDuplicateVouchers}
                  onChange={(e) => setSkipDuplicateVouchers(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Skip duplicate {mode === 'sales' ? 'Voucher #' : 'Bill #'} already in register
              </label>
            )}
          </div>

          {mode !== 'items' && (
            <div className="text-[11px] text-slate-600 bg-blue-50/70 border border-blue-200/80 rounded-md px-3 py-1.5">
              Multi-item {mode === 'sales' ? 'invoices' : 'bills'}: keep the{' '}
              <span className="font-semibold text-slate-800">
                same {mode === 'sales' ? 'Voucher Serial No / Voucher Number' : 'Bill Number'} and Date
              </span>{' '}
              on each item row to merge them into 1 entry. Already-imported numbers are automatically
              skipped to prevent duplicates.
            </div>
          )}

          {mode !== 'items' && items.length === 0 && (
            <div className="p-2.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md">
              No inventory SKUs exist yet. Bulk-import or add items under Inventory &amp; Stock first so rows can match by SKU or Item Name.
            </div>
          )}

          <div>
            <textarea
              rows={4}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setSubmitError('');
              }}
              placeholder={`Paste CSV or Excel/Google Sheets rows here (including header row), or click "Choose Excel / CSV File" above...`}
              className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 resize-y"
            />
            <div className="text-[11px] text-slate-500 mt-1">{copy.columnsHint}</div>
          </div>
        </div>

        {/* Live Preview Section */}
        <div className="flex-1 overflow-auto p-6 space-y-3 min-h-[180px]">
          {!rawText.trim() ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-6 space-y-2 text-slate-500">
              <FileSpreadsheet className="w-8 h-8 text-slate-300" />
              <div className="text-sm font-medium text-slate-700">
                Waiting for spreadsheet data
              </div>
              <p className="text-xs max-w-md">
                Download the sample Excel (.xlsx) or CSV template, fill it in Excel or Google
                Sheets, and upload the file or paste the rows above to preview validated entries
                before saving.
              </p>
            </div>
          ) : headerError ? (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {headerError}
            </div>
          ) : (
            <>
              {/* Typographic Summary Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                {mode === 'items' ? (
                  <div className="text-slate-700 font-medium">
                    <span>{stats.totalRows} rows parsed</span>
                    <span aria-hidden="true"> · </span>
                    <span className="text-emerald-700">{stats.createCount} new</span>
                    <span aria-hidden="true"> · </span>
                    <span className="text-blue-700">{stats.updateCount} updates</span>
                    {stats.skipCount > 0 && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className="text-slate-500">{stats.skipCount} skipped</span>
                      </>
                    )}
                    <span aria-hidden="true"> · </span>
                    <span className={stats.errorCount > 0 ? 'text-red-700' : 'text-slate-500'}>
                      {stats.errorCount} errors
                    </span>
                  </div>
                ) : (
                  <div className="text-slate-700 font-medium">
                    <span className="text-emerald-700">
                      {stats.readyCount}{' '}
                      {stats.readyCount === 1
                        ? copy.entitySingular.toLowerCase()
                        : copy.entityPlural.toLowerCase()}{' '}
                      ready
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>{stats.lineCount} line items</span>
                    {stats.skipCount > 0 && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className="text-amber-700">
                          {stats.skipCount} duplicate{stats.skipCount === 1 ? '' : 's'} skipped
                        </span>
                      </>
                    )}
                    {stats.newPartyCount > 0 && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className="text-blue-700">
                          {stats.newPartyCount} new {mode === 'sales' ? 'customers' : 'suppliers'} will be created
                        </span>
                      </>
                    )}
                    <span aria-hidden="true"> · </span>
                    <span className={stats.errorCount > 0 ? 'text-red-700' : 'text-slate-500'}>
                      {stats.errorCount} with errors
                    </span>
                  </div>
                )}

                {mode !== 'items' && vouchersPreview && vouchersPreview.groups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowItemDetails((prev) => !prev);
                      setCollapsedPreviewKeys(new Set());
                    }}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    {showItemDetails ? 'Hide Item Taxable Breakdown' : 'Show Item Taxable Breakdown'}
                  </button>
                )}

                {stats.errorCount > 0 && stats.readyCount > 0 && (
                  <span className="text-xs text-amber-700">
                    Rows/vouchers with errors will be ignored when importing.
                  </span>
                )}
              </div>

              {/* Preview Table */}
              {mode === 'items' && itemsPreview && (
                <div className="border border-slate-200 rounded-lg overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="text-left font-medium px-3 py-2">Row</th>
                        <th className="text-left font-medium px-3 py-2">SKU</th>
                        <th className="text-left font-medium px-3 py-2">Product Name</th>
                        <th className="text-left font-medium px-3 py-2">HSN</th>
                        <th className="text-right font-medium px-3 py-2">Cost</th>
                        <th className="text-right font-medium px-3 py-2">Selling</th>
                        <th className="text-right font-medium px-3 py-2">GST %</th>
                        <th className="text-right font-medium px-3 py-2">Stock</th>
                        <th className="text-left font-medium px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {itemsPreview.rows.map((r) => (
                        <tr key={r.rowNum} className={r.action === 'error' ? 'bg-red-50/40' : ''}>
                          <td className="px-3 py-2 font-mono text-slate-500">{r.rowNum}</td>
                          <td className="px-3 py-2 font-mono text-slate-900">{r.sku || '—'}</td>
                          <td className="px-3 py-2 text-slate-900 font-medium max-w-[220px] truncate">
                            {r.name || '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600">{r.hsnCode}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                            {formatINR(r.purchasePrice)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                            {formatINR(r.sellingPrice)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                            {r.gstRate}%
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                            {formatNumber(r.openingStock)} {r.unit}
                          </td>
                          <td className="px-3 py-2 font-medium whitespace-nowrap">
                            {r.action === 'create' && (
                              <span className="text-emerald-700">Create</span>
                            )}
                            {r.action === 'update' && (
                              <span className="text-blue-700">Update</span>
                            )}
                            {r.action === 'skip' && (
                              <span className="text-slate-500">Skip (exists)</span>
                            )}
                            {r.action === 'error' && (
                              <span className="text-red-700">{r.error}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {mode !== 'items' && vouchersPreview && (
                <div className="border border-slate-200 rounded-lg overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="w-8 px-2 py-2" />
                        <th className="text-left font-medium px-3 py-2">
                          {mode === 'sales' ? 'Invoice #' : 'Bill #'}
                        </th>
                        <th className="text-left font-medium px-3 py-2">Date</th>
                        <th className="text-left font-medium px-3 py-2">
                          {mode === 'sales' ? 'Customer' : 'Supplier'}
                        </th>
                        <th className="text-left font-medium px-3 py-2">Supply</th>
                        <th className="text-right font-medium px-3 py-2">Lines</th>
                        <th className="text-right font-medium px-3 py-2">Taxable</th>
                        <th className="text-right font-medium px-3 py-2">CGST</th>
                        <th className="text-right font-medium px-3 py-2">SGST</th>
                        <th className="text-right font-medium px-3 py-2">IGST</th>
                        <th className="text-right font-medium px-3 py-2">Total</th>
                        <th className="text-left font-medium px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {vouchersPreview.groups.map((g, idx) => {
                        const groupKey = `${g.voucherNumber}_${idx}`;
                        const hasErr =
                          g.action === 'error' ||
                          (g.action !== 'skip' && (g.errors.length > 0 || g.lines.length === 0));
                        const isSkipped = g.action === 'skip';
                        const isExpanded =
                          g.lines.length > 0 &&
                          (showItemDetails
                            ? !collapsedPreviewKeys.has(groupKey)
                            : collapsedPreviewKeys.has(groupKey));
                        return (
                          <React.Fragment key={groupKey}>
                            <tr
                              className={
                                hasErr
                                  ? 'bg-red-50/40'
                                  : isSkipped
                                    ? 'bg-amber-50/40 text-slate-500'
                                    : ''
                              }
                            >
                              <td className="px-2 py-2 text-center">
                                {g.lines.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => togglePreviewGroup(groupKey)}
                                    title={isExpanded ? 'Hide items' : 'Show items'}
                                    className="p-0.5 text-slate-500 hover:text-slate-900 rounded"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono font-medium text-slate-900 whitespace-nowrap">
                                {g.voucherNumber}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-600 whitespace-nowrap">
                                {formatDateDMY(g.date)}
                              </td>
                              <td className="px-3 py-2">
                                <div className="font-medium text-slate-900">{g.partyName}</div>
                                <div className="text-[11px] text-slate-500">
                                  {g.partyStateCode} · {g.partyStateName}
                                  {g.partyGstin ? ` · ${g.partyGstin}` : ''}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                                {g.supplyType === 'intra' ? 'Intra · CGST+SGST' : 'Inter · IGST'}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                                {g.lines.length}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                                {formatINR(g.taxableAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                                {formatINR(g.cgstAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                                {formatINR(g.sgstAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                                {formatINR(g.igstAmount)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                                {formatINR(g.totalAmount)}
                              </td>
                              <td className="px-3 py-2 font-medium">
                                {hasErr ? (
                                  <span className="text-red-700">
                                    {g.errors[0] || 'No valid line items'}
                                    {g.errors.length > 1 ? ` (+${g.errors.length - 1} more)` : ''}
                                  </span>
                                ) : isSkipped ? (
                                  <span className="text-amber-700">
                                    Skip · {g.duplicateReason || 'Already exists'}
                                  </span>
                                ) : g.createNewParty ? (
                                  <span className="text-blue-700">
                                    Ready{g.lines.length > 1 ? ` (${g.lines.length} items)` : ''} · New{' '}
                                    {mode === 'sales' ? 'Customer' : 'Supplier'}
                                  </span>
                                ) : (
                                  <span className="text-emerald-700">
                                    Ready{g.lines.length > 1 ? ` (${g.lines.length} items)` : ''}
                                  </span>
                                )}
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr className="bg-slate-50/70">
                                <td colSpan={12} className="px-6 py-2.5">
                                  <table className="w-full text-[11px] border border-slate-200 rounded bg-white">
                                    <thead className="bg-slate-100/80 text-slate-600 border-b border-slate-200">
                                      <tr>
                                        <th className="text-left font-medium px-2.5 py-1.5">Item</th>
                                        <th className="text-left font-medium px-2.5 py-1.5">SKU</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">Qty</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">Rate</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">Disc %</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">GST %</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">Taxable Amt</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">GST</th>
                                        <th className="text-right font-medium px-2.5 py-1.5">Line Total</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {g.lines.map((ln, lIdx) => (
                                        <tr key={`${groupKey}_ln_${lIdx}`}>
                                          <td className="px-2.5 py-1.5 font-medium text-slate-900">
                                            {ln.item.name}
                                          </td>
                                          <td className="px-2.5 py-1.5 font-mono text-slate-500">
                                            {ln.item.sku}
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-700">
                                            {formatNumber(ln.qty)} {ln.item.unit}
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-700">
                                            {formatINR(ln.rate)}
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-500">
                                            {ln.discountPct}%
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-500">
                                            {ln.gstRate}%
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                                            {formatINR(ln.taxableValue)}
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-600">
                                            {formatINR(ln.cgstAmount + ln.sgstAmount + ln.igstAmount)}
                                          </td>
                                          <td className="px-2.5 py-1.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                                            {formatINR(ln.lineTotal)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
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
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-red-700 font-medium">{submitError}</div>
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={busy || stats.readyCount === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              {busy
                ? 'Importing...'
                : `Import ${stats.readyCount} ${
                    stats.readyCount === 1 ? copy.entitySingular : copy.entityPlural
                  }`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
