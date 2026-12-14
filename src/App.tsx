import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  ArrowLeftRight,
  BarChart3,
  Boxes,
  Building2,
  FileSpreadsheet,
  IndianRupee,
  Laptop,
  LayoutDashboard,
  LogOut,
  Menu,
  PackagePlus,
  Plus,
  ReceiptText,
  Users,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  testConnection,
} from './firebase';
import {
  Company,
  GstFiling,
  InventoryItem,
  NavSection,
  Party,
  Terminal,
  UserMembership,
  Voucher,
  VoucherLine,
} from './types';
import {
  ensureUserProfile,
  fetchUserMemberships,
  getSavedTerminalName,
  registerTerminalHeartbeat,
  setActiveCompanyId,
} from './services/firestoreService';
import {
  getOfflineActiveCompanyId,
  getOfflineCompanyBundle,
  isOfflineCompanyId,
  isOfflineModeEnabled,
  listOfflineCompanies,
  setOfflineActiveCompanyId,
  setOfflineModeEnabled,
  subscribeOfflineWorkspace,
} from './services/offlineStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { AuthGate } from './components/AuthGate';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { OverviewDashboard } from './components/OverviewDashboard';
import { SalesModule } from './components/SalesModule';
import { PurchaseModule } from './components/PurchaseModule';
import { InventoryModule } from './components/InventoryModule';
import { PaymentReceiptModule } from './components/PaymentReceiptModule';
import { PartiesExpensesModule } from './components/PartiesExpensesModule';
import { FinancialReportsModule } from './components/FinancialReportsModule';
import { GstFilingModule } from './components/GstFilingModule';
import { WindowsDeploymentModule } from './components/WindowsDeploymentModule';
import { CompanyManagerModal, CompanyManagerTab } from './components/CompanyManagerModal';
import { AppDetailsStrip } from './components/AppDetailsStrip';

const NAV_ITEMS: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'sales', label: 'Sales Entry', icon: ReceiptText },
  { id: 'purchases', label: 'Purchase Entry', icon: PackagePlus },
  { id: 'payments', label: 'Payment & Receipt', icon: ArrowLeftRight },
  { id: 'inventory', label: 'Inventory & Stock', icon: Boxes },
  { id: 'parties', label: 'Parties & Expenses', icon: Users },
  { id: 'reports', label: 'P&L & Balance Sheet', icon: BarChart3 },
  { id: 'gst', label: 'GST Return Filing', icon: FileSpreadsheet },
  { id: 'windows', label: 'Windows Setup & PCs', icon: Laptop },
];

