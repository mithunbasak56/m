import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  Company,
  GstFiling,
  InventoryItem,
  JoinCode,
  Party,
  PaymentMode,
  SupplyType,
  UserMembership,
  UserRole,
  Voucher,
  VoucherLine,
} from '../types';
import { round2 } from '../utils/accounting';
import {
  isOfflineCompanyId,
  offlineBulkDeleteVouchers,
  offlineBulkImportItems,
  offlineBulkImportVouchers,
  offlineCreateInvoiceOrPurchase,
  offlineRecordExpenseOrSettlement,
  offlineRecordStockAdjustment,
  offlineRegisterTerminal,
  offlineSaveInventoryItem,
  offlineSaveParty,
  offlineSeedSampleBusinessData,
  offlineUpdateCompanySettings,
  offlineUpdateInvoiceOrPurchase,
  offlineUpsertGstFiling,
  offlineVoidVoucherAndReverseStock,
} from './offlineStore';
import { ParsedItemImportRow, ParsedVoucherImportGroup } from '../utils/csvImport';

let safeIdSeq = 0;

function makeSafeId(prefix: string): string {
  safeIdSeq = (safeIdSeq + 1) % 1679616;
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  const seq = safeIdSeq.toString(36);
  return `${prefix}_${ts}_${seq}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function getOrCreateTerminalId(): string {
  const key = 'ledgergrid_terminal_id';
  let id = localStorage.getItem(key);
  if (!id || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
    id = makeSafeId('PC');
    localStorage.setItem(key, id);
  }
  return id;
}

export function getSavedTerminalName(): string {
  return localStorage.getItem('ledgergrid_terminal_name') || 'Windows-PC-1';
}

export function setSavedTerminalName(name: string): void {
  localStorage.setItem('ledgergrid_terminal_name', name.slice(0, 80));
}

export async function ensureUserProfile(user: User): Promise<string | null> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || user.email || 'Operator').slice(0, 120),
        activeCompanyId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return null;
    }
    const data = snap.data();
    return data.activeCompanyId || null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function setActiveCompanyId(uid: string, companyId: string): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      activeCompanyId: companyId,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchUserMemberships(uid: string): Promise<UserMembership[]> {
  const path = `users/${uid}/memberships`;
  try {
    const q = query(collection(db, 'users', uid, 'memberships'), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as UserMembership);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createCompanyWorkspace(
  user: User,
  payload: {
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
  },
): Promise<Company> {
  const companyId = makeSafeId('CMP');
  const path = `companies/${companyId}`;
  try {
    const openingCapital = round2(payload.openingCash + payload.openingBank);
    const companyData = {
      ownerId: user.uid,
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    // Create company first so security rules can resolve exists(companies/{companyId}) for member write
    await setDoc(doc(db, 'companies', companyId), companyData);

    const batch = writeBatch(db);
    batch.set(doc(db, 'companies', companyId, 'members', user.uid), {
      uid: user.uid,
      displayName: (user.displayName || user.email || 'Owner').slice(0, 120),
      role: 'owner' as UserRole,
      terminalName: payload.terminalName.trim().slice(0, 80) || 'Windows-PC-1',
      joinedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', user.uid, 'memberships', companyId), {
      companyId,
      companyName: companyData.name,
      role: 'owner' as UserRole,
      joinedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', user.uid), {
      activeCompanyId: companyId,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    return { id: companyId, ...companyData };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function deleteSubcollectionDocs(companyId: string, subcollectionName: string): Promise<void> {
  const colPath = `companies/${companyId}/${subcollectionName}`;
  try {
    // Delete in bounded chunks <= 400 to respect Firestore 500-write batch limit
    while (true) {
      const snap = await getDocs(query(collection(db, 'companies', companyId, subcollectionName), limit(400)));
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      await batch.commit();
      if (snap.size < 400) break;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, colPath);
  }
}

export async function deleteCloudCompanyWorkspace(
  uid: string,
  companyId: string,
  nextActiveCompanyId: string | null,
): Promise<void> {
  const companyPath = `companies/${companyId}`;
  // Delete all subcollections while company doc still exists so isCompanyOwner(companyId) evaluates true
  const subcollections = [
    'voucherLines',
    'vouchers',
    'items',
    'parties',
    'gstFilings',
    'terminals',
    'joinCodes',
    'members',
  ];
  for (const sub of subcollections) {
    await deleteSubcollectionDocs(companyId, sub);
  }

  try {
    await deleteDoc(doc(db, 'companies', companyId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, companyPath);
  }

  const membershipPath = `users/${uid}/memberships/${companyId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'memberships', companyId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, membershipPath);
  }

  try {
    await updateDoc(doc(db, 'users', uid), {
      activeCompanyId: nextActiveCompanyId || '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function leaveCompanyWorkspace(
  uid: string,
  companyId: string,
  nextActiveCompanyId: string | null,
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'companies', companyId, 'members', uid)).catch(() => {
      // Company or member record may already have been deleted by the owner
    });
    await deleteDoc(doc(db, 'users', uid, 'memberships', companyId));
    await updateDoc(doc(db, 'users', uid), {
      activeCompanyId: nextActiveCompanyId || '',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/memberships/${companyId}`);
  }
}

export async function updateCompanySettings(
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
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineUpdateCompanySettings(companyId, updates);
    return;
  }
  const path = `companies/${companyId}`;
  try {
    await updateDoc(doc(db, 'companies', companyId), {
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
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createTerminalJoinCode(
  companyId: string,
  uid: string,
  role: 'accountant' | 'operator',
): Promise<JoinCode> {
  const code = `LG${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const path = `companies/${companyId}/joinCodes/${code}`;
  try {
    const data = {
      code,
      role,
      active: true,
      createdBy: uid,
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'companies', companyId, 'joinCodes', code), data);
    return { id: code, ...data };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleJoinCodeActive(
  companyId: string,
  codeId: string,
  active: boolean,
  role: 'accountant' | 'operator',
): Promise<void> {
  const path = `companies/${companyId}/joinCodes/${codeId}`;
  try {
    await updateDoc(doc(db, 'companies', companyId, 'joinCodes', codeId), {
      active,
      role,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function joinCompanyWithPairingKey(
  user: User,
  pairingKey: string,
  terminalName: string,
): Promise<string> {
  const parts = pairingKey.trim().split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Invalid Pairing Key format. Expected CompanyID:JoinCode.');
  }
  const [companyId, code] = [parts[0].trim(), parts[1].trim().toUpperCase()];
  if (!/^[a-zA-Z0-9_-]+$/.test(companyId) || !/^[a-zA-Z0-9_-]+$/.test(code)) {
    throw new Error('Pairing Key contains invalid characters.');
  }

  const codePath = `companies/${companyId}/joinCodes/${code}`;
  try {
    const codeSnap = await getDoc(doc(db, 'companies', companyId, 'joinCodes', code));
    if (!codeSnap.exists() || !codeSnap.data().active) {
      throw new Error('Pairing Key is invalid or deactivated.');
    }
    const assignedRole = codeSnap.data().role as 'accountant' | 'operator';

    // Write member record first (authorizes read of company doc)
    await setDoc(doc(db, 'companies', companyId, 'members', user.uid), {
      uid: user.uid,
      displayName: (user.displayName || user.email || 'Staff').slice(0, 120),
      role: assignedRole,
      terminalName: terminalName.trim().slice(0, 80) || 'Windows-PC',
      joinCode: code,
      joinedAt: serverTimestamp(),
    });

    const compSnap = await getDoc(doc(db, 'companies', companyId));
    const companyName = compSnap.exists() ? (compSnap.data().name as string) : 'Synced Company';

    const batch = writeBatch(db);
    batch.set(doc(db, 'users', user.uid, 'memberships', companyId), {
      companyId,
      companyName: companyName.slice(0, 160),
      role: assignedRole,
      joinedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', user.uid), {
      activeCompanyId: companyId,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return companyId;
  } catch (error) {
    if (error instanceof Error && error.message.includes('Pairing Key')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, codePath);
  }
}

export async function registerTerminalHeartbeat(
  companyId: string,
  user: User,
  terminalName: string,
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineRegisterTerminal(companyId, terminalName);
    return;
  }
  const terminalId = getOrCreateTerminalId();
  const path = `companies/${companyId}/terminals/${terminalId}`;
  try {
    const platform =
      typeof navigator !== 'undefined'
        ? (navigator.userAgent.includes('Windows') ? 'Windows Desktop' : 'Web Workstation')
        : 'Windows Desktop';
    await setDoc(doc(db, 'companies', companyId, 'terminals', terminalId), {
      terminalId,
      name: terminalName.trim().slice(0, 80) || 'Windows-PC',
      platform,
      operatorUid: user.uid,
      operatorName: (user.displayName || user.email || 'Operator').slice(0, 120),
      lastSyncAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveInventoryItem(
  companyId: string,
  uid: string,
  item: Omit<InventoryItem, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
  existingId?: string,
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineSaveInventoryItem(companyId, uid, item, existingId);
    return;
  }
  const itemId = existingId || makeSafeId('ITM');
  const path = `companies/${companyId}/items/${itemId}`;
  try {
    if (existingId) {
      await updateDoc(doc(db, 'companies', companyId, 'items', itemId), {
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
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'companies', companyId, 'items', itemId), {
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function saveParty(
  companyId: string,
  uid: string,
  party: Omit<Party, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
  existingId?: string,
): Promise<string> {
  if (isOfflineCompanyId(companyId)) {
    return offlineSaveParty(companyId, uid, party, existingId);
  }
  const partyId = existingId || makeSafeId('PTY');
  const path = `companies/${companyId}/parties/${partyId}`;
  try {
    if (existingId) {
      await updateDoc(doc(db, 'companies', companyId, 'parties', partyId), {
        name: party.name.trim().slice(0, 160),
        type: party.type,
        gstin: (party.gstin || '').trim().toUpperCase().slice(0, 15),
        stateCode: party.stateCode.slice(0, 2),
        stateName: party.stateName.slice(0, 64),
        phone: (party.phone || '').trim().slice(0, 24),
        email: (party.email || '').trim().slice(0, 120),
        address: (party.address || '').trim().slice(0, 300),
        openingBalance: round2(party.openingBalance),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'companies', companyId, 'parties', partyId), {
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return partyId;
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export interface LineDraftInput {
  item: InventoryItem;
  qty: number;
  rate: number;
  discountPct: number;
  gstRate: number;
  taxableValue?: number;
}

export async function fetchVoucherLinesByVoucherId(
  companyId: string,
  voucherId: string,
): Promise<VoucherLine[]> {
  if (isOfflineCompanyId(companyId)) {
    return [];
  }
  const path = `companies/${companyId}/voucherLines`;
  try {
    const snap = await getDocs(
      query(collection(db, 'companies', companyId, 'voucherLines'), where('voucherId', '==', voucherId)),
    );
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<VoucherLine, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createInvoiceOrPurchase(
  company: Company,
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
    lines: LineDraftInput[];
  },
): Promise<string> {
  if (isOfflineCompanyId(company.id)) {
    return offlineCreateInvoiceOrPurchase(company.id, uid, params);
  }
  const voucherId = makeSafeId(params.voucherType === 'sales' ? 'INV' : 'PUR');
  const path = `companies/${company.id}/vouchers/${voucherId}`;
  try {
    const batch = writeBatch(db);
    let taxableAmount = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    let rcmCgstAmount = 0;
    let rcmSgstAmount = 0;
    let rcmIgstAmount = 0;
    let cogsAmount = 0;
    const isVoucherRcm = Boolean(params.reverseCharge);

    // Aggregate stock deltas per itemId in case same item appears on multiple lines
    const stockDeltaMap = new Map<string, { item: InventoryItem; deltaQty: number; lastRate: number }>();

    for (const line of params.lines) {
      const lineId = makeSafeId('LN');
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

      batch.set(doc(db, 'companies', company.id, 'voucherLines', lineId), {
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
        createdAt: serverTimestamp(),
      });

      const prev = stockDeltaMap.get(line.item.id);
      const signedDelta = params.voucherType === 'sales' ? -line.qty : line.qty;
      const effectiveCostRate = line.qty > 0 ? round2(taxableValue / line.qty) : round2(line.rate * (1 - line.discountPct / 100));
      stockDeltaMap.set(line.item.id, {
        item: line.item,
        deltaQty: round2((prev?.deltaQty || 0) + signedDelta),
        lastRate: effectiveCostRate,
      });
    }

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
      actualPaid >= totalAmount - 0.01
        ? 'paid'
        : actualPaid > 0
          ? 'partial'
          : 'posted';

    batch.set(doc(db, 'companies', company.id, 'vouchers', voucherId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Update stock levels atomically
    for (const [itemId, entry] of stockDeltaMap.entries()) {
      const nextStock = round2(entry.item.currentStock + entry.deltaQty);
      const itemUpdate: Record<string, unknown> = {
        currentStock: nextStock,
        updatedAt: serverTimestamp(),
      };
      if (params.voucherType === 'purchase' && entry.lastRate > 0) {
        // Weighted average purchase price update
        const prevQty = Math.max(0, entry.item.currentStock);
        const addedQty = Math.max(0, entry.deltaQty);
        const denom = prevQty + addedQty;
        if (denom > 0) {
          itemUpdate.purchasePrice = round2(
            (prevQty * entry.item.purchasePrice + addedQty * entry.lastRate) / denom,
          );
        }
      }
      batch.update(doc(db, 'companies', company.id, 'items', itemId), itemUpdate);
    }

    // Increment invoice sequence
    batch.update(doc(db, 'companies', company.id), {
      ...(params.voucherType === 'sales'
        ? { nextSalesSeq: company.nextSalesSeq + 1 }
        : { nextPurchaseSeq: company.nextPurchaseSeq + 1 }),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return voucherId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateInvoiceOrPurchase(
  company: Company,
  uid: string,
  oldVoucher: Voucher,
  allItems: InventoryItem[],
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
    lines: LineDraftInput[];
  },
): Promise<void> {
  if (oldVoucher.status === 'void') {
    throw new Error('Voided vouchers cannot be edited.');
  }
  if (isOfflineCompanyId(company.id)) {
    offlineUpdateInvoiceOrPurchase(company.id, uid, oldVoucher, params);
    return;
  }

  const path = `companies/${company.id}/vouchers/${oldVoucher.id}`;
  try {
    // Query authoritative existing lines from Firestore so stock reversal & cleanup is exact
    const existingSnap = await getDocs(
      query(
        collection(db, 'companies', company.id, 'voucherLines'),
        where('voucherId', '==', oldVoucher.id),
      ),
    );

    const reverseDeltaMap = new Map<string, number>();
    for (const d of existingSnap.docs) {
      const ln = d.data() as VoucherLine;
      const rev = oldVoucher.voucherType === 'sales' ? Number(ln.qty || 0) : -Number(ln.qty || 0);
      reverseDeltaMap.set(ln.itemId, round2((reverseDeltaMap.get(ln.itemId) || 0) + rev));
    }

    let taxableAmount = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;
    let rcmCgstAmount = 0;
    let rcmSgstAmount = 0;
    let rcmIgstAmount = 0;
    let cogsAmount = 0;
    const isVoucherRcm = Boolean(params.reverseCharge);
    const newDeltaMap = new Map<string, { item: InventoryItem; deltaQty: number; lastRate: number }>();

    const linePayloads: { id: string; data: Record<string, unknown> }[] = [];
    for (const line of params.lines) {
      const lineId = makeSafeId('LN');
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

      linePayloads.push({
        id: lineId,
        data: {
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
          createdAt: serverTimestamp(),
        },
      });

      const prev = newDeltaMap.get(line.item.id);
      const signedDelta = params.voucherType === 'sales' ? -line.qty : line.qty;
      const effectiveCostRate = line.qty > 0 ? round2(taxableValue / line.qty) : round2(line.rate * (1 - line.discountPct / 100));
      newDeltaMap.set(line.item.id, {
        item: line.item,
        deltaQty: round2((prev?.deltaQty || 0) + signedDelta),
        lastRate: effectiveCostRate,
      });
    }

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

    const itemMap = new Map(allItems.map((it) => [it.id, it]));
    const touchedItemIds = new Set<string>([
      ...reverseDeltaMap.keys(),
      ...newDeltaMap.keys(),
    ]);

    let batch = writeBatch(db);
    let ops = 0;
    const flushIfNeeded = async () => {
      if (ops >= 400) {
        await batch.commit();
        batch = writeBatch(db);
        ops = 0;
      }
    };

    // Update voucher header
    batch.update(doc(db, 'companies', company.id, 'vouchers', oldVoucher.id), {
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
      updatedAt: serverTimestamp(),
    });
    ops += 1;

    // Delete old voucher lines
    for (const oldDoc of existingSnap.docs) {
      batch.delete(oldDoc.ref);
      ops += 1;
      await flushIfNeeded();
    }

    // Write replacement voucher lines
    for (const lp of linePayloads) {
      batch.set(doc(db, 'companies', company.id, 'voucherLines', lp.id), lp.data);
      ops += 1;
      await flushIfNeeded();
    }

    // Apply net stock deltas across removed, unchanged, and newly added items
    for (const itemId of touchedItemIds) {
      const it = itemMap.get(itemId) || newDeltaMap.get(itemId)?.item;
      if (!it) continue;
      const revQty = reverseDeltaMap.get(itemId) || 0;
      const newEntry = newDeltaMap.get(itemId);
      const newDelta = newEntry?.deltaQty || 0;
      const netDelta = round2(revQty + newDelta);

      if (
        netDelta === 0 &&
        !(params.voucherType === 'purchase' && newEntry && newEntry.lastRate > 0)
      ) {
        continue;
      }

      const itemUpdate: Record<string, unknown> = {
        currentStock: round2(it.currentStock + netDelta),
        updatedAt: serverTimestamp(),
      };
      if (params.voucherType === 'purchase' && newEntry && newEntry.lastRate > 0) {
        const baseQty = Math.max(0, round2(it.currentStock + revQty));
        const addedQty = Math.max(0, newEntry.deltaQty);
        const denom = baseQty + addedQty;
        if (denom > 0) {
          itemUpdate.purchasePrice = round2(
            (baseQty * it.purchasePrice + addedQty * newEntry.lastRate) / denom,
          );
        }
      }
      batch.update(doc(db, 'companies', company.id, 'items', itemId), itemUpdate);
      ops += 1;
      await flushIfNeeded();
    }

    if (ops > 0) {
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function recordExpenseOrSettlement(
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
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineRecordExpenseOrSettlement(companyId, uid, params);
    return;
  }
  const voucherId = makeSafeId(params.voucherType.slice(0, 3).toUpperCase());
  const path = `companies/${companyId}/vouchers/${voucherId}`;
  try {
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

    await setDoc(doc(db, 'companies', companyId, 'vouchers', voucherId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function recordStockAdjustment(
  companyId: string,
  uid: string,
  item: InventoryItem,
  deltaQty: number,
  date: string,
  reason: string,
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineRecordStockAdjustment(companyId, uid, item, deltaQty, date, reason);
    return;
  }
  const voucherId = makeSafeId('ADJ');
  const lineId = makeSafeId('LN');
  const path = `companies/${companyId}/vouchers/${voucherId}`;
  try {
    const batch = writeBatch(db);
    const absQty = Math.abs(round2(deltaQty));
    const valueImpact = round2(-deltaQty * item.purchasePrice); // Shrinkage (+ve expense) if delta < 0
    const vNum = `ADJ-${Date.now().toString().slice(-6)}`;

    batch.set(doc(db, 'companies', companyId, 'vouchers', voucherId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'companies', companyId, 'voucherLines', lineId), {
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
      createdAt: serverTimestamp(),
    });

    batch.update(doc(db, 'companies', companyId, 'items', item.id), {
      currentStock: round2(item.currentStock + deltaQty),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function voidVoucherAndReverseStock(
  companyId: string,
  voucher: Voucher,
  voucherLines: VoucherLine[],
  items: InventoryItem[],
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineVoidVoucherAndReverseStock(companyId, voucher, voucherLines);
    return;
  }
  const path = `companies/${companyId}/vouchers/${voucher.id}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'companies', companyId, 'vouchers', voucher.id), {
      status: 'void',
      paidAmount: voucher.paidAmount,
      notes: voucher.notes ? `${voucher.notes} [VOIDED]` : '[VOIDED]',
      updatedAt: serverTimestamp(),
    });

    if (voucher.voucherType === 'sales' || voucher.voucherType === 'purchase') {
      const itemMap = new Map(items.map((i) => [i.id, i]));
      const deltaMap = new Map<string, number>();
      for (const ln of voucherLines) {
        if (ln.voucherId !== voucher.id) continue;
        const rev = voucher.voucherType === 'sales' ? ln.qty : -ln.qty;
        deltaMap.set(ln.itemId, round2((deltaMap.get(ln.itemId) || 0) + rev));
      }
      for (const [itemId, revQty] of deltaMap.entries()) {
        const it = itemMap.get(itemId);
        if (it) {
          batch.update(doc(db, 'companies', companyId, 'items', itemId), {
            currentStock: round2(it.currentStock + revQty),
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function bulkDeleteVouchers(
  companyId: string,
  vouchersToDelete: Voucher[],
  items: InventoryItem[],
): Promise<{ deletedVouchers: number; deletedLines: number }> {
  if (vouchersToDelete.length === 0) {
    return { deletedVouchers: 0, deletedLines: 0 };
  }
  if (isOfflineCompanyId(companyId)) {
    return offlineBulkDeleteVouchers(companyId, vouchersToDelete);
  }

  const path = `companies/${companyId}/vouchers`;
  try {
    const voucherMap = new Map(vouchersToDelete.map((v) => [v.id, v]));
    const voucherIds = Array.from(voucherMap.keys());
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const deltaMap = new Map<string, number>();
    const lineDocsToDelete: ReturnType<typeof doc>[] = [];

    // Fetch all voucherLines for the selected vouchers in chunks of 30 (Firestore 'in' limit)
    for (let i = 0; i < voucherIds.length; i += 30) {
      const chunk = voucherIds.slice(i, i + 30);
      const q = query(
        collection(db, 'companies', companyId, 'voucherLines'),
        where('voucherId', 'in', chunk),
      );
      const snap = await getDocs(q);
      for (const lineDoc of snap.docs) {
        lineDocsToDelete.push(lineDoc.ref);
        const ln = lineDoc.data() as VoucherLine;
        const parent = voucherMap.get(ln.voucherId);
        if (
          parent &&
          parent.status !== 'void' &&
          (parent.voucherType === 'sales' || parent.voucherType === 'purchase')
        ) {
          const rev = parent.voucherType === 'sales' ? ln.qty : -ln.qty;
          deltaMap.set(ln.itemId, round2((deltaMap.get(ln.itemId) || 0) + rev));
        }
      }
    }

    let batch = writeBatch(db);
    let ops = 0;

    const flushIfNeeded = async () => {
      if (ops >= 400) {
        await batch.commit();
        batch = writeBatch(db);
        ops = 0;
      }
    };

    for (const lineRef of lineDocsToDelete) {
      batch.delete(lineRef);
      ops += 1;
      await flushIfNeeded();
    }

    for (const voucherId of voucherIds) {
      batch.delete(doc(db, 'companies', companyId, 'vouchers', voucherId));
      ops += 1;
      await flushIfNeeded();
    }

    for (const [itemId, revQty] of deltaMap.entries()) {
      if (!revQty) continue;
      const it = itemMap.get(itemId);
      if (it) {
        batch.update(doc(db, 'companies', companyId, 'items', itemId), {
          currentStock: round2(it.currentStock + revQty),
          updatedAt: serverTimestamp(),
        });
        ops += 1;
        await flushIfNeeded();
      }
    }

    if (ops > 0) {
      await batch.commit();
    }

    return {
      deletedVouchers: voucherIds.length,
      deletedLines: lineDocsToDelete.length,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertGstFiling(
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
): Promise<void> {
  if (isOfflineCompanyId(companyId)) {
    offlineUpsertGstFiling(companyId, uid, filing, existingFiling);
    return;
  }
  const filingId = existingFiling?.id || `${filing.returnType.replace('-', '')}_${filing.period}`;
  const path = `companies/${companyId}/gstFilings/${filingId}`;
  try {
    if (existingFiling) {
      await updateDoc(doc(db, 'companies', companyId, 'gstFilings', filingId), {
        status: filing.status,
        arn: filing.arn.trim().slice(0, 40),
        filedDate: filing.filedDate.slice(0, 10),
        taxableTotal: Math.max(0, round2(filing.taxableTotal)),
        taxTotal: Math.max(0, round2(filing.taxTotal)),
        itcTotal: Math.max(0, round2(filing.itcTotal)),
        netPayable: round2(filing.netPayable),
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'companies', companyId, 'gstFilings', filingId), {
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existingFiling ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function seedSampleBusinessData(company: Company, uid: string): Promise<void> {
  if (isOfflineCompanyId(company.id)) {
    offlineSeedSampleBusinessData(company, uid);
    return;
  }
  const path = `companies/${company.id}/items`;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const batch = writeBatch(db);

    const item1Id = makeSafeId('ITM');
    const item2Id = makeSafeId('ITM');
    const item3Id = makeSafeId('ITM');
    const item4Id = makeSafeId('ITM');

    const sampleItems = [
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
      },
    ];

    for (const it of sampleItems) {
      const { id, ...rest } = it;
      batch.set(doc(db, 'companies', company.id, 'items', id), {
        ...rest,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const custId = makeSafeId('PTY');
    const suppId = makeSafeId('PTY');

    batch.set(doc(db, 'companies', company.id, 'parties', custId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'companies', company.id, 'parties', suppId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Opening stock capital adjustment so Balance Sheet stays exact
    const openingStockTotal = sampleItems.reduce(
      (s, i) => s + i.openingStock * i.purchasePrice,
      0,
    );
    batch.update(doc(db, 'companies', company.id), {
      openingCapital: round2(company.openingCash + company.openingBank + openingStockTotal),
      nextSalesSeq: company.nextSalesSeq + 1,
      updatedAt: serverTimestamp(),
    });

    // One posted intra-state sales invoice (2 laptops + 2 monitors)
    const saleId = makeSafeId('INV');
    const invNum = `INV-${String(company.nextSalesSeq).padStart(4, '0')}`;
    const ln1Taxable = 2 * 58500;
    const ln2Taxable = 2 * 24200;
    const totalTaxable = ln1Taxable + ln2Taxable; // 165,400
    const cgst = round2(totalTaxable * 0.09);
    const sgst = round2(totalTaxable * 0.09);
    const totalAmt = round2(totalTaxable + cgst + sgst);
    const cogs = 2 * 48000 + 2 * 18500;

    batch.set(doc(db, 'companies', company.id, 'vouchers', saleId), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'companies', company.id, 'voucherLines', makeSafeId('LN')), {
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
      createdAt: serverTimestamp(),
    });

    batch.set(doc(db, 'companies', company.id, 'voucherLines', makeSafeId('LN')), {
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
      createdAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCompanyJoinCodes(companyId: string): Promise<JoinCode[]> {
  const path = `companies/${companyId}/joinCodes`;
  try {
    const q = query(collection(db, 'companies', companyId, 'joinCodes'), orderBy('createdAt', 'desc'), limit(20));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<JoinCode, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function bulkImportInventoryItems(
  companyId: string,
  uid: string,
  rows: ParsedItemImportRow[],
): Promise<{ created: number; updated: number }> {
  if (isOfflineCompanyId(companyId)) {
    return offlineBulkImportItems(companyId, uid, rows);
  }
  const actionable = rows.filter((r) => r.action === 'create' || r.action === 'update');
  if (actionable.length === 0) return { created: 0, updated: 0 };

  const path = `companies/${companyId}/items`;
  let created = 0;
  let updated = 0;

  try {
    const CHUNK = 400;
    for (let i = 0; i < actionable.length; i += CHUNK) {
      const slice = actionable.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      for (const row of slice) {
        if (row.action === 'update' && row.existingItem) {
          const stockDelta = round2(row.openingStock - row.existingItem.openingStock);
          batch.update(doc(db, 'companies', companyId, 'items', row.existingItem.id), {
            sku: row.sku.trim().slice(0, 40),
            name: row.name.trim().slice(0, 160),
            category: row.category.trim().slice(0, 80) || 'General',
            hsnCode: row.hsnCode.trim().slice(0, 12) || '9999',
            unit: row.unit.trim().slice(0, 16) || 'NOS',
            purchasePrice: Math.max(0, round2(row.purchasePrice)),
            sellingPrice: Math.max(0, round2(row.sellingPrice)),
            gstRate: Math.min(28, Math.max(0, round2(row.gstRate))),
            openingStock: Math.max(0, round2(row.openingStock)),
            currentStock: round2(row.existingItem.currentStock + stockDelta),
            reorderLevel: Math.max(0, round2(row.reorderLevel)),
            updatedAt: serverTimestamp(),
          });
          updated += 1;
        } else if (row.action === 'create') {
          const itemId = makeSafeId('ITM');
          batch.set(doc(db, 'companies', companyId, 'items', itemId), {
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
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          created += 1;
        }
      }
      await batch.commit();
    }
    return { created, updated };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function bulkImportVouchers(
  company: Company,
  uid: string,
  voucherType: 'sales' | 'purchase',
  groups: ParsedVoucherImportGroup[],
): Promise<{ vouchersCreated: number; partiesCreated: number }> {
  if (isOfflineCompanyId(company.id)) {
    return offlineBulkImportVouchers(company.id, uid, voucherType, groups);
  }

  const validGroups = groups.filter(
    (g) => g.action === 'create' && g.errors.length === 0 && g.lines.length > 0,
  );
  if (validGroups.length === 0) return { vouchersCreated: 0, partiesCreated: 0 };

  const path = `companies/${company.id}/vouchers`;
  try {
    // 1. Create any missing parties first (deduplicated by name)
    const createdPartyMap = new Map<string, string>();
    let partyBatch = writeBatch(db);
    let partyOps = 0;
    let partiesCreated = 0;

    for (const grp of validGroups) {
      if (!grp.partyId && grp.createNewParty) {
        const key = grp.partyName.trim().toLowerCase();
        if (!createdPartyMap.has(key)) {
          const partyId = makeSafeId('PTY');
          partyBatch.set(doc(db, 'companies', company.id, 'parties', partyId), {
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
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          createdPartyMap.set(key, partyId);
          partiesCreated += 1;
          partyOps += 1;
          if (partyOps >= 400) {
            await partyBatch.commit();
            partyBatch = writeBatch(db);
            partyOps = 0;
          }
        }
      }
    }
    if (partyOps > 0) {
      await partyBatch.commit();
    }

    // 2. Write vouchers + lines in batches (each voucher + all its lines in same batch for existsAfter rule)
    const touchedItems = new Map<string, { currentStock: number; purchasePrice: number }>();
    for (const grp of validGroups) {
      for (const ln of grp.lines) {
        if (!touchedItems.has(ln.item.id)) {
          touchedItems.set(ln.item.id, {
            currentStock: ln.item.currentStock,
            purchasePrice: ln.item.purchasePrice,
          });
        }
      }
    }

    let vBatch = writeBatch(db);
    let vOps = 0;

    for (const grp of validGroups) {
      const neededOps = 1 + grp.lines.length;
      if (vOps > 0 && vOps + neededOps > 400) {
        await vBatch.commit();
        vBatch = writeBatch(db);
        vOps = 0;
      }

      const voucherId = makeSafeId(voucherType === 'sales' ? 'IMP_INV' : 'IMP_PUR');
      const resolvedPartyId =
        grp.partyId ||
        (grp.createNewParty ? createdPartyMap.get(grp.partyName.trim().toLowerCase()) || '' : '');

      let taxableAmount = 0;
      let cgstAmount = 0;
      let sgstAmount = 0;
      let igstAmount = 0;
      let cogsAmount = 0;

      for (const ln of grp.lines) {
        const live = touchedItems.get(ln.item.id)!;
        const costAtSale =
          voucherType === 'sales' ? round2(ln.qty * live.purchasePrice) : ln.taxableValue;

        taxableAmount = round2(taxableAmount + ln.taxableValue);
        cgstAmount = round2(cgstAmount + ln.cgstAmount);
        sgstAmount = round2(sgstAmount + ln.sgstAmount);
        igstAmount = round2(igstAmount + ln.igstAmount);
        cogsAmount = round2(cogsAmount + (voucherType === 'sales' ? costAtSale : 0));

        vBatch.set(doc(db, 'companies', company.id, 'voucherLines', makeSafeId('LN')), {
          voucherId,
          voucherType,
          voucherNumber: grp.voucherNumber.trim().slice(0, 40),
          date: grp.date.slice(0, 10),
          itemId: ln.item.id,
          itemName: ln.item.name.slice(0, 160),
          sku: (ln.item.sku || 'SKU').slice(0, 40),
          hsnCode: (ln.item.hsnCode || '9999').slice(0, 12),
          unit: (ln.item.unit || 'NOS').slice(0, 16),
          qty: round2(ln.qty),
          rate: round2(ln.rate),
          discountPct: round2(ln.discountPct),
          gstRate: round2(ln.gstRate),
          taxableValue: ln.taxableValue,
          cgstAmount: ln.cgstAmount,
          sgstAmount: ln.sgstAmount,
          igstAmount: ln.igstAmount,
          lineTotal: ln.lineTotal,
          costAtSale,
          createdBy: uid,
          createdAt: serverTimestamp(),
        });

        const signedDelta = voucherType === 'sales' ? -ln.qty : ln.qty;
        const effectiveRate =
          ln.qty > 0 && ln.taxableValue > 0
            ? round2(ln.taxableValue / ln.qty)
            : round2(ln.rate * (1 - ln.discountPct / 100));
        if (voucherType === 'purchase' && effectiveRate > 0) {
          const prevQty = Math.max(0, live.currentStock);
          const addedQty = Math.max(0, signedDelta);
          const denom = prevQty + addedQty;
          if (denom > 0) {
            live.purchasePrice = round2(
              (prevQty * live.purchasePrice + addedQty * effectiveRate) / denom,
            );
          }
        }
        live.currentStock = round2(live.currentStock + signedDelta);
      }

      const totalAmount = round2(taxableAmount + cgstAmount + sgstAmount + igstAmount);
      const actualPaid =
        grp.paymentMode === 'credit'
          ? Math.min(totalAmount, Math.max(0, round2(grp.paidAmount)))
          : totalAmount;
      const status =
        actualPaid >= totalAmount - 0.01 ? 'paid' : actualPaid > 0 ? 'partial' : 'posted';

      vBatch.set(doc(db, 'companies', company.id, 'vouchers', voucherId), {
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
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      vOps += neededOps;
    }

    if (vOps > 0) {
      await vBatch.commit();
    }

    // 3. Apply accumulated stock/cost updates and sequence increment
    const itemEntries = Array.from(touchedItems.entries());
    let finalBatch = writeBatch(db);
    let finalOps = 0;

    for (const [itemId, stats] of itemEntries) {
      const updatePayload: Record<string, unknown> = {
        currentStock: stats.currentStock,
        updatedAt: serverTimestamp(),
      };
      if (voucherType === 'purchase') {
        updatePayload.purchasePrice = stats.purchasePrice;
      }
      finalBatch.update(doc(db, 'companies', company.id, 'items', itemId), updatePayload);
      finalOps += 1;
      if (finalOps >= 400) {
        await finalBatch.commit();
        finalBatch = writeBatch(db);
        finalOps = 0;
      }
    }

    finalBatch.update(doc(db, 'companies', company.id), {
      ...(voucherType === 'sales'
        ? { nextSalesSeq: company.nextSalesSeq + validGroups.length }
        : { nextPurchaseSeq: company.nextPurchaseSeq + validGroups.length }),
      updatedAt: serverTimestamp(),
    });
    await finalBatch.commit();

    return { vouchersCreated: validGroups.length, partiesCreated };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
