import {
  Company,
  GstFiling,
  InventoryItem,
  Party,
  PaymentMode,
  SupplyType,
  Terminal,
  Voucher,
  VoucherLine,
} from '../types';
import { round2 } from '../utils/accounting';
import { ParsedItemImportRow, ParsedVoucherImportGroup } from '../utils/csvImport';

const STORAGE_KEY = 'ledgergrid_offline_workspace_v1';
const OFFLINE_MODE_KEY = 'ledgergrid_offline_mode_enabled';
const OFFLINE_ACTIVE_COMPANY_KEY = 'ledgergrid_offline_active_company';

export interface OfflineCompanyBundle {
  company: Company;
  items: InventoryItem[];
  parties: Party[];
  vouchers: Voucher[];
  voucherLines: VoucherLine[];
  gstFilings: GstFiling[];
  terminals: Terminal[];
}

interface OfflineStoreState {
  companies: Record<string, OfflineCompanyBundle>;
}

const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore subscriber callback error
    }
  });
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function isOfflineCompanyId(companyId?: string | null): boolean {
  return Boolean(companyId && companyId.startsWith('LOCAL_'));
}

export function isOfflineModeEnabled(): boolean {
  try {
    return localStorage.getItem(OFFLINE_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setOfflineModeEnabled(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.setItem(OFFLINE_MODE_KEY, 'true');
    } else {
      localStorage.removeItem(OFFLINE_MODE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getOfflineActiveCompanyId(): string | null {
  try {
    return localStorage.getItem(OFFLINE_ACTIVE_COMPANY_KEY);
  } catch {
    return null;
  }
}

export function setOfflineActiveCompanyId(companyId: string | null): void {
  try {
    if (companyId) {
      localStorage.setItem(OFFLINE_ACTIVE_COMPANY_KEY, companyId);
    } else {
      localStorage.removeItem(OFFLINE_ACTIVE_COMPANY_KEY);
    }
  } catch {
    // ignore
  }
}

function loadStore(): OfflineStoreState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { companies: {} };
    const parsed = JSON.parse(raw) as OfflineStoreState;
    if (!parsed || typeof parsed.companies !== 'object') return { companies: {} };
    return parsed;
  } catch {
    return { companies: {} };
  }
}

function saveStore(state: OfflineStoreState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  notifyListeners();
}

export function listOfflineCompanies(): Company[] {
  const store = loadStore();
  return Object.values(store.companies).map((b) => b.company);
}

export function getOfflineCompanyBundle(companyId: string): OfflineCompanyBundle | null {
  const store = loadStore();
  return store.companies[companyId] || null;
}

export function subscribeOfflineWorkspace(
  companyId: string,
  onUpdate: (bundle: OfflineCompanyBundle | null) => void,
): () => void {
  const emit = () => {
    onUpdate(getOfflineCompanyBundle(companyId));
  };
  emit();
  listeners.add(emit);
  const handleStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) emit();
  };
  window.addEventListener('storage', handleStorage);
  return () => {
    listeners.delete(emit);
    window.removeEventListener('storage', handleStorage);
  };
}

export function createOfflineCompanyWorkspace(payload: {
  name: string;
  gstin: string;
  stateCode: string;
  stateName: string;
  address: string;
  phone: string;
  email: string;
  financialYear: string;
  openingCash: number;
  openingBank: number;
  terminalName: string;
}): Company {
  const companyId = makeId('LOCAL_CMP');
  const openingCapital = round2(payload.openingCash + payload.openingBank);
  const nowIso = new Date().toISOString();

  const company: Company = {
    id: companyId,
    ownerId: 'offline-local-owner',
    name: payload.name.trim().slice(0, 160),
    gstin: payload.gstin.trim().toUpperCase().slice(0, 15),
    stateCode: payload.stateCode.slice(0, 2),
    stateName: payload.stateName.slice(0, 64),
    address: payload.address.trim().slice(0, 300),
    phone: payload.phone.trim().slice(0, 24),
    email: payload.email.trim().slice(0, 120),
    financialYear: payload.financialYear.trim().slice(0, 16),
    openingCash: Math.max(0, round2(payload.openingCash)),
    openingBank: round2(payload.openingBank),
    openingCapital,
    nextSalesSeq: 1,
    nextPurchaseSeq: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const store = loadStore();
  store.companies[companyId] = {
    company,
    items: [],
    parties: [],
    vouchers: [],
    voucherLines: [],
    gstFilings: [],
    terminals: [
      {
        id: 'LOCAL_PC_1',
        terminalId: 'LOCAL_PC_1',
        name: payload.terminalName.trim().slice(0, 80) || 'Offline-Windows-PC',
        platform: 'Windows Offline Desktop',
        operatorUid: 'offline-local-owner',
        operatorName: 'Local Administrator',
        lastSyncAt: nowIso,
      },
    ],
  };
  saveStore(store);
  setOfflineModeEnabled(true);
  setOfflineActiveCompanyId(companyId);
  return company;
}

export function deleteOfflineCompanyWorkspace(companyId: string): {
  remainingCompanies: Company[];
  nextActiveCompanyId: string | null;
} {
  const store = loadStore();
  if (store.companies[companyId]) {
    delete store.companies[companyId];
    saveStore(store);
  }
  const remainingCompanies = Object.values(store.companies).map((b) => b.company);
  const currentActive = getOfflineActiveCompanyId();
  let nextActiveCompanyId =
    currentActive && store.companies[currentActive] ? currentActive : remainingCompanies[0]?.id || null;

  if (remainingCompanies.length === 0) {
    nextActiveCompanyId = null;
    setOfflineActiveCompanyId(null);
    setOfflineModeEnabled(false);
  } else {
    setOfflineActiveCompanyId(nextActiveCompanyId);
  }

  return { remainingCompanies, nextActiveCompanyId };
}

export function offlineRegisterTerminal(companyId: string, terminalName: string): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const tid = localStorage.getItem('ledgergrid_terminal_id') || 'LOCAL_PC_1';
  const nowIso = new Date().toISOString();
  const existingIdx = bundle.terminals.findIndex((t) => t.id === tid);
  const entry: Terminal = {
    id: tid,
    terminalId: tid,
    name: terminalName.trim().slice(0, 80) || 'Offline-Windows-PC',
    platform: navigator.userAgent.includes('Windows')
      ? 'Windows Offline Desktop'
      : 'Local Offline Workstation',
    operatorUid: 'offline-local-owner',
    operatorName: 'Local Operator',
    lastSyncAt: nowIso,
  };
  if (existingIdx >= 0) {
    bundle.terminals[existingIdx] = entry;
  } else {
    bundle.terminals.push(entry);
  }
  saveStore(store);
}

export function offlineUpdateCompanySettings(
  companyId: string,
  updates: {
    name: string;
    gstin: string;
    stateCode: string;
    stateName: string;
    address: string;
    phone: string;
    email: string;
    financialYear: string;
    openingCash: number;
    openingBank: number;
    openingCapital: number;
  },
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  bundle.company = {
    ...bundle.company,
    name: updates.name.trim().slice(0, 160),
    gstin: updates.gstin.trim().toUpperCase().slice(0, 15),
    stateCode: updates.stateCode.slice(0, 2),
    stateName: updates.stateName.slice(0, 64),
    address: updates.address.trim().slice(0, 300),
    phone: updates.phone.trim().slice(0, 24),
    email: updates.email.trim().slice(0, 120),
    financialYear: updates.financialYear.trim().slice(0, 16),
    openingCash: Math.max(0, round2(updates.openingCash)),
    openingBank: round2(updates.openingBank),
    openingCapital: round2(updates.openingCapital),
    updatedAt: new Date().toISOString(),
  };
  saveStore(store);
}

export function offlineSaveInventoryItem(
  companyId: string,
  uid: string,
  item: Omit<InventoryItem, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
  existingId?: string,
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const nowIso = new Date().toISOString();
  if (existingId) {
    bundle.items = bundle.items.map((it) =>
      it.id === existingId
        ? {
            ...it,
            sku: item.sku.trim().slice(0, 40),
            name: item.name.trim().slice(0, 160),
            category: item.category.trim().slice(0, 80) || 'General',
            hsnCode: item.hsnCode.trim().slice(0, 12) || '9999',
            unit: item.unit.trim().slice(0, 16) || 'PCS',
            purchasePrice: Math.max(0, round2(item.purchasePrice)),
            sellingPrice: Math.max(0, round2(item.sellingPrice)),
            gstRate: Math.min(28, Math.max(0, round2(item.gstRate))),
            openingStock: Math.max(0, round2(item.openingStock)),
            currentStock: round2(item.currentStock),
            reorderLevel: Math.max(0, round2(item.reorderLevel)),
            updatedAt: nowIso,
          }
        : it,
    );
  } else {
    bundle.items.push({
      id: makeId('ITM'),
      sku: item.sku.trim().slice(0, 40),
      name: item.name.trim().slice(0, 160),
      category: item.category.trim().slice(0, 80) || 'General',
      hsnCode: item.hsnCode.trim().slice(0, 12) || '9999',
      unit: item.unit.trim().slice(0, 16) || 'PCS',
      purchasePrice: Math.max(0, round2(item.purchasePrice)),
      sellingPrice: Math.max(0, round2(item.sellingPrice)),
      gstRate: Math.min(28, Math.max(0, round2(item.gstRate))),
      openingStock: Math.max(0, round2(item.openingStock)),
      currentStock: Math.max(0, round2(item.currentStock)),
      reorderLevel: Math.max(0, round2(item.reorderLevel)),
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  bundle.items.sort((a, b) => a.name.localeCompare(b.name));
  saveStore(store);
}

export function offlineSaveParty(
  companyId: string,
  uid: string,
  party: Omit<Party, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
  existingId?: string,
): string {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return '';
  const partyId = existingId || makeId('PTY');
  const nowIso = new Date().toISOString();
  if (existingId) {
    bundle.parties = bundle.parties.map((p) =>
      p.id === existingId
        ? {
            ...p,
            name: party.name.trim().slice(0, 160),
            type: party.type,
            gstin: (party.gstin || '').trim().toUpperCase().slice(0, 15),
            stateCode: party.stateCode.slice(0, 2),
            stateName: party.stateName.slice(0, 64),
            phone: (party.phone || '').trim().slice(0, 24),
            email: (party.email || '').trim().slice(0, 120),
            address: (party.address || '').trim().slice(0, 300),
            openingBalance: round2(party.openingBalance),
            updatedAt: nowIso,
          }
        : p,
    );
  } else {
    bundle.parties.push({
      id: partyId,
      name: party.name.trim().slice(0, 160),
      type: party.type,
      gstin: (party.gstin || '').trim().toUpperCase().slice(0, 15),
      stateCode: party.stateCode.slice(0, 2),
      stateName: party.stateName.slice(0, 64),
      phone: (party.phone || '').trim().slice(0, 24),
      email: (party.email || '').trim().slice(0, 120),
      address: (party.address || '').trim().slice(0, 300),
      openingBalance: round2(party.openingBalance),
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  bundle.parties.sort((a, b) => a.name.localeCompare(b.name));
  saveStore(store);
  return partyId;
}

export function offlineCreateInvoiceOrPurchase(
  companyId: string,
  uid: string,
  params: {
    voucherType: 'sales' | 'purchase';
    voucherNumber: string;
    date: string;
    dueDate: string;
    partyId: string;
    partyName: string;
    partyGstin: string;
    partyStateCode: string;
    supplyType: SupplyType;
    paymentMode: PaymentMode;
    paidAmount: number;
    notes: string;
    reverseCharge?: boolean;
    extraChargeLabel?: string;
    extraChargeAmount?: number;
    extraChargeGstRate?: number;
    extraChargeRcm?: boolean;
    extraChargeMode?: 'bill' | 'cash' | 'bank';
    lines: {
      item: InventoryItem;
      qty: number;
      rate: number;
      discountPct: number;
      gstRate: number;
      taxableValue?: number;
    }[];
  },
): string {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return '';
  const voucherId = makeId(params.voucherType === 'sales' ? 'INV' : 'PUR');
  const nowIso = new Date().toISOString();

  let taxableAmount = 0;
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  let rcmCgstAmount = 0;
  let rcmSgstAmount = 0;
  let rcmIgstAmount = 0;
  let cogsAmount = 0;
  const isVoucherRcm = Boolean(params.reverseCharge);
  const stockDeltaMap = new Map<string, { deltaQty: number; lastRate: number }>();

  const createdLines: VoucherLine[] = [];
  for (const line of params.lines) {
    const lineId = makeId('LN');
    const gross = round2(line.qty * line.rate);
    const disc = round2(gross * (line.discountPct / 100));
    const taxableValue =
      typeof line.taxableValue === 'number' && Number.isFinite(line.taxableValue) && line.taxableValue >= 0
        ? round2(line.taxableValue)
        : round2(gross - disc);
    const gstAmt = round2(taxableValue * (line.gstRate / 100));
    const rawCgst = params.supplyType === 'intra' ? round2(gstAmt / 2) : 0;
    const rawSgst = params.supplyType === 'intra' ? round2(gstAmt - rawCgst) : 0;
    const rawIgst = params.supplyType === 'inter' ? gstAmt : 0;
    const lineCgst = isVoucherRcm ? 0 : rawCgst;
    const lineSgst = isVoucherRcm ? 0 : rawSgst;
    const lineIgst = isVoucherRcm ? 0 : rawIgst;
    const lineTotal = round2(taxableValue + lineCgst + lineSgst + lineIgst);
    const costAtSale =
      params.voucherType === 'sales' ? round2(line.qty * line.item.purchasePrice) : taxableValue;

    taxableAmount = round2(taxableAmount + taxableValue);
    cgstAmount = round2(cgstAmount + lineCgst);
    sgstAmount = round2(sgstAmount + lineSgst);
    igstAmount = round2(igstAmount + lineIgst);
    if (isVoucherRcm && params.voucherType === 'purchase') {
      rcmCgstAmount = round2(rcmCgstAmount + rawCgst);
      rcmSgstAmount = round2(rcmSgstAmount + rawSgst);
      rcmIgstAmount = round2(rcmIgstAmount + rawIgst);
    }
    cogsAmount = round2(cogsAmount + (params.voucherType === 'sales' ? costAtSale : 0));

    createdLines.push({
      id: lineId,
      voucherId,
      voucherType: params.voucherType,
      voucherNumber: params.voucherNumber.trim().slice(0, 40),
      date: params.date.slice(0, 10),
      itemId: line.item.id,
      itemName: line.item.name.slice(0, 160),
      sku: (line.item.sku || 'SKU').slice(0, 40),
      hsnCode: (line.item.hsnCode || '9999').slice(0, 12),
      unit: (line.item.unit || 'NOS').slice(0, 16),
      qty: round2(line.qty),
      rate: round2(line.rate),
      discountPct: round2(line.discountPct),
      gstRate: round2(line.gstRate),
      taxableValue,
      cgstAmount: lineCgst,
      sgstAmount: lineSgst,
      igstAmount: lineIgst,
      lineTotal,
      costAtSale,
      createdBy: uid,
      createdAt: nowIso,
    });

    const prev = stockDeltaMap.get(line.item.id);
    const signedDelta = params.voucherType === 'sales' ? -line.qty : line.qty;
    const effectiveCostRate =
      line.qty > 0 ? round2(taxableValue / line.qty) : round2(line.rate * (1 - line.discountPct / 100));
    stockDeltaMap.set(line.item.id, {
      deltaQty: round2((prev?.deltaQty || 0) + signedDelta),
      lastRate: effectiveCostRate,
    });
  }
  bundle.voucherLines.unshift(...createdLines);

  const extraAmount = Math.max(0, round2(params.extraChargeAmount || 0));
  const extraGstRate = extraAmount > 0 ? Math.min(28, Math.max(0, round2(params.extraChargeGstRate || 0))) : 0;
  const extraMode: 'bill' | 'cash' | 'bank' = params.extraChargeMode || 'cash';
  const extraRcm = extraAmount > 0 && Boolean(params.extraChargeRcm);
  const extraLabel = extraAmount > 0 ? (params.extraChargeLabel || 'Transportation & Loading').trim().slice(0, 64) : '';
  const extraGst = extraAmount > 0 ? round2(extraAmount * (extraGstRate / 100)) : 0;
  const extraCgst = params.supplyType === 'intra' ? round2(extraGst / 2) : 0;
  const extraSgst = params.supplyType === 'intra' ? round2(extraGst - extraCgst) : 0;
  const extraIgst = params.supplyType === 'inter' ? extraGst : 0;

  if (extraAmount > 0) {
    if (extraRcm) {
      rcmCgstAmount = round2(rcmCgstAmount + extraCgst);
      rcmSgstAmount = round2(rcmSgstAmount + extraSgst);
      rcmIgstAmount = round2(rcmIgstAmount + extraIgst);
    } else if (extraMode === 'bill' && !(params.voucherType === 'sales' && isVoucherRcm)) {
      cgstAmount = round2(cgstAmount + extraCgst);
      sgstAmount = round2(sgstAmount + extraSgst);
      igstAmount = round2(igstAmount + extraIgst);
    }
  }

  const billedExtra = extraAmount > 0 && extraMode === 'bill' ? extraAmount : 0;
  const totalAmount = round2(taxableAmount + billedExtra + cgstAmount + sgstAmount + igstAmount);
  const actualPaid =
    params.paymentMode === 'credit'
      ? Math.min(totalAmount, Math.max(0, round2(params.paidAmount)))
      : totalAmount;
  const status =
    actualPaid >= totalAmount - 0.01 ? 'paid' : actualPaid > 0 ? 'partial' : 'posted';

  bundle.vouchers.unshift({
    id: voucherId,
    voucherType: params.voucherType,
    voucherNumber: params.voucherNumber.trim().slice(0, 40),
    date: params.date.slice(0, 10),
    dueDate: params.dueDate.slice(0, 10),
    partyId: params.partyId.slice(0, 128),
    partyName: params.partyName.trim().slice(0, 160),
    partyGstin: params.partyGstin.trim().toUpperCase().slice(0, 15),
    partyStateCode: params.partyStateCode.slice(0, 2),
    supplyType: params.supplyType,
    paymentMode: params.paymentMode,
    paidAmount: actualPaid,
    taxableAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    totalAmount,
    cogsAmount,
    expenseCategory: '',
    notes: params.notes.trim().slice(0, 500),
    status,
    reverseCharge: isVoucherRcm,
    extraChargeLabel: extraLabel,
    extraChargeAmount: extraAmount,
    extraChargeGstRate: extraGstRate,
    extraChargeRcm: extraRcm,
    extraChargeMode: extraMode,
    rcmCgstAmount,
    rcmSgstAmount,
    rcmIgstAmount,
    createdBy: uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  bundle.items = bundle.items.map((it) => {
    const entry = stockDeltaMap.get(it.id);
    if (!entry) return it;
    let purchasePrice = it.purchasePrice;
    if (params.voucherType === 'purchase' && entry.lastRate > 0) {
      const prevQty = Math.max(0, it.currentStock);
      const addedQty = Math.max(0, entry.deltaQty);
      const denom = prevQty + addedQty;
      if (denom > 0) {
        purchasePrice = round2((prevQty * it.purchasePrice + addedQty * entry.lastRate) / denom);
      }
    }
    return {
      ...it,
      currentStock: round2(it.currentStock + entry.deltaQty),
      purchasePrice,
      updatedAt: nowIso,
    };
  });

  if (params.voucherType === 'sales') {
    bundle.company.nextSalesSeq += 1;
  } else {
    bundle.company.nextPurchaseSeq += 1;
  }
  bundle.company.updatedAt = nowIso;
  saveStore(store);
  return voucherId;
}

export function offlineUpdateInvoiceOrPurchase(
  companyId: string,
  uid: string,
  oldVoucher: Voucher,
  params: {
    voucherType: 'sales' | 'purchase';
    voucherNumber: string;
    date: string;
    dueDate: string;
    partyId: string;
    partyName: string;
    partyGstin: string;
    partyStateCode: string;
    supplyType: SupplyType;
    paymentMode: PaymentMode;
    paidAmount: number;
    notes: string;
    reverseCharge?: boolean;
    extraChargeLabel?: string;
    extraChargeAmount?: number;
    extraChargeGstRate?: number;
    extraChargeRcm?: boolean;
    extraChargeMode?: 'bill' | 'cash' | 'bank';
    lines: {
      item: InventoryItem;
      qty: number;
      rate: number;
      discountPct: number;
      gstRate: number;
      taxableValue?: number;
    }[];
  },
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  if (oldVoucher.status === 'void') {
    throw new Error('Voided vouchers cannot be edited.');
  }

  const nowIso = new Date().toISOString();

  // Reverse stock impact of old voucher lines first
  const reverseDeltaMap = new Map<string, number>();
  for (const ln of bundle.voucherLines) {
    if (ln.voucherId !== oldVoucher.id) continue;
    const rev = oldVoucher.voucherType === 'sales' ? ln.qty : -ln.qty;
    reverseDeltaMap.set(ln.itemId, round2((reverseDeltaMap.get(ln.itemId) || 0) + rev));
  }

  // Remove old lines for this voucher
  bundle.voucherLines = bundle.voucherLines.filter((ln) => ln.voucherId !== oldVoucher.id);

  let taxableAmount = 0;
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  let rcmCgstAmount = 0;
  let rcmSgstAmount = 0;
  let rcmIgstAmount = 0;
  let cogsAmount = 0;
  const isVoucherRcm = Boolean(params.reverseCharge);
  const newDeltaMap = new Map<string, { deltaQty: number; lastRate: number }>();

  // Create new lines (in reverse order before unshift or collect and prepend so order is preserved)
  const newLines: VoucherLine[] = [];
  for (const line of params.lines) {
    const lineId = makeId('LN');
    const gross = round2(line.qty * line.rate);
    const disc = round2(gross * (line.discountPct / 100));
    const taxableValue =
      typeof line.taxableValue === 'number' && Number.isFinite(line.taxableValue) && line.taxableValue >= 0
        ? round2(line.taxableValue)
        : round2(gross - disc);
    const gstAmt = round2(taxableValue * (line.gstRate / 100));
    const rawCgst = params.supplyType === 'intra' ? round2(gstAmt / 2) : 0;
    const rawSgst = params.supplyType === 'intra' ? round2(gstAmt - rawCgst) : 0;
    const rawIgst = params.supplyType === 'inter' ? gstAmt : 0;
    const lineCgst = isVoucherRcm ? 0 : rawCgst;
    const lineSgst = isVoucherRcm ? 0 : rawSgst;
    const lineIgst = isVoucherRcm ? 0 : rawIgst;
    const lineTotal = round2(taxableValue + lineCgst + lineSgst + lineIgst);
    const costAtSale =
      params.voucherType === 'sales' ? round2(line.qty * line.item.purchasePrice) : taxableValue;

    taxableAmount = round2(taxableAmount + taxableValue);
    cgstAmount = round2(cgstAmount + lineCgst);
    sgstAmount = round2(sgstAmount + lineSgst);
    igstAmount = round2(igstAmount + lineIgst);
    if (isVoucherRcm && params.voucherType === 'purchase') {
      rcmCgstAmount = round2(rcmCgstAmount + rawCgst);
      rcmSgstAmount = round2(rcmSgstAmount + rawSgst);
      rcmIgstAmount = round2(rcmIgstAmount + rawIgst);
    }
    cogsAmount = round2(cogsAmount + (params.voucherType === 'sales' ? costAtSale : 0));

    newLines.push({
      id: lineId,
      voucherId: oldVoucher.id,
      voucherType: params.voucherType,
      voucherNumber: params.voucherNumber.trim().slice(0, 40),
      date: params.date.slice(0, 10),
      itemId: line.item.id,
      itemName: line.item.name.slice(0, 160),
      sku: (line.item.sku || 'SKU').slice(0, 40),
      hsnCode: (line.item.hsnCode || '9999').slice(0, 12),
      unit: (line.item.unit || 'NOS').slice(0, 16),
      qty: round2(line.qty),
      rate: round2(line.rate),
      discountPct: round2(line.discountPct),
      gstRate: round2(line.gstRate),
      taxableValue,
      cgstAmount: lineCgst,
      sgstAmount: lineSgst,
      igstAmount: lineIgst,
      lineTotal,
      costAtSale,
      createdBy: uid,
      createdAt: nowIso,
    });

    const prev = newDeltaMap.get(line.item.id);
    const signedDelta = params.voucherType === 'sales' ? -line.qty : line.qty;
    const effectiveCostRate =
      line.qty > 0 ? round2(taxableValue / line.qty) : round2(line.rate * (1 - line.discountPct / 100));
    newDeltaMap.set(line.item.id, {
      deltaQty: round2((prev?.deltaQty || 0) + signedDelta),
      lastRate: effectiveCostRate,
    });
  }

  bundle.voucherLines.unshift(...newLines);

  const extraAmount = Math.max(0, round2(params.extraChargeAmount || 0));
  const extraGstRate = extraAmount > 0 ? Math.min(28, Math.max(0, round2(params.extraChargeGstRate || 0))) : 0;
  const extraMode: 'bill' | 'cash' | 'bank' = params.extraChargeMode || 'cash';
  const extraRcm = extraAmount > 0 && Boolean(params.extraChargeRcm);
  const extraLabel = extraAmount > 0 ? (params.extraChargeLabel || 'Transportation & Loading').trim().slice(0, 64) : '';
  const extraGst = extraAmount > 0 ? round2(extraAmount * (extraGstRate / 100)) : 0;
  const extraCgst = params.supplyType === 'intra' ? round2(extraGst / 2) : 0;
  const extraSgst = params.supplyType === 'intra' ? round2(extraGst - extraCgst) : 0;
  const extraIgst = params.supplyType === 'inter' ? extraGst : 0;

  if (extraAmount > 0) {
    if (extraRcm) {
      rcmCgstAmount = round2(rcmCgstAmount + extraCgst);
      rcmSgstAmount = round2(rcmSgstAmount + extraSgst);
      rcmIgstAmount = round2(rcmIgstAmount + extraIgst);
    } else if (extraMode === 'bill' && !(params.voucherType === 'sales' && isVoucherRcm)) {
      cgstAmount = round2(cgstAmount + extraCgst);
      sgstAmount = round2(sgstAmount + extraSgst);
      igstAmount = round2(igstAmount + extraIgst);
    }
  }

  const billedExtra = extraAmount > 0 && extraMode === 'bill' ? extraAmount : 0;
  const totalAmount = round2(taxableAmount + billedExtra + cgstAmount + sgstAmount + igstAmount);
  const actualPaid =
    params.paymentMode === 'credit'
      ? Math.min(totalAmount, Math.max(0, round2(params.paidAmount)))
      : totalAmount;
  const status =
    actualPaid >= totalAmount - 0.01 ? 'paid' : actualPaid > 0 ? 'partial' : 'posted';

  bundle.vouchers = bundle.vouchers.map((v) =>
    v.id === oldVoucher.id
      ? {
          ...v,
          voucherNumber: params.voucherNumber.trim().slice(0, 40),
          date: params.date.slice(0, 10),
          dueDate: params.dueDate.slice(0, 10),
          partyId: params.partyId.slice(0, 128),
          partyName: params.partyName.trim().slice(0, 160),
          partyGstin: params.partyGstin.trim().toUpperCase().slice(0, 15),
          partyStateCode: params.partyStateCode.slice(0, 2),
          supplyType: params.supplyType,
          paymentMode: params.paymentMode,
          paidAmount: actualPaid,
          taxableAmount,
          cgstAmount,
          sgstAmount,
          igstAmount,
          totalAmount,
          cogsAmount,
          notes: params.notes.trim().slice(0, 500),
          status,
          reverseCharge: isVoucherRcm,
          extraChargeLabel: extraLabel,
          extraChargeAmount: extraAmount,
          extraChargeGstRate: extraGstRate,
          extraChargeRcm: extraRcm,
          extraChargeMode: extraMode,
          rcmCgstAmount,
          rcmSgstAmount,
          rcmIgstAmount,
          updatedAt: nowIso,
        }
      : v,
  );

  bundle.items = bundle.items.map((it) => {
    const revQty = reverseDeltaMap.get(it.id) || 0;
    const newEntry = newDeltaMap.get(it.id);
    const newDelta = newEntry?.deltaQty || 0;
    const netDelta = round2(revQty + newDelta);
    if (netDelta === 0 && !(params.voucherType === 'purchase' && newEntry && newEntry.lastRate > 0)) {
      return it;
    }

    let purchasePrice = it.purchasePrice;
    if (params.voucherType === 'purchase' && newEntry && newEntry.lastRate > 0) {
      const baseQty = Math.max(0, round2(it.currentStock + revQty));
      const addedQty = Math.max(0, newEntry.deltaQty);
      const denom = baseQty + addedQty;
      if (denom > 0) {
        purchasePrice = round2((baseQty * it.purchasePrice + addedQty * newEntry.lastRate) / denom);
      }
    }

    return {
      ...it,
      currentStock: round2(it.currentStock + netDelta),
      purchasePrice,
      updatedAt: nowIso,
    };
  });

  bundle.company.updatedAt = nowIso;
  saveStore(store);
}

export function offlineRecordExpenseOrSettlement(
  companyId: string,
  uid: string,
  params: {
    voucherType: 'expense' | 'receipt' | 'payment';
    voucherNumber: string;
    date: string;
    partyId: string;
    partyName: string;
    paymentMode: 'cash' | 'bank';
    taxableAmount: number;
    gstRate: number;
    supplyType: SupplyType;
    expenseCategory: string;
    notes: string;
    reverseCharge?: boolean;
  },
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const voucherId = makeId(params.voucherType.slice(0, 3).toUpperCase());
  const nowIso = new Date().toISOString();
  const taxable = round2(params.taxableAmount);
  const isRcm = params.voucherType === 'expense' && Boolean(params.reverseCharge);
  const gstAmt = params.voucherType === 'expense' ? round2(taxable * (params.gstRate / 100)) : 0;
  const rawCgst = params.supplyType === 'intra' ? round2(gstAmt / 2) : 0;
  const rawSgst = params.supplyType === 'intra' ? round2(gstAmt - rawCgst) : 0;
  const rawIgst = params.supplyType === 'inter' ? gstAmt : 0;
  const cgst = isRcm ? 0 : rawCgst;
  const sgst = isRcm ? 0 : rawSgst;
  const igst = isRcm ? 0 : rawIgst;
  const rcmCgst = isRcm ? rawCgst : 0;
  const rcmSgst = isRcm ? rawSgst : 0;
  const rcmIgst = isRcm ? rawIgst : 0;
  const total = round2(taxable + cgst + sgst + igst);

  bundle.vouchers.unshift({
    id: voucherId,
    voucherType: params.voucherType,
    voucherNumber: params.voucherNumber.trim().slice(0, 40),
    date: params.date.slice(0, 10),
    dueDate: '',
    partyId: params.partyId.slice(0, 128),
    partyName: params.partyName.trim().slice(0, 160),
    partyGstin: '',
    partyStateCode: '',
    supplyType: params.voucherType === 'expense' ? params.supplyType : 'na',
    paymentMode: params.paymentMode,
    paidAmount: total,
    taxableAmount: taxable,
    cgstAmount: cgst,
    sgstAmount: sgst,
    igstAmount: igst,
    totalAmount: total,
    cogsAmount: 0,
    expenseCategory: params.expenseCategory.trim().slice(0, 64),
    notes: params.notes.trim().slice(0, 500),
    status: 'paid',
    reverseCharge: isRcm,
    rcmCgstAmount: rcmCgst,
    rcmSgstAmount: rcmSgst,
    rcmIgstAmount: rcmIgst,
    createdBy: uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  saveStore(store);
}

export function offlineRecordStockAdjustment(
  companyId: string,
  uid: string,
  item: InventoryItem,
  deltaQty: number,
  date: string,
  reason: string,
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const voucherId = makeId('ADJ');
  const lineId = makeId('LN');
  const nowIso = new Date().toISOString();
  const absQty = Math.abs(round2(deltaQty));
  const valueImpact = round2(-deltaQty * item.purchasePrice);
  const vNum = `ADJ-${Date.now().toString().slice(-6)}`;

  bundle.vouchers.unshift({
    id: voucherId,
    voucherType: 'stock_adjustment',
    voucherNumber: vNum,
    date: date.slice(0, 10),
    dueDate: '',
    partyId: '',
    partyName: deltaQty < 0 ? 'Stock Shrinkage / Write-off' : 'Stock Audit Surplus',
    partyGstin: '',
    partyStateCode: '',
    supplyType: 'na',
    paymentMode: 'na',
    paidAmount: 0,
    taxableAmount: round2(absQty * item.purchasePrice),
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount: 0,
    totalAmount: round2(absQty * item.purchasePrice),
    cogsAmount: valueImpact,
    expenseCategory: 'Stock Adjustment',
    notes: reason.trim().slice(0, 500),
    status: 'posted',
    createdBy: uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  bundle.voucherLines.unshift({
    id: lineId,
    voucherId,
    voucherType: 'stock_adjustment',
    voucherNumber: vNum,
    date: date.slice(0, 10),
    itemId: item.id,
    itemName: item.name.slice(0, 160),
    sku: item.sku.slice(0, 40),
    hsnCode: item.hsnCode.slice(0, 12),
    unit: item.unit.slice(0, 16),
    qty: round2(deltaQty),
    rate: item.purchasePrice,
    discountPct: 0,
    gstRate: 0,
    taxableValue: round2(absQty * item.purchasePrice),
    cgstAmount: 0,
    sgstAmount: 0,
    igstAmount: 0,
    lineTotal: round2(absQty * item.purchasePrice),
    costAtSale: valueImpact,
    createdBy: uid,
    createdAt: nowIso,
  });

  bundle.items = bundle.items.map((it) =>
    it.id === item.id
      ? { ...it, currentStock: round2(it.currentStock + deltaQty), updatedAt: nowIso }
      : it,
  );
  saveStore(store);
}

export function offlineVoidVoucherAndReverseStock(
  companyId: string,
  voucher: Voucher,
  voucherLines: VoucherLine[],
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const nowIso = new Date().toISOString();

  bundle.vouchers = bundle.vouchers.map((v) =>
    v.id === voucher.id
      ? {
          ...v,
          status: 'void',
          notes: v.notes ? `${v.notes} [VOIDED]` : '[VOIDED]',
          updatedAt: nowIso,
        }
      : v,
  );

  if (voucher.voucherType === 'sales' || voucher.voucherType === 'purchase') {
    const deltaMap = new Map<string, number>();
    for (const ln of voucherLines) {
      if (ln.voucherId !== voucher.id) continue;
      const rev = voucher.voucherType === 'sales' ? ln.qty : -ln.qty;
      deltaMap.set(ln.itemId, round2((deltaMap.get(ln.itemId) || 0) + rev));
    }
    bundle.items = bundle.items.map((it) => {
      const revQty = deltaMap.get(it.id);
      if (!revQty) return it;
      return { ...it, currentStock: round2(it.currentStock + revQty), updatedAt: nowIso };
    });
  }
  saveStore(store);
}

export function offlineBulkDeleteVouchers(
  companyId: string,
  vouchersToDelete: Voucher[],
): { deletedVouchers: number; deletedLines: number } {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle || vouchersToDelete.length === 0) {
    return { deletedVouchers: 0, deletedLines: 0 };
  }

  const nowIso = new Date().toISOString();
  const deleteIdSet = new Set(vouchersToDelete.map((v) => v.id));
  const existingTargetMap = new Map(
    bundle.vouchers.filter((v) => deleteIdSet.has(v.id)).map((v) => [v.id, v]),
  );
  if (existingTargetMap.size === 0) {
    return { deletedVouchers: 0, deletedLines: 0 };
  }

  const deltaMap = new Map<string, number>();
  let deletedLines = 0;

  for (const ln of bundle.voucherLines) {
    if (!existingTargetMap.has(ln.voucherId)) continue;
    deletedLines += 1;
    const v = existingTargetMap.get(ln.voucherId)!;
    if (v.status !== 'void' && (v.voucherType === 'sales' || v.voucherType === 'purchase')) {
      const rev = v.voucherType === 'sales' ? ln.qty : -ln.qty;
      deltaMap.set(ln.itemId, round2((deltaMap.get(ln.itemId) || 0) + rev));
    }
  }

  if (deltaMap.size > 0) {
    bundle.items = bundle.items.map((it) => {
      const revQty = deltaMap.get(it.id);
      if (!revQty) return it;
      return { ...it, currentStock: round2(it.currentStock + revQty), updatedAt: nowIso };
    });
  }

  bundle.voucherLines = bundle.voucherLines.filter((ln) => !existingTargetMap.has(ln.voucherId));
  bundle.vouchers = bundle.vouchers.filter((v) => !existingTargetMap.has(v.id));
  saveStore(store);

  return { deletedVouchers: existingTargetMap.size, deletedLines };
}

export function offlineUpsertGstFiling(
  companyId: string,
  uid: string,
  filing: {
    returnType: 'GSTR-1' | 'GSTR-3B';
    period: string;
    status: 'draft' | 'ready' | 'filed';
    arn: string;
    filedDate: string;
    taxableTotal: number;
    taxTotal: number;
    itcTotal: number;
    netPayable: number;
  },
  existingFiling?: GstFiling,
): void {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return;
  const filingId = existingFiling?.id || `${filing.returnType.replace('-', '')}_${filing.period}`;
  const nowIso = new Date().toISOString();
  const entry: GstFiling = {
    id: filingId,
    returnType: filing.returnType,
    period: filing.period,
    status: filing.status,
    arn: filing.arn.trim().slice(0, 40),
    filedDate: filing.filedDate.slice(0, 10),
    taxableTotal: Math.max(0, round2(filing.taxableTotal)),
    taxTotal: Math.max(0, round2(filing.taxTotal)),
    itcTotal: Math.max(0, round2(filing.itcTotal)),
    netPayable: round2(filing.netPayable),
    updatedBy: uid,
    createdAt: existingFiling?.createdAt || nowIso,
    updatedAt: nowIso,
  };
  const idx = bundle.gstFilings.findIndex((f) => f.id === filingId);
  if (idx >= 0) {
    bundle.gstFilings[idx] = entry;
  } else {
    bundle.gstFilings.push(entry);
  }
  saveStore(store);
}

export function offlineSeedSampleBusinessData(company: Company, uid: string): void {
  const store = loadStore();
  const bundle = store.companies[company.id];
  if (!bundle) return;
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  const item1Id = makeId('ITM');
  const item2Id = makeId('ITM');
  const item3Id = makeId('ITM');
  const item4Id = makeId('ITM');

  const sampleItems: InventoryItem[] = [
    {
      id: item1Id,
      sku: 'LAP-DEL-5430',
      name: 'Dell Latitude 5430 Business Laptop',
      category: 'Computers & IT',
      hsnCode: '8471',
      unit: 'NOS',
      purchasePrice: 48000,
      sellingPrice: 58500,
      gstRate: 18,
      openingStock: 10,
      currentStock: 8,
      reorderLevel: 3,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: item2Id,
      sku: 'MON-LG-27U',
      name: 'LG 27-Inch IPS 4K Office Monitor',
      category: 'Peripherals',
      hsnCode: '8528',
      unit: 'NOS',
      purchasePrice: 18500,
      sellingPrice: 24200,
      gstRate: 18,
      openingStock: 12,
      currentStock: 10,
      reorderLevel: 4,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: item3Id,
      sku: 'UPS-APC-1100',
      name: 'APC Back-UPS 1100VA Line Interactive',
      category: 'Power Backup',
      hsnCode: '8504',
      unit: 'NOS',
      purchasePrice: 4800,
      sellingPrice: 6400,
      gstRate: 18,
      openingStock: 15,
      currentStock: 15,
      reorderLevel: 5,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: item4Id,
      sku: 'PAP-JK-A4',
      name: 'JK Copier A4 75GSM Paper (500 Sheets)',
      category: 'Office Supplies',
      hsnCode: '4802',
      unit: 'BOX',
      purchasePrice: 240,
      sellingPrice: 320,
      gstRate: 12,
      openingStock: 40,
      currentStock: 35,
      reorderLevel: 15,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];

  const custId = makeId('PTY');
  const suppId = makeId('PTY');

  bundle.items.push(...sampleItems);
  bundle.parties.push(
    {
      id: custId,
      name: 'Vanguard Retail Solutions LLP',
      type: 'customer',
      gstin: `${company.stateCode}AABCV9012M1Z4`,
      stateCode: company.stateCode,
      stateName: company.stateName,
      phone: '+91 98204 11220',
      email: 'accounts@vanguardretail.in',
      address: 'Plot 14, MIDC Commercial Complex',
      openingBalance: 0,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: suppId,
      name: 'Ingram Micro India Distributors',
      type: 'supplier',
      gstin: '29AABCI1122K1Z8',
      stateCode: '29',
      stateName: 'Karnataka',
      phone: '+91 80 4412 8800',
      email: 'billing@ingramdist.in',
      address: 'Electronic City Phase 1, Bengaluru',
      openingBalance: 0,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  );

  const openingStockTotal = sampleItems.reduce(
    (s, i) => s + i.openingStock * i.purchasePrice,
    0,
  );
  bundle.company.openingCapital = round2(
    company.openingCash + company.openingBank + openingStockTotal,
  );

  const saleId = makeId('INV');
  const invNum = `INV-${String(company.nextSalesSeq).padStart(4, '0')}`;
  bundle.company.nextSalesSeq += 1;

  const ln1Taxable = 2 * 58500;
  const ln2Taxable = 2 * 24200;
  const totalTaxable = ln1Taxable + ln2Taxable;
  const cgst = round2(totalTaxable * 0.09);
  const sgst = round2(totalTaxable * 0.09);
  const totalAmt = round2(totalTaxable + cgst + sgst);
  const cogs = 2 * 48000 + 2 * 18500;

  bundle.vouchers.unshift({
    id: saleId,
    voucherType: 'sales',
    voucherNumber: invNum,
    date: today,
    dueDate: today,
    partyId: custId,
    partyName: 'Vanguard Retail Solutions LLP',
    partyGstin: `${company.stateCode}AABCV9012M1Z4`,
    partyStateCode: company.stateCode,
    supplyType: 'intra',
    paymentMode: 'bank',
    paidAmount: totalAmt,
    taxableAmount: totalTaxable,
    cgstAmount: cgst,
    sgstAmount: sgst,
    igstAmount: 0,
    totalAmount: totalAmt,
    cogsAmount: cogs,
    expenseCategory: '',
    notes: 'Sample hardware supply invoice',
    status: 'paid',
    createdBy: uid,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  bundle.voucherLines.unshift(
    {
      id: makeId('LN'),
      voucherId: saleId,
      voucherType: 'sales',
      voucherNumber: invNum,
      date: today,
      itemId: item1Id,
      itemName: sampleItems[0].name,
      sku: sampleItems[0].sku,
      hsnCode: sampleItems[0].hsnCode,
      unit: sampleItems[0].unit,
      qty: 2,
      rate: 58500,
      discountPct: 0,
      gstRate: 18,
      taxableValue: ln1Taxable,
      cgstAmount: round2(ln1Taxable * 0.09),
      sgstAmount: round2(ln1Taxable * 0.09),
      igstAmount: 0,
      lineTotal: round2(ln1Taxable * 1.18),
      costAtSale: 2 * 48000,
      createdBy: uid,
      createdAt: nowIso,
    },
    {
      id: makeId('LN'),
      voucherId: saleId,
      voucherType: 'sales',
      voucherNumber: invNum,
      date: today,
      itemId: item2Id,
      itemName: sampleItems[1].name,
      sku: sampleItems[1].sku,
      hsnCode: sampleItems[1].hsnCode,
      unit: sampleItems[1].unit,
      qty: 2,
      rate: 24200,
      discountPct: 0,
      gstRate: 18,
      taxableValue: ln2Taxable,
      cgstAmount: round2(ln2Taxable * 0.09),
      sgstAmount: round2(ln2Taxable * 0.09),
      igstAmount: 0,
      lineTotal: round2(ln2Taxable * 1.18),
      costAtSale: 2 * 18500,
      createdBy: uid,
      createdAt: nowIso,
    },
  );

  saveStore(store);
}

export function buildPortableCompanyBackupJson(bundle: OfflineCompanyBundle): string {
  return JSON.stringify(
    {
      schema: 'ledgergrid-backup-v1',
      exportedAt: new Date().toISOString(),
      ...bundle,
    },
    null,
    2,
  );
}

export function importPortableBackupToOffline(jsonText: string): Company {
  const parsed = JSON.parse(jsonText) as Partial<OfflineCompanyBundle> & { schema?: string };
  if (!parsed || !parsed.company || !parsed.company.name) {
    throw new Error('Invalid LedgerGrid backup file. Expected .ledgergrid.json export.');
  }
  const newId = makeId('LOCAL_CMP');
  const nowIso = new Date().toISOString();
  const importedCompany: Company = {
    ...parsed.company,
    id: newId,
    ownerId: 'offline-local-owner',
    updatedAt: nowIso,
  };
  const store = loadStore();
  store.companies[newId] = {
    company: importedCompany,
    items: Array.isArray(parsed.items) ? parsed.items : [],
    parties: Array.isArray(parsed.parties) ? parsed.parties : [],
    vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
    voucherLines: Array.isArray(parsed.voucherLines) ? parsed.voucherLines : [],
    gstFilings: Array.isArray(parsed.gstFilings) ? parsed.gstFilings : [],
    terminals: [
      {
        id: 'LOCAL_PC_1',
        terminalId: 'LOCAL_PC_1',
        name: localStorage.getItem('ledgergrid_terminal_name') || 'Offline-Windows-PC',
        platform: 'Windows Offline Desktop',
        operatorUid: 'offline-local-owner',
        operatorName: 'Local Administrator',
        lastSyncAt: nowIso,
      },
    ],
  };
  saveStore(store);
  setOfflineModeEnabled(true);
  setOfflineActiveCompanyId(newId);
  return importedCompany;
}

export function offlineBulkImportItems(
  companyId: string,
  uid: string,
  rows: ParsedItemImportRow[],
): { created: number; updated: number } {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return { created: 0, updated: 0 };

  const nowIso = new Date().toISOString();
  let created = 0;
  let updated = 0;

  for (const row of rows) {
    if (row.action === 'create') {
      bundle.items.push({
        id: makeId('ITM'),
        sku: row.sku.trim().slice(0, 40),
        name: row.name.trim().slice(0, 160),
        category: row.category.trim().slice(0, 80) || 'General',
        hsnCode: row.hsnCode.trim().slice(0, 12) || '9999',
        unit: row.unit.trim().slice(0, 16) || 'NOS',
        purchasePrice: Math.max(0, round2(row.purchasePrice)),
        sellingPrice: Math.max(0, round2(row.sellingPrice)),
        gstRate: Math.min(28, Math.max(0, round2(row.gstRate))),
        openingStock: Math.max(0, round2(row.openingStock)),
        currentStock: Math.max(0, round2(row.openingStock)),
        reorderLevel: Math.max(0, round2(row.reorderLevel)),
        createdBy: uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      created += 1;
    } else if (row.action === 'update' && row.existingItem) {
      const targetId = row.existingItem.id;
      bundle.items = bundle.items.map((it) => {
        if (it.id !== targetId) return it;
        const stockDelta = round2(row.openingStock - it.openingStock);
        return {
          ...it,
          sku: row.sku.trim().slice(0, 40),
          name: row.name.trim().slice(0, 160),
          category: row.category.trim().slice(0, 80) || 'General',
          hsnCode: row.hsnCode.trim().slice(0, 12) || '9999',
          unit: row.unit.trim().slice(0, 16) || 'NOS',
          purchasePrice: Math.max(0, round2(row.purchasePrice)),
          sellingPrice: Math.max(0, round2(row.sellingPrice)),
          gstRate: Math.min(28, Math.max(0, round2(row.gstRate))),
          openingStock: Math.max(0, round2(row.openingStock)),
          currentStock: round2(it.currentStock + stockDelta),
          reorderLevel: Math.max(0, round2(row.reorderLevel)),
          updatedAt: nowIso,
        };
      });
      updated += 1;
    }
  }

  bundle.items.sort((a, b) => a.name.localeCompare(b.name));
  saveStore(store);
  return { created, updated };
}

export function offlineBulkImportVouchers(
  companyId: string,
  uid: string,
  voucherType: 'sales' | 'purchase',
  groups: ParsedVoucherImportGroup[],
): { vouchersCreated: number; partiesCreated: number } {
  const store = loadStore();
  const bundle = store.companies[companyId];
  if (!bundle) return { vouchersCreated: 0, partiesCreated: 0 };

  const validGroups = groups.filter(
    (g) => g.action === 'create' && g.errors.length === 0 && g.lines.length > 0,
  );
  if (validGroups.length === 0) return { vouchersCreated: 0, partiesCreated: 0 };

  const nowIso = new Date().toISOString();
  const createdPartyMap = new Map<string, string>();
  let partiesCreated = 0;

  // Build mutable stock map for sequential accuracy across imported vouchers
  const itemStateMap = new Map<string, InventoryItem>();
  for (const it of bundle.items) {
    itemStateMap.set(it.id, { ...it });
  }

  for (const grp of validGroups) {
    let resolvedPartyId = grp.partyId;
    if (!resolvedPartyId && grp.createNewParty) {
      const key = grp.partyName.trim().toLowerCase();
      const existingNewId = createdPartyMap.get(key);
      if (existingNewId) {
        resolvedPartyId = existingNewId;
      } else {
        const newPartyId = makeId('PTY');
        bundle.parties.push({
          id: newPartyId,
          name: grp.partyName.trim().slice(0, 160),
          type: voucherType === 'sales' ? 'customer' : 'supplier',
          gstin: grp.partyGstin.trim().toUpperCase().slice(0, 15),
          stateCode: grp.partyStateCode.slice(0, 2),
          stateName: grp.partyStateName.slice(0, 64),
          phone: '',
          email: '',
          address: '',
          openingBalance: 0,
          createdBy: uid,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        createdPartyMap.set(key, newPartyId);
        resolvedPartyId = newPartyId;
        partiesCreated += 1;
      }
    }

    const voucherId = makeId(voucherType === 'sales' ? 'IMP_INV' : 'IMP_PUR');
    let taxableAmount = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    let cogsAmount = 0;

    const newVoucherLines: VoucherLine[] = [];
    for (const line of grp.lines) {
      const liveItem = itemStateMap.get(line.item.id) || line.item;
      const costAtSale =
        voucherType === 'sales' ? round2(line.qty * liveItem.purchasePrice) : line.taxableValue;

      taxableAmount = round2(taxableAmount + line.taxableValue);
      cgstAmount = round2(cgstAmount + line.cgstAmount);
      sgstAmount = round2(sgstAmount + line.sgstAmount);
      igstAmount = round2(igstAmount + line.igstAmount);
      cogsAmount = round2(cogsAmount + (voucherType === 'sales' ? costAtSale : 0));

      newVoucherLines.push({
        id: makeId('LN'),
        voucherId,
        voucherType,
        voucherNumber: grp.voucherNumber.trim().slice(0, 40),
        date: grp.date.slice(0, 10),
        itemId: liveItem.id,
        itemName: liveItem.name.slice(0, 160),
        sku: (liveItem.sku || 'SKU').slice(0, 40),
        hsnCode: (liveItem.hsnCode || '9999').slice(0, 12),
        unit: (liveItem.unit || 'NOS').slice(0, 16),
        qty: round2(line.qty),
        rate: round2(line.rate),
        discountPct: round2(line.discountPct),
        gstRate: round2(line.gstRate),
        taxableValue: line.taxableValue,
        cgstAmount: line.cgstAmount,
        sgstAmount: line.sgstAmount,
        igstAmount: line.igstAmount,
        lineTotal: line.lineTotal,
        costAtSale,
        createdBy: uid,
        createdAt: nowIso,
      });

      const signedDelta = voucherType === 'sales' ? -line.qty : line.qty;
      const effectiveRate =
        line.qty > 0 && line.taxableValue > 0
          ? round2(line.taxableValue / line.qty)
          : round2(line.rate * (1 - line.discountPct / 100));
      let nextPurchasePrice = liveItem.purchasePrice;
      if (voucherType === 'purchase' && effectiveRate > 0) {
        const prevQty = Math.max(0, liveItem.currentStock);
        const addedQty = Math.max(0, signedDelta);
        const denom = prevQty + addedQty;
        if (denom > 0) {
          nextPurchasePrice = round2(
            (prevQty * liveItem.purchasePrice + addedQty * effectiveRate) / denom,
          );
        }
      }
      liveItem.currentStock = round2(liveItem.currentStock + signedDelta);
      liveItem.purchasePrice = nextPurchasePrice;
      liveItem.updatedAt = nowIso;
      itemStateMap.set(liveItem.id, liveItem);
    }
    bundle.voucherLines.unshift(...newVoucherLines);

    const totalAmount = round2(taxableAmount + cgstAmount + sgstAmount + igstAmount);
    const actualPaid =
      grp.paymentMode === 'credit'
        ? Math.min(totalAmount, Math.max(0, round2(grp.paidAmount)))
        : totalAmount;
    const status =
      actualPaid >= totalAmount - 0.01 ? 'paid' : actualPaid > 0 ? 'partial' : 'posted';

    bundle.vouchers.unshift({
      id: voucherId,
      voucherType,
      voucherNumber: grp.voucherNumber.trim().slice(0, 40),
      date: grp.date.slice(0, 10),
      dueDate: grp.dueDate.slice(0, 10),
      partyId: resolvedPartyId.slice(0, 128),
      partyName: grp.partyName.trim().slice(0, 160),
      partyGstin: grp.partyGstin.trim().toUpperCase().slice(0, 15),
      partyStateCode: grp.partyStateCode.slice(0, 2),
      supplyType: grp.supplyType,
      paymentMode: grp.paymentMode,
      paidAmount: actualPaid,
      taxableAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
      totalAmount,
      cogsAmount,
      expenseCategory: '',
      notes: grp.notes.trim().slice(0, 500),
      status,
      createdBy: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  bundle.items = Array.from(itemStateMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  bundle.parties.sort((a, b) => a.name.localeCompare(b.name));
  if (voucherType === 'sales') {
    bundle.company.nextSalesSeq += validGroups.length;
  } else {
    bundle.company.nextPurchaseSeq += validGroups.length;
  }
  bundle.company.updatedAt = nowIso;
  saveStore(store);

  return { vouchersCreated: validGroups.length, partiesCreated };
}
