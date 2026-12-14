import React, { useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Building2,
  Check,
  KeyRound,
  LogOut,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Company, INDIAN_STATES, UserMembership } from '../types';
import {
  createCompanyWorkspace,
  deleteCloudCompanyWorkspace,
  getSavedTerminalName,
  joinCompanyWithPairingKey,
  leaveCompanyWorkspace,
  setSavedTerminalName,
} from '../services/firestoreService';
import {
  createOfflineCompanyWorkspace,
  deleteOfflineCompanyWorkspace,
  importPortableBackupToOffline,
  listOfflineCompanies,
} from '../services/offlineStore';
import { AnimatedTabStrip } from './AnimatedPrimitives';

export type CompanyManagerTab = 'list' | 'add' | 'join';

interface CompanyManagerModalProps {
  open: boolean;
  initialTab?: CompanyManagerTab;
  onClose: () => void;
  isOfflineMode: boolean;
  user: User | null;
  activeCompany: Company;
  memberships: UserMembership[];
  onSwitchCompany: (companyId: string) => Promise<void>;
  onCompanyAdded: (companyId: string, isOffline: boolean) => Promise<void>;
  onCompanyRemoved: (deletedCompanyId: string, nextCompanyId: string | null, isOffline: boolean) => Promise<void>;
}

