import * as XLSX from 'xlsx';
import {
  Company,
  INDIAN_STATES,
  InventoryItem,
  Party,
  PaymentMode,
  SupplyType,
  Voucher,
} from '../types';
import { formatDateDMY, getTodayIso, round2 } from './accounting';

export type BulkImportMode = 'items' | 'sales' | 'purchases';

export interface ParsedItemImportRow {
  rowNum: number;
  sku: string;
  name: string;
  category: string;
  hsnCode: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  gstRate: number;
  openingStock: number;
  reorderLevel: number;
  existingItem?: InventoryItem;
  action: 'create' | 'update' | 'skip' | 'error';
  error?: string;
}

export interface ParsedVoucherLineInput {
  rowNum: number;
  item: InventoryItem;
  qty: number;
  rate: number;
  discountPct: number;
  gstRate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
}

export interface ParsedVoucherImportGroup {
  voucherNumber: string;
  voucherType: 'sales' | 'purchase';
  date: string;
  dueDate: string;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyStateCode: string;
  partyStateName: string;
  createNewParty: boolean;
  supplyType: SupplyType;
  paymentMode: PaymentMode;
  paidAmount: number;
  notes: string;
  lines: ParsedVoucherLineInput[];
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  totalAmount: number;
  errors: string[];
  rowNums: number[];
  action: 'create' | 'skip' | 'error';
  duplicateReason?: string;
  existingVoucherId?: string;
}

function detectDelimiter(headerLine: string): ',' | '\t' | ';' {
  let commas = 0;
  let tabs = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas += 1;
      else if (ch === '\t') tabs += 1;
      else if (ch === ';') semis += 1;
    }
  }
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas && semis > tabs) return ';';
  return ',';
}

