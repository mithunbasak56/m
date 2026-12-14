export interface IndianState {
  code: string;
  name: string;
}

export const INDIAN_STATES: IndianState[] = [
  { code: '01', name: 'Jammu & Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
];

export type UserRole = 'owner' | 'accountant' | 'operator';

export interface UserMembership {
  companyId: string;
  companyName: string;
  role: UserRole;
  joinedAt?: unknown;
}

export interface Company {
  id: string;
  ownerId: string;
  name: string;
  gstin?: string;
  stateCode: string;
  stateName: string;
  address?: string;
  phone?: string;
  email?: string;
  financialYear: string;
  openingCash: number;
  openingBank: number;
  openingCapital: number;
  nextSalesSeq: number;
  nextPurchaseSeq: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CompanyMember {
  id: string;
  uid: string;
  displayName: string;
  role: UserRole;
  terminalName: string;
  joinCode?: string;
  joinedAt?: unknown;
}

export interface JoinCode {
  id: string;
  code: string;
  role: 'accountant' | 'operator';
  active: boolean;
  createdBy: string;
  createdAt?: unknown;
}

export interface Terminal {
  id: string;
  terminalId: string;
  name: string;
  platform: string;
  operatorUid: string;
  operatorName: string;
  lastSyncAt?: { toDate?: () => Date } | unknown;
}

export interface InventoryItem {
  id: string;
  sku: string;
  name: string;
  category: string;
  hsnCode: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  gstRate: number;
  openingStock: number;
  currentStock: number;
  reorderLevel: number;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type PartyType = 'customer' | 'supplier' | 'both';

export interface Party {
  id: string;
  name: string;
  type: PartyType;
  gstin?: string;
  stateCode: string;
  stateName: string;
  phone?: string;
  email?: string;
  address?: string;
  openingBalance: number; // +ve = Receivable from customer, -ve = Payable to supplier
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type VoucherType = 'sales' | 'purchase' | 'expense' | 'receipt' | 'payment' | 'stock_adjustment';
export type SupplyType = 'intra' | 'inter' | 'na';
export type PaymentMode = 'cash' | 'bank' | 'credit' | 'na';
export type VoucherStatus = 'posted' | 'paid' | 'partial' | 'void';
export type ExtraChargeMode = 'bill' | 'cash' | 'bank';

export interface Voucher {
  id: string;
  voucherType: VoucherType;
  voucherNumber: string;
  date: string; // YYYY-MM-DD
  dueDate?: string;
  partyId?: string;
  partyName: string;
  partyGstin?: string;
  partyStateCode?: string;
  supplyType: SupplyType;
  paymentMode: PaymentMode;
  paidAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
  cogsAmount: number;
  expenseCategory?: string;
  notes?: string;
  status: VoucherStatus;
  reverseCharge?: boolean;
  extraChargeLabel?: string;
  extraChargeAmount?: number;
  extraChargeGstRate?: number;
  extraChargeRcm?: boolean;
  extraChargeMode?: ExtraChargeMode;
  rcmCgstAmount?: number;
  rcmSgstAmount?: number;
  rcmIgstAmount?: number;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VoucherLine {
  id: string;
  voucherId: string;
  voucherType: 'sales' | 'purchase' | 'stock_adjustment';
  voucherNumber: string;
  date: string;
  itemId: string;
  itemName: string;
  sku: string;
  hsnCode: string;
  unit: string;
  qty: number;
  rate: number;
  discountPct: number;
  gstRate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
  costAtSale: number;
  createdBy: string;
  createdAt?: unknown;
}

export interface GstFiling {
  id: string;
  returnType: 'GSTR-1' | 'GSTR-3B';
  period: string; // YYYY-MM
  status: 'draft' | 'ready' | 'filed';
  arn?: string;
  filedDate?: string;
  taxableTotal: number;
  taxTotal: number;
  itcTotal: number;
  netPayable: number;
  updatedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type NavSection =
  | 'overview'
  | 'sales'
  | 'purchases'
  | 'payments'
  | 'inventory'
  | 'parties'
  | 'reports'
  | 'gst'
  | 'windows';