function WorkspaceShell() {
  const initialOfflineId =
    typeof window !== 'undefined' && isOfflineModeEnabled() ? getOfflineActiveCompanyId() : null;
  const initialOfflineBundle = initialOfflineId
    ? getOfflineCompanyBundle(initialOfflineId)
    : null;

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(Boolean(initialOfflineId));
  const [memberships, setMemberships] = useState<UserMembership[]>([]);
  const [activeCompanyId, setActiveCompId] = useState<string | null>(initialOfflineId);
  const [company, setCompany] = useState<Company | null>(initialOfflineBundle?.company ?? null);
  const [items, setItems] = useState<InventoryItem[]>(initialOfflineBundle?.items ?? []);
  const [parties, setParties] = useState<Party[]>(initialOfflineBundle?.parties ?? []);
  const [vouchers, setVouchers] = useState<Voucher[]>(initialOfflineBundle?.vouchers ?? []);
  const [voucherLines, setVoucherLines] = useState<VoucherLine[]>(
    initialOfflineBundle?.voucherLines ?? [],
  );
  const [gstFilings, setGstFilings] = useState<GstFiling[]>(
    initialOfflineBundle?.gstFilings ?? [],
  );
  const [terminals, setTerminals] = useState<Terminal[]>(initialOfflineBundle?.terminals ?? []);
  const [activeNav, setActiveNav] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [offlineMode, setOfflineMode] = useState<boolean>(() => Boolean(initialOfflineId));
  const [companyModalOpen, setCompanyModalOpen] = useState(false);
  const [companyModalTab, setCompanyModalTab] = useState<CompanyManagerTab>('list');

  useEffect(() => {
    if (!initialOfflineId && navigator.onLine !== false) {
      testConnection();
    }
  }, []);

  useEffect(() => {
    const offlineFallbackTimer =
      !authReady && navigator.onLine === false
        ? window.setTimeout(() => setAuthReady(true), 250)
        : undefined;

    const unsub = onAuthStateChanged(auth, async (u) => {
      if (offlineFallbackTimer) window.clearTimeout(offlineFallbackTimer);
      setUser(u);
      if (isOfflineModeEnabled()) {
        const offlineId = getOfflineActiveCompanyId();
        if (offlineId) {
          setOfflineMode(true);
          setActiveCompId(offlineId);
          setAuthReady(true);
          return;
        }
      }
      if (u) {
        try {
          const prefCompId = await ensureUserProfile(u);
          const list = await fetchUserMemberships(u.uid);
          setMemberships(list);
          const resolvedId =
            prefCompId && list.some((m) => m.companyId === prefCompId)
              ? prefCompId
              : list[0]?.companyId || null;
          setActiveCompId(resolvedId);
        } catch {
          setActiveCompId(null);
        }
      } else {
        setMemberships([]);
        setActiveCompId(null);
        setCompany(null);
      }
      setAuthReady(true);
    });
    return () => {
      if (offlineFallbackTimer) window.clearTimeout(offlineFallbackTimer);
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!authReady || !activeCompanyId) return;

    if (offlineMode || isOfflineCompanyId(activeCompanyId)) {
      const unsubOffline = subscribeOfflineWorkspace(activeCompanyId, (bundle) => {
        if (bundle) {
          setCompany(bundle.company);
          setItems(bundle.items);
          setParties(bundle.parties);
          setVouchers(bundle.vouchers);
          setVoucherLines(bundle.voucherLines);
          setGstFilings(bundle.gstFilings);
          setTerminals(bundle.terminals);
        } else {
          const remaining = listOfflineCompanies();
          if (remaining.length > 0) {
            setOfflineActiveCompanyId(remaining[0].id);
            setActiveCompId(remaining[0].id);
          } else {
            setOfflineModeEnabled(false);
            setOfflineMode(false);
            setActiveCompId(null);
            setCompany(null);
          }
        }
        setDataLoading(false);
      });
      return unsubOffline;
    }

    if (!user) return;

    setDataLoading(true);
    const compId = activeCompanyId;

    registerTerminalHeartbeat(compId, user, getSavedTerminalName()).catch(() => {});

    const unsubCompany = onSnapshot(
      doc(db, 'companies', compId),
      (snap) => {
        if (snap.exists()) {
          setCompany({ id: snap.id, ...(snap.data() as Omit<Company, 'id'>) });
          setDataLoading(false);
        } else {
          setCompany(null);
          fetchUserMemberships(user.uid)
            .then((list) => {
              const filtered = list.filter((m) => m.companyId !== compId);
              setMemberships(filtered);
              const fallbackId = filtered[0]?.companyId || null;
              setActiveCompId(fallbackId);
            })
            .catch(() => {
              setActiveCompId(null);
            })
            .finally(() => {
              setDataLoading(false);
            });
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `companies/${compId}`),
    );

    const unsubItems = onSnapshot(
      query(collection(db, 'companies', compId, 'items'), orderBy('name', 'asc'), limit(200)),
      (snap) => {
        setItems(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/items`),
    );

    const unsubParties = onSnapshot(
      query(collection(db, 'companies', compId, 'parties'), orderBy('name', 'asc'), limit(200)),
      (snap) => {
        setParties(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Party, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/parties`),
    );

    const unsubVouchers = onSnapshot(
      query(collection(db, 'companies', compId, 'vouchers'), orderBy('date', 'desc'), limit(1500)),
      (snap) => {
        setVouchers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Voucher, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/vouchers`),
    );

    const unsubLines = onSnapshot(
      query(collection(db, 'companies', compId, 'voucherLines'), orderBy('date', 'desc'), limit(10000)),
      (snap) => {
        setVoucherLines(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<VoucherLine, 'id'>) })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/voucherLines`),
    );

    const unsubGst = onSnapshot(
      query(collection(db, 'companies', compId, 'gstFilings'), limit(50)),
      (snap) => {
        setGstFilings(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<GstFiling, 'id'>) })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/gstFilings`),
    );

    const unsubTerminals = onSnapshot(
      query(collection(db, 'companies', compId, 'terminals'), limit(30)),
      (snap) => {
        setTerminals(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Terminal, 'id'>) })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `companies/${compId}/terminals`),
    );

    return () => {
      unsubCompany();
      unsubItems();
      unsubParties();
      unsubVouchers();
      unsubLines();
      unsubGst();
      unsubTerminals();
    };
  }, [authReady, user, activeCompanyId]);

  const handleCompanyReady = async (newCompanyId: string) => {
    setOfflineModeEnabled(false);
    setOfflineMode(false);
    if (user) {
      const list = await fetchUserMemberships(user.uid);
      setMemberships(list);
    }
    setActiveCompId(newCompanyId);
  };

  const handleEnterOfflineCompany = (offlineCompanyId: string) => {
    setOfflineModeEnabled(true);
    setOfflineActiveCompanyId(offlineCompanyId);
    setOfflineMode(true);
    setActiveCompId(offlineCompanyId);
    setActiveNav('overview');
  };

  const handleSwitchCompany = async (compId: string) => {
    if (isOfflineCompanyId(compId)) {
      setOfflineActiveCompanyId(compId);
      setActiveCompId(compId);
      return;
    }
    if (!user) return;
    setOfflineModeEnabled(false);
    setOfflineMode(false);
    setActiveCompId(compId);
    await setActiveCompanyId(user.uid, compId);
  };

  const openCompanyManager = (tab: CompanyManagerTab = 'list') => {
    setCompanyModalTab(tab);
    setCompanyModalOpen(true);
    setMobileMenuOpen(false);
  };

  const handleCompanyAdded = async (newCompanyId: string, isOffline: boolean) => {
    if (isOffline) {
      handleEnterOfflineCompany(newCompanyId);
      return;
    }
    await handleCompanyReady(newCompanyId);
    setActiveNav('overview');
  };

  const handleCompanyRemoved = async (
    deletedCompanyId: string,
    nextCompanyId: string | null,
    isOffline: boolean,
  ) => {
    if (isOffline) {
      setOfflineMode(Boolean(nextCompanyId));
      setActiveCompId(nextCompanyId);
      if (!nextCompanyId) {
        setCompany(null);
      }
      setActiveNav('overview');
      return;
    }
    if (user) {
      try {
        const list = await fetchUserMemberships(user.uid);
        setMemberships(list.filter((m) => m.companyId !== deletedCompanyId));
      } catch {
        setMemberships((prev) => prev.filter((m) => m.companyId !== deletedCompanyId));
      }
    }
    setActiveCompId(nextCompanyId);
    if (!nextCompanyId) {
      setCompany(null);
    }
    setActiveNav('overview');
  };

  const handleExitWorkspace = async () => {
    if (offlineMode || isOfflineCompanyId(activeCompanyId)) {
      setOfflineModeEnabled(false);
      setOfflineMode(false);
      setActiveCompId(null);
      setCompany(null);
      return;
    }
    await signOut(auth);
  };

  const isRunningOffline = offlineMode || isOfflineCompanyId(activeCompanyId);

  if (!authReady || (!user && !isRunningOffline) || !activeCompanyId) {
    return (
      <>
        <AuthGate
          user={user}
          authLoading={!authReady}
          hasCompany={Boolean(activeCompanyId)}
          onCompanyReady={handleCompanyReady}
          onEnterOfflineCompany={handleEnterOfflineCompany}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (dataLoading || !company) {
    return (
      <div className="min-h-dvh relative flex items-center justify-center p-6">
        <AmbientBackdrop />
        <div className="w-full max-w-md bg-white/85 backdrop-blur-xl border border-white/70 rounded-xl p-8 space-y-4 shadow-sm">
          <div className="h-5 w-48 bg-slate-200 rounded animate-pulse" />
          <div className="h-4 w-full bg-slate-100 rounded animate-pulse" />
          <div className="h-4 w-3/4 bg-slate-100 rounded animate-pulse" />
        </div>
      </div>
    );
  }

  const activeSectionMeta = NAV_ITEMS.find((n) => n.id === activeNav) || NAV_ITEMS[0];
  const effectiveUid = user?.uid || 'offline-local-owner';
  const offlineCompanyList = isRunningOffline ? listOfflineCompanies() : [];

  return (
    <div className="min-h-dvh relative flex">
      <AmbientBackdrop />

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-56 xl:w-60 lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 overflow-hidden bg-gradient-to-b from-slate-900/60 via-blue-950/55 to-teal-950/60 backdrop-blur-2xl saturate-150 text-white border-r border-white/20 shadow-[4px_0_28px_rgba(15,23,42,0.16)] shrink-0 no-print">
        {/* Internal soft blurred color washes for rich glass depth */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
          <div className="absolute -top-16 -left-16 w-56 h-56 rounded-full bg-sky-400/35 blur-3xl" />
          <div className="absolute top-1/3 -right-14 w-52 h-52 rounded-full bg-indigo-500/30 blur-3xl" />
          <div className="absolute -bottom-16 -left-10 w-60 h-60 rounded-full bg-teal-400/30 blur-3xl" />
        </div>

        <div className="px-5 py-4 border-b border-white/15 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-400/25 via-blue-500/25 to-teal-400/30 border border-white/25 flex items-center justify-center shadow-inner shrink-0"
            >
              <IndianRupee className="w-4 h-4 text-sky-100" />
            </span>
            <span className="text-lg font-bold tracking-tight bg-gradient-to-r from-white via-sky-100 to-teal-200 bg-clip-text text-transparent whitespace-nowrap shrink-0">
              LedgerGrid
            </span>
          </div>
        </div>

        <div className="px-4 py-3.5 border-b border-white/15 space-y-2">
          {isRunningOffline && offlineCompanyList.length > 1 ? (
            <select
              value={company.id}
              onChange={(e) => handleSwitchCompany(e.target.value)}
              className="w-full bg-white/12 hover:bg-white/18 text-white text-xs font-medium px-2.5 py-2 rounded-lg border border-white/20 backdrop-blur-md focus:outline-none focus:ring-2 focus:ring-sky-400 transition-colors"
            >
              {offlineCompanyList.map((c) => (
                <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                  {c.name} (Offline)
                </option>
              ))}
            </select>
          ) : !isRunningOffline && memberships.length > 1 ? (
            <select
              value={company.id}
              onChange={(e) => handleSwitchCompany(e.target.value)}
              className="w-full bg-white/12 hover:bg-white/18 text-white text-xs font-medium px-2.5 py-2 rounded-lg border border-white/20 backdrop-blur-md focus:outline-none focus:ring-2 focus:ring-sky-400 transition-colors"
            >
              {memberships.map((m) => (
                <option key={m.companyId} value={m.companyId} className="bg-slate-900 text-white">
                  {m.companyName}
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-lg bg-white/10 border border-white/15 px-3 py-2 backdrop-blur-md">
              <div className="text-xs font-semibold text-white truncate">{company.name}</div>
              <div className="text-xs text-sky-100/85 font-mono mt-0.5 truncate">
                {isRunningOffline ? 'Offline Local Mode' : company.gstin || `FY ${company.financialYear}`}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => openCompanyManager('add')}
              className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-sky-100 bg-white/10 hover:bg-white/18 border border-white/15 rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-3 h-3 shrink-0" />
              Add Company
            </button>
            <button
              type="button"
              onClick={() => openCompanyManager('list')}
              className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-sky-100 bg-white/10 hover:bg-white/18 border border-white/15 rounded-md transition-colors whitespace-nowrap"
            >
              <Building2 className="w-3 h-3 shrink-0" />
              Manage ({isRunningOffline ? offlineCompanyList.length : memberships.length})
            </button>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`relative w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors text-left whitespace-nowrap z-10 ${
                  active ? 'text-white' : 'text-slate-100/85 hover:text-white hover:bg-white/12'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sidebar-active-nav"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className="absolute inset-0 bg-gradient-to-r from-sky-500/90 via-blue-600/90 to-teal-500/90 border border-white/25 rounded-lg shadow-md shadow-sky-950/30 -z-10"
                  />
                )}
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-3.5 border-t border-white/15 bg-slate-950/20 backdrop-blur-md flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-white truncate">
              {user ? user.displayName || user.email : 'Offline Administrator'}
            </div>
            <div className="text-xs text-sky-100/75 truncate">{getSavedTerminalName()}</div>
          </div>
          <button
            type="button"
            onClick={handleExitWorkspace}
            title={isRunningOffline ? 'Switch / Sign In' : 'Sign Out'}
            className="p-2 text-slate-200 hover:text-white hover:bg-white/15 rounded-md shrink-0 transition-colors"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex no-print">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 bg-slate-900/45 backdrop-blur-sm"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.aside
              initial={{ x: -260 }}
              animate={{ x: 0 }}
              exit={{ x: -260 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="relative overflow-hidden w-64 bg-gradient-to-b from-slate-900/75 via-blue-950/70 to-teal-950/75 backdrop-blur-2xl saturate-150 text-white border-r border-white/20 shadow-2xl flex flex-col h-full z-10"
            >
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
                <div className="absolute -top-16 -left-16 w-56 h-56 rounded-full bg-sky-400/35 blur-3xl" />
                <div className="absolute top-1/3 -right-14 w-52 h-52 rounded-full bg-indigo-500/30 blur-3xl" />
                <div className="absolute -bottom-16 -left-10 w-60 h-60 rounded-full bg-teal-400/30 blur-3xl" />
              </div>

              <div className="px-5 py-4 border-b border-white/15 flex items-center justify-between">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    aria-hidden="true"
                    className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-400/25 via-blue-500/25 to-teal-400/30 border border-white/25 flex items-center justify-center shadow-inner shrink-0"
                  >
                    <IndianRupee className="w-4 h-4 text-sky-100" />
                  </span>
                  <span className="text-lg font-bold tracking-tight bg-gradient-to-r from-white via-sky-100 to-teal-200 bg-clip-text text-transparent whitespace-nowrap shrink-0">
                    LedgerGrid
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1 text-slate-200 hover:text-white hover:bg-white/15 rounded-md"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="px-4 py-3 border-b border-white/15 space-y-2">
                {isRunningOffline && offlineCompanyList.length > 1 ? (
                  <select
                    value={company.id}
                    onChange={(e) => {
                      handleSwitchCompany(e.target.value);
                      setMobileMenuOpen(false);
                    }}
                    className="w-full bg-white/12 text-white text-xs font-medium px-2.5 py-2 rounded-lg border border-white/20 focus:outline-none focus:ring-2 focus:ring-sky-400"
                  >
                    {offlineCompanyList.map((c) => (
                      <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                        {c.name} (Offline)
                      </option>
                    ))}
                  </select>
                ) : !isRunningOffline && memberships.length > 1 ? (
                  <select
                    value={company.id}
                    onChange={(e) => {
                      handleSwitchCompany(e.target.value);
                      setMobileMenuOpen(false);
                    }}
                    className="w-full bg-white/12 text-white text-xs font-medium px-2.5 py-2 rounded-lg border border-white/20 focus:outline-none focus:ring-2 focus:ring-sky-400"
                  >
                    {memberships.map((m) => (
                      <option key={m.companyId} value={m.companyId} className="bg-slate-900 text-white">
                        {m.companyName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded-lg bg-white/10 border border-white/15 px-3 py-2">
                    <div className="text-xs font-semibold text-white truncate">{company.name}</div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => openCompanyManager('add')}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-sky-100 bg-white/10 hover:bg-white/18 border border-white/15 rounded-md whitespace-nowrap"
                  >
                    <Plus className="w-3 h-3 shrink-0" />
                    Add Company
                  </button>
                  <button
                    type="button"
                    onClick={() => openCompanyManager('list')}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium text-sky-100 bg-white/10 hover:bg-white/18 border border-white/15 rounded-md whitespace-nowrap"
                  >
                    <Building2 className="w-3 h-3 shrink-0" />
                    Manage
                  </button>
                </div>
              </div>
              <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeNav === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveNav(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg text-left transition-colors ${
                        active
                          ? 'bg-gradient-to-r from-sky-500/90 via-blue-600/90 to-teal-500/90 border border-white/25 text-white shadow-md'
                          : 'text-slate-100/85 hover:text-white hover:bg-white/12'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="p-4 border-t border-white/15 bg-slate-950/20 backdrop-blur-md flex items-center justify-between">
                <span className="text-xs text-sky-100 truncate">
                  {user ? user.email : 'Offline Local Mode'}
                </span>
                <button
                  type="button"
                  onClick={handleExitWorkspace}
                  className="p-2 text-slate-200 hover:text-white hover:bg-white/15 rounded-md"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-56 xl:pl-60 print:pl-0">
        {/* Sticky Translucent Top Bar */}
        <header className="sticky top-0 z-20 backdrop-blur-xl bg-white/75 border-b border-white/60 shadow-2xs px-4 sm:px-5 py-3 flex items-center justify-between gap-4 sm:gap-6 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md bg-white/80"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-600 hidden sm:inline truncate">{company.name}</span>
              <span className="text-slate-400 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">{activeSectionMeta.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden md:inline text-xs text-slate-600 whitespace-nowrap">
              FY {company.financialYear}
              <span aria-hidden="true"> · </span>
              {company.stateName} ({company.stateCode})
            </span>
            <PWAInstallButton />
            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              onClick={() => setActiveNav('sales')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-lg hover:from-blue-700 hover:to-cyan-700 shadow-xs transition-all whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Sales Invoice
            </motion.button>
          </div>
        </header>

        <main className="flex-1 px-4 py-4 sm:px-5 sm:py-5 xl:px-6 xl:py-6 max-w-[1600px] w-full mx-auto min-w-0">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeNav}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              {activeNav === 'overview' && (
                <OverviewDashboard
                  company={company}
                  uid={effectiveUid}
                  items={items}
                  parties={parties}
                  vouchers={vouchers}
                  voucherLines={voucherLines}
                  terminals={terminals}
                  onNavigate={setActiveNav}
                />
              )}
              {activeNav === 'sales' && (
                <SalesModule
                  company={company}
                  uid={effectiveUid}
                  items={items}
                  parties={parties}
                  vouchers={vouchers}
                  voucherLines={voucherLines}
                />
              )}
              {activeNav === 'purchases' && (
                <PurchaseModule
                  company={company}
                  uid={effectiveUid}
                  items={items}
                  parties={parties}
                  vouchers={vouchers}
                  voucherLines={voucherLines}
                />
              )}
              {activeNav === 'payments' && (
                <PaymentReceiptModule
                  company={company}
                  uid={effectiveUid}
                  parties={parties}
                  vouchers={vouchers}
                />
              )}
              {activeNav === 'inventory' && (
                <InventoryModule
                  company={company}
                  uid={effectiveUid}
                  items={items}
                  voucherLines={voucherLines}
                />
              )}
              {activeNav === 'parties' && (
                <PartiesExpensesModule
                  company={company}
                  uid={effectiveUid}
                  parties={parties}
                  vouchers={vouchers}
                />
              )}
              {activeNav === 'reports' && (
                <FinancialReportsModule
                  company={company}
                  items={items}
                  parties={parties}
                  vouchers={vouchers}
                />
              )}
              {activeNav === 'gst' && (
                <GstFilingModule
                  company={company}
                  uid={effectiveUid}
                  vouchers={vouchers}
                  voucherLines={voucherLines}
                  gstFilings={gstFilings}
                />
              )}
              {activeNav === 'windows' && (
                <WindowsDeploymentModule
                  company={company}
                  user={user}
                  items={items}
                  parties={parties}
                  vouchers={vouchers}
                  voucherLines={voucherLines}
                  gstFilings={gstFilings}
                  terminals={terminals}
                  onSwitchToOfflineCompany={handleEnterOfflineCompany}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>

        <AppDetailsStrip />
      </div>
      <CompanyManagerModal
        open={companyModalOpen}
        initialTab={companyModalTab}
        onClose={() => setCompanyModalOpen(false)}
        isOfflineMode={isRunningOffline}
        user={user}
        activeCompany={company}
        memberships={memberships}
        onSwitchCompany={handleSwitchCompany}
        onCompanyAdded={handleCompanyAdded}
        onCompanyRemoved={handleCompanyRemoved}
      />
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <WorkspaceShell />
      </ErrorBoundary>
    </MotionConfig>
  );
}