export function parseSpreadsheetRows(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const firstNewline = clean.search(/\r?\n/);
  const firstLine = firstNewline >= 0 ? clean.slice(0, firstNewline) : clean;
  const delimiter = detectDelimiter(firstLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findCol(
  headers: string[],
  aliases: string[],
  fuzzyMatcher?: (normalizedHeader: string) => boolean,
): number {
  const normalized = headers.map(normHeader);
  for (const alias of aliases) {
    const idx = normalized.indexOf(normHeader(alias));
    if (idx >= 0) return idx;
  }
  if (fuzzyMatcher) {
    for (let i = 0; i < normalized.length; i++) {
      if (normalized[i] && fuzzyMatcher(normalized[i])) return i;
    }
  }
  return -1;
}

function findHeaderRowIndex(matrix: string[][], expectedAliases: string[]): number {
  const maxScan = Math.min(matrix.length, 10);
  const normExpected = new Set(expectedAliases.map(normHeader));
  let bestIdx = 0;
  let bestScore = -1;
  for (let r = 0; r < maxScan; r++) {
    let score = 0;
    for (const cell of matrix[r]) {
      const n = normHeader(cell || '');
      if (n && normExpected.has(n)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestScore >= 2 ? bestIdx : 0;
}

function parseNum(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  let cleaned = raw
    .trim()
    .replace(/(?:rs\.?|inr|₹|\/-|%)/gi, '')
    .replace(/[,\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '—') return fallback;
  const paren = cleaned.match(/^\((.+)\)$/);
  if (paren) cleaned = `-${paren[1]}`;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function findDateCol(
  headers: string[],
  aliases: string[],
  excludeAliases: string[] = [],
): number {
  const exact = findCol(headers, aliases);
  if (exact >= 0) return exact;
  const normalized = headers.map(normHeader);
  const excludes = excludeAliases.map(normHeader);
  for (let i = 0; i < normalized.length; i++) {
    const h = normalized[i];
    if (!h) continue;
    if (excludes.some((ex) => h.includes(ex))) continue;
    if (
      h.startsWith('date') ||
      h.startsWith('invoicedate') ||
      h.startsWith('billdate') ||
      h.startsWith('voucherdate') ||
      h.startsWith('entrydate') ||
      h === 'invdt' ||
      h === 'billdt' ||
      h === 'dt'
    ) {
      return i;
    }
  }
  return -1;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function makeValidIso(year: number, month: number, day: number): string {
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    return '';
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeDateInput(raw: string | undefined, fallback: string): string {
  const s = (raw || '').trim();
  if (!s) return fallback;

  // ISO date or ISO timestamp: YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    return makeValidIso(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  }

  // Indian DD-MM-YYYY, DD/MM/YYYY, or DD.MM.YYYY (also handles trailing time)
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s.*)?$/);
  if (dmy) {
    return makeValidIso(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  }

  // Short 2-digit year DD-MM-YY or DD/MM/YY
  const dmyShort = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (dmyShort) {
    return makeValidIso(2000 + Number(dmyShort[3]), Number(dmyShort[2]), Number(dmyShort[1]));
  }

  // DD-MMM-YYYY or DD MMM YYYY or DD-MMM-YY
  const dMonY = s.match(/^(\d{1,2})[\s/-]([A-Za-z]{3})[\s/-](\d{2,4})$/);
  if (dMonY) {
    const mon = MONTH_MAP[dMonY[2].toLowerCase()];
    if (mon) {
      const yNum = dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
      return makeValidIso(yNum, Number(mon), Number(dMonY[1]));
    }
  }

  // Excel serial date number (e.g. 46010)
  if (/^\d{4,6}(?:\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial >= 20000 && serial <= 80000) {
      const parsed = XLSX.SSF.parse_date_code(Math.floor(serial));
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return makeValidIso(parsed.y, parsed.m, parsed.d);
      }
    }
  }

  return '';
}

function resolveStateCode(
  rawState: string | undefined,
  gstin: string,
  defaultCode: string,
): { code: string; name: string } {
  const gstPrefix = gstin.length >= 2 && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : '';
  const candidate = (rawState || '').trim();
  if (candidate) {
    const byCode = INDIAN_STATES.find((s) => s.code === candidate.padStart(2, '0'));
    if (byCode) return byCode;
    const byName = INDIAN_STATES.find((s) => s.name.toLowerCase() === candidate.toLowerCase());
    if (byName) return byName;
  }
  if (gstPrefix) {
    const byGst = INDIAN_STATES.find((s) => s.code === gstPrefix);
    if (byGst) return byGst;
  }
  return INDIAN_STATES.find((s) => s.code === defaultCode) || INDIAN_STATES[0];
}

export function parseItemsImportText(
  rawText: string,
  existingItems: InventoryItem[],
  updateExisting: boolean,
): { rows: ParsedItemImportRow[]; headerError?: string } {
  const matrix = parseSpreadsheetRows(rawText);
  if (matrix.length < 2) {
    return {
      rows: [],
      headerError:
        matrix.length === 0
          ? 'Paste CSV rows or select a .csv file to preview.'
          : 'Expected a header row plus at least 1 product row.',
    };
  }

  const headerRowIdx = findHeaderRowIndex(matrix, [
    'sku',
    'itemcode',
    'itemname',
    'productname',
    'name',
    'hsncode',
    'hsn',
    'purchaseprice',
    'sellingprice',
    'gstrate',
    'openingstock',
  ]);
  if (headerRowIdx >= matrix.length - 1) {
    return {
      rows: [],
      headerError: 'Expected a header row plus at least 1 product row.',
    };
  }

  const headers = matrix[headerRowIdx];
  const colSku = findCol(headers, ['sku', 'itemcode', 'code', 'productcode']);
  const colName = findCol(headers, ['itemname', 'name', 'productname', 'product', 'description']);
  const colCat = findCol(headers, ['category', 'group']);
  const colHsn = findCol(headers, ['hsn', 'hsncode', 'sac']);
  const colUnit = findCol(headers, ['unit', 'uom']);
  const colCost = findCol(headers, ['purchaseprice', 'costprice', 'cost', 'buyprice']);
  const colSell = findCol(headers, ['sellingprice', 'saleprice', 'mrp', 'price', 'rate']);
  const colGst = findCol(headers, ['gst', 'gstrate', 'gstpct', 'taxrate', 'tax']);
  const colStock = findCol(headers, ['openingstock', 'stock', 'qty', 'quantity', 'currentstock']);
  const colReorder = findCol(headers, ['reorderlevel', 'reorder', 'minstock']);

  if (colName < 0) {
    return {
      rows: [],
      headerError: 'Missing required column: "Item Name" (or "Product Name").',
    };
  }

  const bySku = new Map(existingItems.map((it) => [it.sku.trim().toLowerCase(), it]));
  const seenSkus = new Set<string>();
  const parsed: ParsedItemImportRow[] = [];

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const cols = matrix[r];
    const rowNum = r + 1;
    const name = (cols[colName] || '').trim().slice(0, 160);
    let sku = colSku >= 0 ? (cols[colSku] || '').trim().slice(0, 40) : '';
    if (!sku && name) {
      sku = name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 20);
    }

    const category = (colCat >= 0 ? cols[colCat] : '')?.trim().slice(0, 80) || 'General';
    const hsnCode = (colHsn >= 0 ? cols[colHsn] : '')?.trim().slice(0, 12) || '9999';
    const unit = (colUnit >= 0 ? cols[colUnit] : '')?.trim().toUpperCase().slice(0, 16) || 'NOS';

    const purchasePrice = parseNum(colCost >= 0 ? cols[colCost] : undefined, 0);
    const sellingPrice = parseNum(colSell >= 0 ? cols[colSell] : undefined, 0);
    const gstRate = parseNum(colGst >= 0 ? cols[colGst] : undefined, 18);
    const openingStock = parseNum(colStock >= 0 ? cols[colStock] : undefined, 0);
    const reorderLevel = parseNum(colReorder >= 0 ? cols[colReorder] : undefined, 5);

    let error: string | undefined;
    if (!name) error = 'Item Name is required';
    else if (!sku) error = 'SKU is required';
    else if (seenSkus.has(sku.toLowerCase())) error = `Duplicate SKU "${sku}" in file`;
    else if (Number.isNaN(purchasePrice) || purchasePrice < 0) error = 'Invalid Purchase Price';
    else if (Number.isNaN(sellingPrice) || sellingPrice < 0) error = 'Invalid Selling Price';
    else if (Number.isNaN(gstRate) || gstRate < 0 || gstRate > 28) error = 'GST % must be 0–28';
    else if (Number.isNaN(openingStock) || openingStock < 0) error = 'Opening Stock must be >= 0';
    else if (Number.isNaN(reorderLevel) || reorderLevel < 0) error = 'Reorder Level must be >= 0';

    if (sku) seenSkus.add(sku.toLowerCase());
    const existingItem = sku ? bySku.get(sku.toLowerCase()) : undefined;

    let action: ParsedItemImportRow['action'] = 'create';
    if (error) {
      action = 'error';
    } else if (existingItem) {
      action = updateExisting ? 'update' : 'skip';
    }

    parsed.push({
      rowNum,
      sku,
      name,
      category,
      hsnCode,
      unit,
      purchasePrice: Number.isNaN(purchasePrice) ? 0 : round2(purchasePrice),
      sellingPrice: Number.isNaN(sellingPrice) ? 0 : round2(sellingPrice),
      gstRate: Number.isNaN(gstRate) ? 18 : round2(gstRate),
      openingStock: Number.isNaN(openingStock) ? 0 : round2(openingStock),
      reorderLevel: Number.isNaN(reorderLevel) ? 5 : round2(reorderLevel),
      existingItem,
      action,
      error,
    });
  }

  return { rows: parsed };
}

export function parseVouchersImportText(
  rawText: string,
  voucherType: 'sales' | 'purchase',
  company: Company,
  existingItems: InventoryItem[],
  existingParties: Party[],
  existingVouchers: Voucher[] = [],
  skipExistingDuplicates = true,
): { groups: ParsedVoucherImportGroup[]; headerError?: string } {
  const matrix = parseSpreadsheetRows(rawText);
  if (matrix.length < 2) {
    return {
      groups: [],
      headerError:
        matrix.length === 0
          ? 'Paste CSV rows or select a .csv file to preview.'
          : 'Expected a header row plus at least 1 line item row.',
    };
  }

  const headerRowIdx = findHeaderRowIndex(matrix, [
    'vouchernumber',
    'voucherno',
    'voucherserialno',
    'invoiceno',
    'invoicenumber',
    'billno',
    'billnumber',
    'date',
    'invoicedate',
    'billdate',
    'customername',
    'suppliername',
    'partyname',
    'skuoritemname',
    'sku',
    'itemname',
    'productname',
    'qty',
    'quantity',
    'rate',
    'price',
    'unitprice',
    'taxablevalue',
    'taxableamount',
    'taxableamt',
    'taxable',
    'cgst',
    'sgst',
    'igst',
  ]);
  if (headerRowIdx >= matrix.length - 1) {
    return {
      groups: [],
      headerError: 'Expected a header row plus at least 1 line item row.',
    };
  }

  const headers = matrix[headerRowIdx];
  const colVNum = findCol(headers, [
    'vouchernumber',
    'voucherno',
    'voucherserialno',
    'voucherserialnumber',
    'vouchersrno',
    'invoiceno',
    'invoicenumber',
    'invoiceserialno',
    'invoiceserialnumber',
    'invno',
    'invnumber',
    'billno',
    'billnumber',
    'billserialno',
    'billserialnumber',
    'serialno',
    'serialnumber',
    'docno',
    'documentno',
    'documentnumber',
    'voucher',
    'invoice',
    'bill',
  ]);
  const colDate = findDateCol(
    headers,
    [
      'date',
      'dateddmmyyyy',
      'dateyyyymmdd',
      'invoicedate',
      'invoicedateddmmyyyy',
      'invoicedateyyyymmdd',
      'billdate',
      'billdateddmmyyyy',
      'billdateyyyymmdd',
      'voucherdate',
      'invdate',
      'billdt',
    ],
    ['duedate'],
  );
  const colDue = findDateCol(headers, ['duedate', 'duedateddmmyyyy', 'duedateyyyymmdd', 'paymentdue']);
  const colParty = findCol(headers, [
    'customername',
    'customer',
    'suppliername',
    'supplier',
    'vendorname',
    'vendor',
    'partyname',
    'party',
    'buyername',
    'sellername',
  ]);
  const colState = findCol(headers, [
    'customerstatecode',
    'supplierstatecode',
    'partystatecode',
    'statecode',
    'placeofsupply',
    'pos',
    'state',
  ]);
  const colGstin = findCol(headers, ['customergstin', 'suppliergstin', 'partygstin', 'gstin', 'gstno']);
  const colSupply = findCol(headers, ['supplytype', 'supply']);
  const colItem = findCol(headers, [
    'skuoritemname',
    'sku',
    'itemcode',
    'productcode',
    'itemname',
    'productname',
    'particulars',
    'description',
    'product',
    'item',
  ]);
  const colQty = findCol(
    headers,
    ['qty', 'quantity', 'billedqty', 'itemqty', 'qtynos', 'qtypcs', 'units'],
    (h) => h.startsWith('qty') || h.startsWith('quantity'),
  );
  const colRate = findCol(
    headers,
    [
      'rate',
      'unitrate',
      'itemrate',
      'rateperunit',
      'price',
      'unitprice',
      'sellingrate',
      'sellingprice',
      'saleprice',
      'purchaserate',
      'purchaseprice',
      'costrate',
      'costprice',
      'basicrate',
      'basicprice',
      'baseprice',
      'rateinr',
      'raters',
      'priceinr',
      'pricers',
      'mrp',
    ],
    (h) =>
      (h.includes('rate') || h.includes('price')) &&
      !h.includes('gst') &&
      !h.includes('tax') &&
      !h.includes('disc'),
  );
  const colDisc = findCol(headers, ['discount', 'discountpct', 'disc', 'discpct']);
  const colGst = findCol(headers, ['gst', 'gstrate', 'gstpct', 'taxrate', 'taxpct', 'tax']);
  const colTaxable = findCol(
    headers,
    [
      'taxablevalue',
      'taxableamount',
      'taxableamt',
      'taxable',
      'assessablevalue',
      'assessableamount',
      'assessableamt',
      'taxabletotal',
      'nettaxable',
      'taxableprice',
      'itemtaxablevalue',
      'itemtaxableamount',
      'itemtaxable',
      'taxablevalueinr',
      'taxablevaluers',
      'taxableamountinr',
      'taxableamountrs',
      'taxableamtinr',
      'taxableamtrs',
      'basicvalue',
      'basicamount',
      'basicamt',
      'netvalue',
      'netamount',
      'netamt',
      'subtotal',
      'amount',
      'amt',
      'value',
    ],
    (h) =>
      (h.includes('taxable') || h.includes('assessable')) &&
      !h.includes('rate') &&
      !h.includes('pct'),
  );
  const colCgst = findCol(
    headers,
    ['cgst', 'cgstamount', 'cgstamt', 'inputcgst', 'outputcgst', 'cgstinr', 'cgstrs', 'centralgst'],
    (h) => h.includes('cgst') && !h.includes('rate') && !h.includes('pct') && !h.includes('percent'),
  );
  const colSgst = findCol(
    headers,
    ['sgst', 'sgstamount', 'sgstamt', 'inputsgst', 'outputsgst', 'sgstinr', 'sgstrs', 'stategst', 'utgst'],
    (h) =>
      (h.includes('sgst') || h.includes('utgst')) &&
      !h.includes('rate') &&
      !h.includes('pct') &&
      !h.includes('percent'),
  );
  const colIgst = findCol(
    headers,
    ['igst', 'igstamount', 'igstamt', 'inputigst', 'outputigst', 'igstinr', 'igstrs', 'integratedgst'],
    (h) => h.includes('igst') && !h.includes('rate') && !h.includes('pct') && !h.includes('percent'),
  );
  const colMode = findCol(headers, ['paymentmode', 'mode', 'payment']);
  const colPaid = findCol(headers, ['paidamount', 'paid']);
  const colNotes = findCol(headers, ['notes', 'remarks', 'narration']);

  if (colItem < 0 || colQty < 0) {
    return {
      groups: [],
      headerError: 'Missing required columns: "SKU or Item Name" and "Qty".',
    };
  }

  const today = getTodayIso();
  const itemBySku = new Map(existingItems.map((it) => [it.sku.trim().toLowerCase(), it]));
  const itemByName = new Map(existingItems.map((it) => [it.name.trim().toLowerCase(), it]));
  const partyByName = new Map(existingParties.map((p) => [p.name.trim().toLowerCase(), p]));
  const existingVoucherByNum = new Map<string, Voucher>();
  for (const v of existingVouchers) {
    if (v.status === 'void' || v.voucherType !== voucherType) continue;
    const k = v.voucherNumber.trim().toUpperCase();
    if (k && !existingVoucherByNum.has(k)) {
      existingVoucherByNum.set(k, v);
    }
  }

  let autoSeq = voucherType === 'sales' ? company.nextSalesSeq : company.nextPurchaseSeq;
  const prefix = voucherType === 'sales' ? 'INV' : 'PUR';

  const groupMap = new Map<string, ParsedVoucherImportGroup>();
  const explicitPartySet = new Set<string>();
  const explicitDateSet = new Set<string>();
  const groupOrder: string[] = [];

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const cols = matrix[r];
    const rowNum = r + 1;

    let vNum = colVNum >= 0 ? (cols[colVNum] || '').trim().slice(0, 40) : '';
    if (!vNum) {
      let candidate = `${prefix}-${String(autoSeq).padStart(4, '0')}`;
      while (
        existingVoucherByNum.has(candidate.toUpperCase()) ||
        groupMap.has(candidate.toUpperCase())
      ) {
        autoSeq += 1;
        candidate = `${prefix}-${String(autoSeq).padStart(4, '0')}`;
      }
      vNum = candidate;
      autoSeq += 1;
    }

    const rawItemRef = (cols[colItem] || '').trim();
    const matchedItem =
      itemBySku.get(rawItemRef.toLowerCase()) || itemByName.get(rawItemRef.toLowerCase());

    const qty = parseNum(cols[colQty], NaN);
    const defaultRate = matchedItem
      ? voucherType === 'sales'
        ? matchedItem.sellingPrice
        : matchedItem.purchasePrice
      : 0;
    const rawRateCell = colRate >= 0 ? (cols[colRate] || '').trim() : '';
    const hasExplicitRate = rawRateCell.length > 0;
    const rate = parseNum(hasExplicitRate ? rawRateCell : undefined, defaultRate);
    const discountPct = parseNum(colDisc >= 0 ? cols[colDisc] : undefined, 0);
    const gstRate = parseNum(
      colGst >= 0 ? cols[colGst] : undefined,
      matchedItem ? matchedItem.gstRate : 18,
    );

    const rawDateCell = colDate >= 0 ? (cols[colDate] || '').trim() : '';
    const parsedDate = normalizeDateInput(rawDateCell, today);
    const parsedDue = normalizeDateInput(
      colDue >= 0 ? cols[colDue] : undefined,
      parsedDate || today,
    );

    const rawParty = colParty >= 0 ? (cols[colParty] || '').trim().slice(0, 160) : '';
    const defaultPartyName = voucherType === 'sales' ? 'Walk-in Customer' : 'Cash Supplier';
    const partyName = rawParty || defaultPartyName;
    const matchedParty = partyByName.get(partyName.toLowerCase());

    const rawGstin =
      (colGstin >= 0 ? (cols[colGstin] || '').trim().toUpperCase().slice(0, 15) : '') ||
      matchedParty?.gstin ||
      '';
    const stateObj = matchedParty
      ? { code: matchedParty.stateCode, name: matchedParty.stateName }
      : resolveStateCode(
          colState >= 0 ? cols[colState] : undefined,
          rawGstin,
          company.stateCode,
        );

    const rawSupply = colSupply >= 0 ? (cols[colSupply] || '').trim().toLowerCase() : '';
    const supplyType: SupplyType =
      rawSupply === 'inter' || rawSupply === 'igst'
        ? 'inter'
        : rawSupply === 'intra' || rawSupply === 'cgst'
          ? 'intra'
          : stateObj.code === company.stateCode
            ? 'intra'
            : 'inter';

    const rawMode = colMode >= 0 ? (cols[colMode] || '').trim().toLowerCase() : '';
    const paymentMode: PaymentMode =
      rawMode === 'cash' || rawMode === 'bank' || rawMode === 'credit' ? rawMode : 'bank';

    const rawTaxableCell = colTaxable >= 0 ? (cols[colTaxable] || '').trim() : '';
    const rawCgstCell = colCgst >= 0 ? (cols[colCgst] || '').trim() : '';
    const rawSgstCell = colSgst >= 0 ? (cols[colSgst] || '').trim() : '';
    const rawIgstCell = colIgst >= 0 ? (cols[colIgst] || '').trim() : '';
    const hasExplicitTaxable = rawTaxableCell.length > 0;
    const explicitTaxable = hasExplicitTaxable ? parseNum(rawTaxableCell, NaN) : NaN;
    const hasExplicitTax =
      rawCgstCell.length > 0 || rawSgstCell.length > 0 || rawIgstCell.length > 0;
    const explicitCgst = rawCgstCell.length > 0 ? parseNum(rawCgstCell, NaN) : 0;
    const explicitSgst = rawSgstCell.length > 0 ? parseNum(rawSgstCell, NaN) : 0;
    const explicitIgst = rawIgstCell.length > 0 ? parseNum(rawIgstCell, NaN) : 0;

    const paidInput = parseNum(colPaid >= 0 ? cols[colPaid] : undefined, -1);
    const notes = colNotes >= 0 ? (cols[colNotes] || '').trim().slice(0, 500) : '';

    const key = vNum.toUpperCase();
    let grp = groupMap.get(key);
    if (!grp) {
      grp = {
        voucherNumber: vNum,
        voucherType,
        date: parsedDate || today,
        dueDate: parsedDue || parsedDate || today,
        partyId: matchedParty?.id || '',
        partyName: matchedParty?.name || partyName,
        partyGstin: rawGstin,
        partyStateCode: stateObj.code,
        partyStateName: stateObj.name,
        createNewParty: !matchedParty && Boolean(rawParty),
        supplyType,
        paymentMode,
        paidAmount: paidInput >= 0 ? round2(paidInput) : -1,
        notes,
        lines: [],
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        taxAmount: 0,
        totalAmount: 0,
        errors: [],
        rowNums: [],
        action: 'create',
      };
      groupMap.set(key, grp);
      groupOrder.push(key);
      if (rawParty) explicitPartySet.add(key);
      if (rawDateCell) explicitDateSet.add(key);
    } else {
      if (rawDateCell && parsedDate) {
        if (explicitDateSet.has(key) && parsedDate !== grp.date) {
          grp.errors.push(
            `Row ${rowNum}: Voucher "${vNum}" has conflicting date (${formatDateDMY(parsedDate)} vs ${formatDateDMY(grp.date)}). Keep the same Date for multi-item rows or use a different Voucher Number.`,
          );
        } else if (!explicitDateSet.has(key)) {
          grp.date = parsedDate;
          if (!colDue || !(cols[colDue] || '').trim()) {
            grp.dueDate = parsedDue || parsedDate;
          }
          explicitDateSet.add(key);
        }
      }
      if (rawParty) {
        const resolvedRowParty = matchedParty?.name || partyName;
        if (
          explicitPartySet.has(key) &&
          resolvedRowParty.toLowerCase() !== grp.partyName.toLowerCase()
        ) {
          grp.errors.push(
            `Row ${rowNum}: Voucher "${vNum}" has conflicting ${voucherType === 'sales' ? 'Customer' : 'Supplier'} ("${resolvedRowParty}" vs "${grp.partyName}").`,
          );
        } else if (!explicitPartySet.has(key)) {
          grp.partyId = matchedParty?.id || '';
          grp.partyName = resolvedRowParty;
          grp.partyGstin = rawGstin;
          grp.partyStateCode = stateObj.code;
          grp.partyStateName = stateObj.name;
          grp.createNewParty = !matchedParty;
          explicitPartySet.add(key);
        }
      }
      if (!grp.notes && notes) grp.notes = notes;
      if (grp.paidAmount < 0 && paidInput >= 0) grp.paidAmount = round2(paidInput);
    }
    grp.rowNums.push(rowNum);

    if (!parsedDate) {
      grp.errors.push(`Row ${rowNum}: Invalid date (use DD-MM-YYYY or YYYY-MM-DD)`);
    }
    if (!matchedItem) {
      grp.errors.push(`Row ${rowNum}: Item/SKU "${rawItemRef || '(blank)'}" not found in Inventory`);
    }
    if (Number.isNaN(qty) || qty <= 0) {
      grp.errors.push(`Row ${rowNum}: Qty must be greater than 0`);
    }
    if (Number.isNaN(rate) || rate < 0) {
      grp.errors.push(`Row ${rowNum}: Rate must be >= 0`);
    }
    if (Number.isNaN(discountPct) || discountPct < 0 || discountPct > 100) {
      grp.errors.push(`Row ${rowNum}: Discount % must be 0–100`);
    }
    if (Number.isNaN(gstRate) || gstRate < 0 || gstRate > 28) {
      grp.errors.push(`Row ${rowNum}: GST % must be 0–28`);
    }
    if (hasExplicitTaxable && (Number.isNaN(explicitTaxable) || explicitTaxable < 0)) {
      grp.errors.push(`Row ${rowNum}: Taxable Value must be >= 0`);
    }
    if (
      Number.isNaN(explicitCgst) ||
      explicitCgst < 0 ||
      Number.isNaN(explicitSgst) ||
      explicitSgst < 0 ||
      Number.isNaN(explicitIgst) ||
      explicitIgst < 0
    ) {
      grp.errors.push(`Row ${rowNum}: CGST, SGST, and IGST must be >= 0`);
    }

    if (
      matchedItem &&
      qty > 0 &&
      !Number.isNaN(rate) &&
      rate >= 0 &&
      (!hasExplicitTaxable || (!Number.isNaN(explicitTaxable) && explicitTaxable >= 0)) &&
      !Number.isNaN(explicitCgst) &&
      !Number.isNaN(explicitSgst) &&
      !Number.isNaN(explicitIgst) &&
      explicitCgst >= 0 &&
      explicitSgst >= 0 &&
      explicitIgst >= 0
    ) {
      const safeDisc = Number.isNaN(discountPct) ? 0 : Math.min(100, Math.max(0, round2(discountPct)));
      let safeGst = Number.isNaN(gstRate) ? matchedItem.gstRate : Math.min(28, Math.max(0, round2(gstRate)));
      const gross = round2(qty * rate);
      const disc = round2(gross * (safeDisc / 100));
      const calcTaxable = round2(gross - disc);
      const taxableValue = hasExplicitTaxable ? round2(explicitTaxable) : calcTaxable;

      // Reconcile unit rate when Taxable Value was imported explicitly without Rate (or with Rate = 0)
      let effectiveRate = round2(rate);
      if (hasExplicitTaxable && (!hasExplicitRate || effectiveRate === 0) && taxableValue > 0) {
        const discFactor = 1 - safeDisc / 100;
        if (qty > 0 && discFactor > 0) {
          effectiveRate = round2(taxableValue / (qty * discFactor));
        }
      }

      let lineCgst = 0;
      let lineSgst = 0;
      let lineIgst = 0;

      if (hasExplicitTax) {
        lineCgst = round2(explicitCgst);
        lineSgst = round2(explicitSgst);
        lineIgst = round2(explicitIgst);
        if (!rawSupply) {
          if (lineIgst > 0 && lineCgst === 0 && lineSgst === 0) grp.supplyType = 'inter';
          else if ((lineCgst > 0 || lineSgst > 0) && lineIgst === 0 && grp.lines.length === 0) {
            grp.supplyType = 'intra';
          }
        }
        if ((colGst < 0 || !(cols[colGst] || '').trim()) && taxableValue > 0) {
          safeGst = Math.min(
            28,
            Math.max(0, round2(((lineCgst + lineSgst + lineIgst) / taxableValue) * 100)),
          );
        }
      } else {
        const gstAmt = round2(taxableValue * (safeGst / 100));
        lineCgst = grp.supplyType === 'intra' ? round2(gstAmt / 2) : 0;
        lineSgst = grp.supplyType === 'intra' ? round2(gstAmt - lineCgst) : 0;
        lineIgst = grp.supplyType === 'inter' ? gstAmt : 0;
      }

      const lineTotal = round2(taxableValue + lineCgst + lineSgst + lineIgst);

      grp.lines.push({
        rowNum,
        item: matchedItem,
        qty: round2(qty),
        rate: effectiveRate,
        discountPct: safeDisc,
        gstRate: safeGst,
        taxableValue,
        cgstAmount: lineCgst,
        sgstAmount: lineSgst,
        igstAmount: lineIgst,
        lineTotal,
      });

      grp.taxableAmount = round2(grp.taxableAmount + taxableValue);
      grp.cgstAmount = round2(grp.cgstAmount + lineCgst);
      grp.sgstAmount = round2(grp.sgstAmount + lineSgst);
      grp.igstAmount = round2(grp.igstAmount + lineIgst);
      grp.taxAmount = round2(grp.taxAmount + lineCgst + lineSgst + lineIgst);
      grp.totalAmount = round2(grp.totalAmount + lineTotal);
    }
  }

  const groups = groupOrder.map((k) => {
    const g = groupMap.get(k)!;
    if (g.paidAmount < 0) {
      g.paidAmount = g.paymentMode === 'credit' ? 0 : g.totalAmount;
    } else if (g.paymentMode === 'credit') {
      g.paidAmount = Math.min(g.totalAmount, g.paidAmount);
    } else {
      g.paidAmount = g.totalAmount;
    }

    const existing = existingVoucherByNum.get(g.voucherNumber.trim().toUpperCase());
    if (existing) {
      g.existingVoucherId = existing.id;
      g.duplicateReason =
        existing.date === g.date
          ? `Already exists (${formatDateDMY(existing.date)})`
          : `Voucher # exists (${formatDateDMY(existing.date)})`;
      g.action =
        g.errors.length > 0 || g.lines.length === 0
          ? 'error'
          : skipExistingDuplicates
            ? 'skip'
            : 'create';
    } else {
      g.action = g.errors.length > 0 || g.lines.length === 0 ? 'error' : 'create';
    }

    return g;
  });

  return { groups };
}

type SheetCell = string | number | { t: 'n'; v: number; f: string };

function unwrapCellValue(val: SheetCell): string | number {
  if (val !== null && typeof val === 'object') {
    return val.v;
  }
  return val;
}

function csvEscapeCell(val: SheetCell): string {
  const str = String(unwrapCellValue(val) ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function makeTaxCells(
  rowIndexOneBased: number,
  companyStateCode: string,
  qty: number,
  rate: number,
  discPct: number,
  gstPct: number,
  isInterState: boolean,
): [SheetCell, SheetCell, SheetCell, SheetCell] {
  const taxable = round2(round2(qty * rate) * (1 - discPct / 100));
  const gstAmt = round2(taxable * (gstPct / 100));
  const cgst = isInterState ? 0 : round2(gstAmt / 2);
  const sgst = isInterState ? 0 : round2(gstAmt - cgst);
  const igst = isInterState ? gstAmt : 0;
  const r = rowIndexOneBased;
  return [
    { t: 'n', v: taxable, f: `ROUND(G${r}*H${r}*(1-I${r}/100),2)` },
    {
      t: 'n',
      v: cgst,
      f: `IF(OR(D${r}="",TEXT(D${r},"00")="${companyStateCode}"),ROUND(K${r}*J${r}/200,2),0)`,
    },
    {
      t: 'n',
      v: sgst,
      f: `IF(OR(D${r}="",TEXT(D${r},"00")="${companyStateCode}"),ROUND(K${r}*J${r}/100,2)-L${r},0)`,
    },
    {
      t: 'n',
      v: igst,
      f: `IF(OR(D${r}="",TEXT(D${r},"00")="${companyStateCode}"),0,ROUND(K${r}*J${r}/100,2))`,
    },
  ];
}

function getSampleSheetData(
  mode: BulkImportMode,
  company: Company,
  items: InventoryItem[],
): {
  baseName: string;
  sheetName: string;
  rows: SheetCell[][];
  instructions: SheetCell[][];
} {
  const todayIso = getTodayIso();
  const todayDmy = formatDateDMY(todayIso);

  if (mode === 'items') {
    return {
      baseName: 'ledgergrid-items-template',
      sheetName: 'Items',
      rows: [
        [
          'SKU',
          'Item Name',
          'Category',
          'HSN Code',
          'Unit',
          'Purchase Price',
          'Selling Price',
          'GST %',
          'Opening Stock',
          'Reorder Level',
        ],
        ['MOU-LOG-M185', 'Logitech M185 Wireless Mouse', 'Peripherals', '8471', 'NOS', 520, 750, 18, 25, 5],
        ['CAB-HDMI-2M', 'High Speed HDMI Cable 2M', 'Accessories', '8544', 'PCS', 140, 290, 18, 50, 10],
      ],
      instructions: [
        ['Column', 'Required', 'Notes'],
        ['SKU', 'Optional (Recommended)', 'Unique item code (max 40 chars). Auto-generated from Item Name if blank.'],
        ['Item Name', 'Yes', 'Product name or description (max 160 chars).'],
        ['Category', 'Optional', 'Defaults to General.'],
        ['HSN Code', 'Optional', 'Defaults to 9999 if left blank.'],
        ['Unit', 'Optional', 'Unit code such as NOS, PCS, BOX, KG. Defaults to NOS.'],
        ['Purchase Price', 'Optional', 'Cost price in INR (defaults to 0).'],
        ['Selling Price', 'Optional', 'Selling price in INR (defaults to 0).'],
        ['GST %', 'Optional', '0 to 28 (defaults to 18).'],
        ['Opening Stock', 'Optional', 'Initial quantity on hand (defaults to 0).'],
        ['Reorder Level', 'Optional', 'Low stock alert threshold (defaults to 5).'],
      ],
    };
  }

  const sampleSku1 = items[0]?.sku || 'LAP-DEL-5430';
  const sampleRate1 =
    mode === 'sales' ? items[0]?.sellingPrice || 58500 : items[0]?.purchasePrice || 48000;
  const sampleGst1 = items[0]?.gstRate ?? 18;
  const sampleSku2 = items[1]?.sku || sampleSku1;
  const sampleRate2 =
    mode === 'sales' ? items[1]?.sellingPrice || sampleRate1 : items[1]?.purchasePrice || sampleRate1;
  const sampleGst2 = items[1]?.gstRate ?? sampleGst1;
  const interStateCode = company.stateCode === '29' ? '27' : '29';

  if (mode === 'sales') {
    const inv1 = `INV-${String(company.nextSalesSeq).padStart(4, '0')}`;
    const inv2 = `INV-${String(company.nextSalesSeq + 1).padStart(4, '0')}`;
    const t2 = makeTaxCells(2, company.stateCode, 2, sampleRate1, 0, sampleGst1, false);
    const t3 = makeTaxCells(3, company.stateCode, 1, sampleRate2, 5, sampleGst2, false);
    const t4 = makeTaxCells(4, company.stateCode, 1, sampleRate1, 0, sampleGst1, true);
    return {
      baseName: 'ledgergrid-sales-template',
      sheetName: 'Sales Invoices',
      rows: [
        [
          'Voucher Number',
          'Date (DD-MM-YYYY)',
          'Customer Name',
          'Customer State Code',
          'Customer GSTIN',
          'SKU or Item Name',
          'Qty',
          'Rate',
          'Discount %',
          'GST %',
          'Taxable Value',
          'CGST',
          'SGST',
          'IGST',
          'Payment Mode',
          'Paid Amount',
          'Notes',
        ],
        [inv1, todayDmy, 'Apex Traders', company.stateCode, '', sampleSku1, 2, sampleRate1, 0, sampleGst1, ...t2, 'bank', '', 'Bulk imported sale'],
        [inv1, todayDmy, 'Apex Traders', company.stateCode, '', sampleSku2, 1, sampleRate2, 5, sampleGst2, ...t3, 'bank', '', 'Multi-line example'],
        [inv2, todayDmy, 'Metro Retail LLP', interStateCode, '', sampleSku1, 1, sampleRate1, 0, sampleGst1, ...t4, 'credit', 0, 'Inter-state credit invoice'],
      ],
      instructions: [
        ['Column', 'Required', 'Notes'],
        ['Voucher Number', 'Optional', 'Repeat the exact same Voucher Number and Date on each item row to group multiple items into 1 invoice without creating duplicates. Existing Voucher Numbers in your register are automatically skipped.'],
        ['Date (DD-MM-YYYY)', 'Optional', 'Supports DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, or native Excel Date cells. Defaults to today.'],
        ['Customer Name', 'Optional', 'Matches existing party or auto-creates a new Customer. Defaults to Walk-in Customer.'],
        ['Customer State Code', 'Optional', '2-digit GST state code (e.g. 27, 29) or state name. Defaults to company state.'],
        ['Customer GSTIN', 'Optional', '15-character GSTIN (if provided, state is auto-detected from first 2 digits).'],
        ['SKU or Item Name', 'Yes', 'Must match an existing SKU or Product Name in Inventory & Stock.'],
        ['Qty', 'Yes', 'Quantity sold (> 0).'],
        ['Rate', 'Optional', 'Unit selling rate. Defaults to the item selling price in Inventory.'],
        ['Discount %', 'Optional', '0 to 100 (defaults to 0).'],
        ['GST %', 'Optional', '0 to 28. Defaults to the item GST % in Inventory.'],
        ['Taxable Value', 'Optional', 'Auto-calculated from Qty, Rate, Discount % (supports formula or explicit value).'],
        ['CGST', 'Optional', 'Central GST for intra-state invoices (auto-calculated if blank).'],
        ['SGST', 'Optional', 'State GST for intra-state invoices (auto-calculated if blank).'],
        ['IGST', 'Optional', 'Integrated GST for inter-state invoices (auto-calculated if blank).'],
        ['Payment Mode', 'Optional', 'bank, cash, or credit (defaults to bank).'],
        ['Paid Amount', 'Optional', 'For credit invoices, enter partial advance paid or 0.'],
        ['Notes', 'Optional', 'Invoice remarks or PO reference.'],
      ],
    };
  }

  const pur1 = `PUR-${String(company.nextPurchaseSeq).padStart(4, '0')}`;
  const pur2 = `PUR-${String(company.nextPurchaseSeq + 1).padStart(4, '0')}`;
  const p2 = makeTaxCells(2, company.stateCode, 5, sampleRate1, 0, sampleGst1, false);
  const p3 = makeTaxCells(3, company.stateCode, 10, sampleRate2, 0, sampleGst2, false);
  const p4 = makeTaxCells(4, company.stateCode, 2, sampleRate1, 0, sampleGst1, true);
  return {
    baseName: 'ledgergrid-purchases-template',
    sheetName: 'Purchase Bills',
    rows: [
      [
        'Bill Number',
        'Date (DD-MM-YYYY)',
        'Supplier Name',
        'Supplier State Code',
        'Supplier GSTIN',
        'SKU or Item Name',
        'Qty',
        'Rate',
        'Discount %',
        'GST %',
        'Taxable Value',
        'CGST',
        'SGST',
        'IGST',
        'Payment Mode',
        'Paid Amount',
        'Notes',
      ],
      [pur1, todayDmy, 'Global Wholesale Distributors', company.stateCode, '', sampleSku1, 5, sampleRate1, 0, sampleGst1, ...p2, 'bank', '', 'Bulk stock purchase'],
      [pur1, todayDmy, 'Global Wholesale Distributors', company.stateCode, '', sampleSku2, 10, sampleRate2, 0, sampleGst2, ...p3, 'bank', '', 'Multi-line purchase bill'],
      [pur2, todayDmy, 'National Tech Imports', interStateCode, '', sampleSku1, 2, sampleRate1, 0, sampleGst1, ...p4, 'credit', 0, 'Inter-state IGST purchase'],
    ],
    instructions: [
      ['Column', 'Required', 'Notes'],
      ['Bill Number', 'Optional', 'Repeat the exact same Bill Number and Date on each item row to group multiple items into 1 bill without creating duplicates. Existing Bill Numbers in your register are automatically skipped.'],
      ['Date (DD-MM-YYYY)', 'Optional', 'Supports DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, or native Excel Date cells. Defaults to today.'],
      ['Supplier Name', 'Optional', 'Matches existing party or auto-creates a new Supplier. Defaults to Cash Supplier.'],
      ['Supplier State Code', 'Optional', '2-digit GST state code (e.g. 27, 29) or state name. Defaults to company state.'],
      ['Supplier GSTIN', 'Optional', '15-character GSTIN (if provided, state is auto-detected from first 2 digits).'],
      ['SKU or Item Name', 'Yes', 'Must match an existing SKU or Product Name in Inventory & Stock.'],
      ['Qty', 'Yes', 'Quantity purchased (> 0). Adds to inventory stock automatically.'],
      ['Rate', 'Optional', 'Unit purchase cost. Defaults to the item purchase price in Inventory.'],
      ['Discount %', 'Optional', '0 to 100 (defaults to 0).'],
      ['GST %', 'Optional', '0 to 28. Defaults to the item GST % in Inventory.'],
      ['Taxable Value', 'Optional', 'Auto-calculated from Qty, Rate, Discount % (supports formula or explicit value).'],
      ['CGST', 'Optional', 'Input CGST for intra-state bills (auto-calculated if blank).'],
      ['SGST', 'Optional', 'Input SGST for intra-state bills (auto-calculated if blank).'],
      ['IGST', 'Optional', 'Input IGST for inter-state bills (auto-calculated if blank).'],
      ['Payment Mode', 'Optional', 'bank, cash, or credit (defaults to bank).'],
      ['Paid Amount', 'Optional', 'For credit bills, enter partial amount paid or 0.'],
      ['Notes', 'Optional', 'Bill remarks or GRN reference.'],
    ],
  };
}

export function getSampleCsvTemplate(
  mode: BulkImportMode,
  company: Company,
  items: InventoryItem[],
): { filename: string; content: string } {
  const sample = getSampleSheetData(mode, company, items);
  return {
    filename: `${sample.baseName}.csv`,
    content: sample.rows.map((row) => row.map(csvEscapeCell).join(',')).join('\n'),
  };
}

function autoFitColumns(rows: SheetCell[][]): { wch: number }[] {
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const widths: { wch: number }[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = 10;
    for (const r of rows) {
      const len = String(unwrapCellValue(r[c] ?? '')).length;
      if (len > maxLen) maxLen = len;
    }
    widths.push({ wch: Math.min(48, maxLen + 4) });
  }
  return widths;
}

export function getSampleExcelTemplate(
  mode: BulkImportMode,
  company: Company,
  items: InventoryItem[],
): { filename: string; data: Uint8Array } {
  const sample = getSampleSheetData(mode, company, items);
  const wb = XLSX.utils.book_new();

  const mainSheet = XLSX.utils.aoa_to_sheet(sample.rows);
  mainSheet['!cols'] = autoFitColumns(sample.rows);
  XLSX.utils.book_append_sheet(wb, mainSheet, sample.sheetName);

  const guideSheet = XLSX.utils.aoa_to_sheet(sample.instructions);
  guideSheet['!cols'] = autoFitColumns(sample.instructions);
  XLSX.utils.book_append_sheet(wb, guideSheet, 'Instructions');

  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer | Uint8Array;
  return {
    filename: `${sample.baseName}.xlsx`,
    data: out instanceof Uint8Array ? out : new Uint8Array(out),
  };
}

export async function extractTextFromSpreadsheetFile(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  const isExcel =
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.xlsm') ||
    lower.endsWith('.ods');

  if (!isExcel) {
    return file.text();
  }

  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  const targetSheetName =
    wb.SheetNames.find((name) => {
      const s = wb.Sheets[name];
      return Boolean(s && s['!ref']);
    }) || wb.SheetNames[0];
  if (!targetSheetName) return '';

  const ws = wb.Sheets[targetSheetName];
  const ref = ws['!ref'];
  if (!ref) return '';

  const range = XLSX.utils.decode_range(ref);
  const normalizedLines: string[] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    const cells: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr] as XLSX.CellObject | undefined;
      if (!cell) {
        cells.push('');
        continue;
      }
      if (cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
        // Shift +12h before UTC ISO slice to prevent midnight timezone off-by-one issues
        cells.push(new Date(cell.v.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10));
      } else if (cell.v !== undefined && cell.v !== null) {
        cells.push(String(cell.v).trim());
      } else if (cell.w !== undefined && cell.w !== null) {
        cells.push(String(cell.w).trim());
      } else {
        cells.push('');
      }
    }
    if (cells.some((val) => val.length > 0)) {
      normalizedLines.push(cells.map(csvEscapeCell).join(','));
    }
  }

  return normalizedLines.join('\n');
}