export const CompanyManagerModal: React.FC<CompanyManagerModalProps> = ({
  open,
  initialTab = 'list',
  onClose,
  isOfflineMode,
  user,
  activeCompany,
  memberships,
  onSwitchCompany,
  onCompanyAdded,
  onCompanyRemoved,
}) => {
  const [tab, setTab] = useState<CompanyManagerTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // Add company form state
  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState('27');
  const [financialYear, setFinancialYear] = useState('2026-27');
  const [openingCash, setOpeningCash] = useState('25000');
  const [openingBank, setOpeningBank] = useState('250000');
  const [terminalName, setTerminalName] = useState(getSavedTerminalName());
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');

  // Join company form state
  const [pairingKey, setPairingKey] = useState('');

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setErrorMsg('');
      setSuccessMsg('');
      setConfirmDeleteId(null);
      setDeletingId(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !deletingId) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, busy, deletingId, onClose]);

  const offlineCompanies = isOfflineMode ? listOfflineCompanies() : [];

  const resetAddForm = () => {
    setName('');
    setGstin('');
    setStateCode('27');
    setFinancialYear('2026-27');
    setOpeningCash('25000');
    setOpeningBank('250000');
    setPhone('');
    setEmail('');
    setAddress('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMsg('Please enter a company name.');
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === stateCode) || INDIAN_STATES[0];
      setSavedTerminalName(terminalName);

      if (isOfflineMode || !user) {
        const created = createOfflineCompanyWorkspace({
          name,
          gstin,
          stateCode: st.code,
          stateName: st.name,
          address,
          phone,
          email: email || 'accounts@local-company.in',
          financialYear,
          openingCash: Number(openingCash) || 0,
          openingBank: Number(openingBank) || 0,
          terminalName,
        });
        resetAddForm();
        await onCompanyAdded(created.id, true);
        onClose();
        return;
      }

      const created = await createCompanyWorkspace(user, {
        name,
        gstin,
        stateCode: st.code,
        stateName: st.name,
        address,
        phone,
        email: email || user.email || '',
        financialYear,
        openingCash: Number(openingCash) || 0,
        openingBank: Number(openingBank) || 0,
        terminalName,
      });
      resetAddForm();
      await onCompanyAdded(created.id, false);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create company workspace.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!pairingKey.trim()) {
      setErrorMsg('Please enter the Terminal Pairing Key.');
      return;
    }
    setErrorMsg('');
    setSuccessMsg('');
    setBusy(true);
    try {
      setSavedTerminalName(terminalName);
      const joinedId = await joinCompanyWithPairingKey(user, pairingKey, terminalName);
      setPairingKey('');
      await onCompanyAdded(joinedId, false);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not join company.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportOfflineBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    setBusy(true);
    try {
      const text = await file.text();
      const imported = importPortableBackupToOffline(text);
      await onCompanyAdded(imported.id, true);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to import backup file.');
    } finally {
      setBusy(false);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleDeleteOffline = async (companyId: string) => {
    setErrorMsg('');
    setDeletingId(companyId);
    try {
      const { nextActiveCompanyId } = deleteOfflineCompanyWorkspace(companyId);
      setConfirmDeleteId(null);
      await onCompanyRemoved(companyId, nextActiveCompanyId, true);
      if (!nextActiveCompanyId) {
        onClose();
      } else {
        setSuccessMsg('Company deleted from local offline storage.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete local company.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteCloud = async (membership: UserMembership) => {
    if (!user) return;
    setErrorMsg('');
    setDeletingId(membership.companyId);
    try {
      const remaining = memberships.filter((m) => m.companyId !== membership.companyId);
      const nextActiveCompanyId =
        activeCompany.id === membership.companyId
          ? remaining[0]?.companyId || null
          : activeCompany.id;

      if (membership.role === 'owner') {
        await deleteCloudCompanyWorkspace(user.uid, membership.companyId, nextActiveCompanyId);
      } else {
        await leaveCompanyWorkspace(user.uid, membership.companyId, nextActiveCompanyId);
      }

      setConfirmDeleteId(null);
      await onCompanyRemoved(membership.companyId, nextActiveCompanyId, false);
      if (!nextActiveCompanyId) {
        onClose();
      } else {
        setSuccessMsg(
          membership.role === 'owner'
            ? `"${membership.companyName}" and all its records were permanently deleted.`
            : `Removed "${membership.companyName}" from your account.`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete company.');
    } finally {
      setDeletingId(null);
    }
  };

  const tabs: { id: CompanyManagerTab; label: string }[] = isOfflineMode
    ? [
        { id: 'list', label: `Companies (${offlineCompanies.length})` },
        { id: 'add', label: 'Add New Company' },
      ]
    : [
        { id: 'list', label: `Companies (${memberships.length})` },
        { id: 'add', label: 'Add New Company' },
        { id: 'join', label: 'Join via Key' },
      ];

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 no-print">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm"
            onClick={() => {
              if (!busy && !deletingId) onClose();
            }}
          />

          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="company-manager-title"
            className="relative z-10 w-full max-w-3xl max-h-[90dvh] flex flex-col bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
              <div>
                <h2 id="company-manager-title" className="text-lg font-bold text-slate-900">
                  Manage Companies
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isOfflineMode
                    ? 'Switch between local offline businesses, add new companies, or permanently delete a company.'
                    : 'Switch between cloud-synced companies, add new workspaces, or permanently delete owned companies.'}
                </p>
              </div>
              <button
                type="button"
                disabled={busy || Boolean(deletingId)}
                onClick={onClose}
                className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-50"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
              <AnimatedTabStrip
                layoutGroup="company-manager-tabs"
                activeId={tab}
                onChange={(nextTab) => {
                  setTab(nextTab);
                  setErrorMsg('');
                  setSuccessMsg('');
                }}
                tabs={tabs}
              />

              {isOfflineMode && (
                <>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,.ledgergrid.json"
                    onChange={handleImportOfflineBackup}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={busy || Boolean(deletingId)}
                    onClick={() => importInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Import Backup
                  </button>
                </>
              )}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg">
                  {errorMsg}
                </div>
              )}

              {successMsg && (
                <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
                  {successMsg}
                </div>
              )}

              {tab === 'list' && (
                <div className="space-y-3">
                  {isOfflineMode ? (
                    offlineCompanies.length === 0 ? (
                      <div className="py-10 text-center space-y-3">
                        <p className="text-sm text-slate-600">No offline companies stored on this PC.</p>
                        <button
                          type="button"
                          onClick={() => setTab('add')}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Create First Company
                        </button>
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                        {offlineCompanies.map((c) => {
                          const isActive = c.id === activeCompany.id;
                          const isConfirming = confirmDeleteId === c.id;
                          const isDeleting = deletingId === c.id;
                          return (
                            <div
                              key={c.id}
                              className={`p-4 transition-colors ${isActive ? 'bg-blue-50/45' : 'bg-white hover:bg-slate-50/70'}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-semibold text-slate-900 truncate">
                                      {c.name}
                                    </span>
                                    {isActive && (
                                      <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700">
                                        <Check className="w-3.5 h-3.5" />
                                        Active
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                                    <span className="font-mono">{c.gstin || 'No GSTIN'}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>FY {c.financialYear}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {c.stateName} ({c.stateCode})
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  {!isActive && (
                                    <button
                                      type="button"
                                      disabled={Boolean(deletingId)}
                                      onClick={async () => {
                                        await onSwitchCompany(c.id);
                                        onClose();
                                      }}
                                      className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors whitespace-nowrap"
                                    >
                                      Switch
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={Boolean(deletingId)}
                                    onClick={() =>
                                      setConfirmDeleteId(isConfirming ? null : c.id)
                                    }
                                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap disabled:opacity-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    Delete
                                  </button>
                                </div>
                              </div>

                              {isConfirming && (
                                <div className="mt-3 pt-3 border-t border-red-200 flex flex-wrap items-center justify-between gap-3 bg-red-50/70 -mx-4 -mb-4 px-4 py-3">
                                  <div className="flex items-start gap-2 text-xs text-red-800">
                                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                                    <span>
                                      Permanently delete <strong>{c.name}</strong> and all its
                                      invoices, stock items, parties, and GST records?
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isDeleting}
                                      onClick={() => handleDeleteOffline(c.id)}
                                      className="px-3 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-60"
                                    >
                                      {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )
                  ) : memberships.length === 0 ? (
                    <div className="py-10 text-center space-y-3">
                      <p className="text-sm text-slate-600">No companies linked to this account.</p>
                      <button
                        type="button"
                        onClick={() => setTab('add')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Create Company
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                      {memberships.map((m) => {
                        const isActive = m.companyId === activeCompany.id;
                        const isOwner = m.role === 'owner';
                        const isConfirming = confirmDeleteId === m.companyId;
                        const isDeleting = deletingId === m.companyId;
                        return (
                          <div
                            key={m.companyId}
                            className={`p-4 transition-colors ${isActive ? 'bg-blue-50/45' : 'bg-white hover:bg-slate-50/70'}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-semibold text-slate-900 truncate">
                                    {isActive ? activeCompany.name : m.companyName}
                                  </span>
                                  {isActive && (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700">
                                      <Check className="w-3.5 h-3.5" />
                                      Active
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                                  <span className="capitalize">{m.role}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono">{m.companyId}</span>
                                  {isActive && activeCompany.gstin && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono">{activeCompany.gstin}</span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {!isActive && (
                                  <button
                                    type="button"
                                    disabled={Boolean(deletingId)}
                                    onClick={async () => {
                                      await onSwitchCompany(m.companyId);
                                      onClose();
                                    }}
                                    className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors whitespace-nowrap"
                                  >
                                    Switch
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={Boolean(deletingId)}
                                  onClick={() =>
                                    setConfirmDeleteId(isConfirming ? null : m.companyId)
                                  }
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap disabled:opacity-50"
                                >
                                  {isOwner ? (
                                    <>
                                      <Trash2 className="w-3.5 h-3.5" />
                                      Delete
                                    </>
                                  ) : (
                                    <>
                                      <LogOut className="w-3.5 h-3.5" />
                                      Leave
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>

                            {isConfirming && (
                              <div className="mt-3 pt-3 border-t border-red-200 flex flex-wrap items-center justify-between gap-3 bg-red-50/70 -mx-4 -mb-4 px-4 py-3">
                                <div className="flex items-start gap-2 text-xs text-red-800 max-w-lg">
                                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                                  <span>
                                    {isOwner ? (
                                      <>
                                        Permanently delete <strong>{m.companyName}</strong> and
                                        all cloud vouchers, stock items, parties, and GST records?
                                        This cannot be undone.
                                      </>
                                    ) : (
                                      <>
                                        Disconnect your account from <strong>{m.companyName}</strong>?
                                        You will need a new pairing key to rejoin later.
                                      </>
                                    )}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => handleDeleteCloud(m)}
                                    className="px-3 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-60"
                                  >
                                    {isDeleting
                                      ? isOwner
                                        ? 'Deleting...'
                                        : 'Leaving...'
                                      : isOwner
                                        ? 'Confirm Permanent Delete'
                                        : 'Confirm Leave'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="pt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setTab('add')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Another Company
                    </button>
                  </div>
                </div>
              )}

              {tab === 'add' && (
                <form onSubmit={handleCreate} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Legal / Trade Company Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Horizon Logistics LLP"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        GSTIN (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={15}
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        placeholder="27AABCA1234D1Z5"
                        className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Registered State (Place of Supply) *
                      </label>
                      <select
                        value={stateCode}
                        onChange={(e) => setStateCode(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {INDIAN_STATES.map((s) => (
                          <option key={s.code} value={s.code}>
                            {s.code} — {s.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Financial Year *
                      </label>
                      <input
                        type="text"
                        required
                        value={financialYear}
                        onChange={(e) => setFinancialYear(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Terminal / PC Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={terminalName}
                        onChange={(e) => setTerminalName(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Opening Cash in Hand (₹)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={openingCash}
                        onChange={(e) => setOpeningCash(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Opening Bank Balance (₹)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={openingBank}
                        onChange={(e) => setOpeningBank(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                      <input
                        type="text"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 98000 00000"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Business Email
                      </label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={user?.email || 'accounts@company.com'}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Registered Address
                      </label>
                      <input
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="Street, Industrial Area, City, PIN"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setTab('list')}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors disabled:opacity-60"
                    >
                      <Building2 className="w-3.5 h-3.5" />
                      {busy ? 'Creating Company...' : 'Create & Switch to Company'}
                    </button>
                  </div>
                </form>
              )}

              {tab === 'join' && !isOfflineMode && (
                <form onSubmit={handleJoin} className="space-y-4">
                  <p className="text-xs text-slate-600">
                    Link an additional cloud-synced company using a Terminal Pairing Key generated
                    by that company&apos;s owner.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Terminal Pairing Key *
                    </label>
                    <input
                      type="text"
                      required
                      value={pairingKey}
                      onChange={(e) => setPairingKey(e.target.value)}
                      placeholder="CMP_xxxxxxx_xxxx:LGXXXXXX"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      This Computer Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={terminalName}
                      onChange={(e) => setTerminalName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setTab('list')}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors disabled:opacity-60"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {busy ? 'Joining Company...' : 'Join Company'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
