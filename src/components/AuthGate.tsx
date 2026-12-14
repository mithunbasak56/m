import React, { useEffect, useRef, useState } from 'react';
import { signInWithPopup, User } from 'firebase/auth';
import { motion } from 'motion/react';
import {
  Building2,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  KeyRound,
  Laptop,
  LogIn,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, googleProvider } from '../firebase';
import { INDIAN_STATES } from '../types';
import {
  createCompanyWorkspace,
  getSavedTerminalName,
  joinCompanyWithPairingKey,
  setSavedTerminalName,
} from '../services/firestoreService';
import {
  createOfflineCompanyWorkspace,
  getOfflineActiveCompanyId,
  importPortableBackupToOffline,
  listOfflineCompanies,
  setOfflineActiveCompanyId,
  setOfflineModeEnabled,
} from '../services/offlineStore';
import { AnimatedTabStrip } from './AnimatedPrimitives';
import { AmbientBackdrop } from './AmbientBackdrop';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthGateProps {
  user: User | null;
  authLoading: boolean;
  hasCompany: boolean;
  onCompanyReady: (companyId: string) => void;
  onEnterOfflineCompany: (companyId: string) => void;
}

const PREVIEW_BARS = [
  { label: 'Apr', h: 48 },
  { label: 'May', h: 62 },
  { label: 'Jun', h: 55 },
  { label: 'Jul', h: 74 },
  { label: 'Aug', h: 68 },
  { label: 'Sep', h: 88 },
  { label: 'Oct', h: 82 },
  { label: 'Nov', h: 94 },
];

export const AuthGate: React.FC<AuthGateProps> = ({
  user,
  authLoading,
  hasCompany,
  onCompanyReady,
  onEnterOfflineCompany,
}) => {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  const [offlineSetupView, setOfflineSetupView] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [unauthorizedHost, setUnauthorizedHost] = useState('');
  const [copiedHost, setCopiedHost] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [stateCode, setStateCode] = useState('27');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [financialYear, setFinancialYear] = useState('2026-27');
  const [openingCash, setOpeningCash] = useState('25000');
  const [openingBank, setOpeningBank] = useState('250000');
  const [terminalName, setTerminalName] = useState(getSavedTerminalName());
  const [pairingKey, setPairingKey] = useState('');

  const [bundledSnapshot, setBundledSnapshot] = useState<{ name: string; raw: string } | null>(
    null,
  );

  const existingOfflineCompanies = listOfflineCompanies();

  useEffect(() => {
    if (user || existingOfflineCompanies.length > 0) return;
    fetch('/company-backup.ledgergrid.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.text() : ''))
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw) as { schema?: string; company?: { name?: string } };
        if (parsed?.schema === 'ledgergrid-backup-v1' && parsed.company?.name) {
          setBundledSnapshot({ name: parsed.company.name, raw });
        }
      })
      .catch(() => {});
  }, [user, existingOfflineCompanies.length]);

  const handleLoadBundledSnapshot = () => {
    if (!bundledSnapshot) return;
    setErrorMsg('');
    try {
      const imported = importPortableBackupToOffline(bundledSnapshot.raw);
      onEnterOfflineCompany(imported.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load bundled company data.');
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setUnauthorizedHost('');
    setBusy(true);
    try {
      setOfflineModeEnabled(false);
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
      const msg = err instanceof Error ? err.message : '';
      if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
        const host = window.location.hostname || window.location.host;
        if (host === '127.0.0.1' && window.location.port === '41937') {
          try {
            const ctrl = new AbortController();
            const t = window.setTimeout(() => ctrl.abort(), 300);
            const r = await fetch('http://localhost:41937/__lg_version', { cache: 'no-store', signal: ctrl.signal });
            window.clearTimeout(t);
            if (r.ok) {
              window.location.replace('http://127.0.0.1:41937/?lg_export_to_localhost=1');
              return;
            }
          } catch {
            // Fall through to helpful UI guidance below
          }
        }
        setUnauthorizedHost(host);
        setErrorMsg(
          `Domain "${host}" is not authorized in Firebase Authentication yet.`,
        );
      } else {
        setErrorMsg(
          msg || 'Sign-in failed. If you are offline, choose Use Offline Mode below.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenOfflineMode = () => {
    setErrorMsg('');
    if (existingOfflineCompanies.length > 0) {
      const savedId = getOfflineActiveCompanyId();
      const targetCompany =
        existingOfflineCompanies.find((c) => c.id === savedId) || existingOfflineCompanies[0];
      setOfflineModeEnabled(true);
      setOfflineActiveCompanyId(targetCompany.id);
      onEnterOfflineCompany(targetCompany.id);
      return;
    }
    setOfflineSetupView(true);
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    try {
      const text = await file.text();
      const imported = importPortableBackupToOffline(text);
      onEnterOfflineCompany(imported.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to import backup file.');
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMsg('Please enter your business or company name.');
      return;
    }
    setErrorMsg('');
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === stateCode) || INDIAN_STATES[0];
      setSavedTerminalName(terminalName);

      if (offlineSetupView || !user) {
        const company = createOfflineCompanyWorkspace({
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
        onEnterOfflineCompany(company.id);
        return;
      }

      const company = await createCompanyWorkspace(user, {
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
      onCompanyReady(company.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create company workspace.');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!pairingKey.trim()) {
      setErrorMsg('Enter the Terminal Pairing Key from your primary computer.');
      return;
    }
    setErrorMsg('');
    setBusy(true);
    try {
      setSavedTerminalName(terminalName);
      const companyId = await joinCompanyWithPairingKey(user, pairingKey, terminalName);
      onCompanyReady(companyId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not connect using that pairing key.');
    } finally {
      setBusy(false);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-dvh relative flex items-center justify-center p-6">
        <AmbientBackdrop />
        <div className="w-full max-w-md bg-white/85 backdrop-blur-xl border border-white/70 rounded-xl p-8 space-y-4 shadow-sm">
          <div className="h-6 w-40 bg-slate-200 rounded animate-pulse" />
          <div className="h-4 w-64 bg-slate-100 rounded animate-pulse" />
          <div className="h-10 w-full bg-slate-100 rounded animate-pulse" />
        </div>
      </div>
    );
  }

  if (!user && !offlineSetupView) {
    return (
      <div className="min-h-dvh relative flex flex-col justify-between">
        <AmbientBackdrop />
        <header className="border-b border-white/60 bg-white/75 backdrop-blur-xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4 sm:gap-8 sticky top-0 z-20">
          <span className="text-lg font-bold tracking-tight bg-gradient-to-r from-slate-900 via-blue-800 to-cyan-700 bg-clip-text text-transparent whitespace-nowrap shrink-0">
            LedgerGrid
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-700 font-medium">
            <span className="whitespace-nowrap shrink-0">Sales &amp; Purchases</span>
            <span className="whitespace-nowrap shrink-0">Stock Control</span>
            <span className="whitespace-nowrap shrink-0">P&amp;L &amp; Balance Sheet</span>
            <span className="whitespace-nowrap shrink-0">GSTR-1 &amp; GSTR-3B</span>
          </nav>
          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              onClick={handleGoogleSignIn}
              disabled={busy}
              className="px-4 py-2 text-sm font-medium bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-lg hover:from-blue-700 hover:to-cyan-700 shadow-xs transition-all whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {busy ? 'Signing In...' : 'Sign In'}
            </motion.button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-4 sm:py-6">
          <div className="max-w-6xl w-full grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-7 flex flex-col justify-center space-y-4 sm:space-y-5"
            >
              <div className="text-xs font-semibold text-blue-700 tracking-wide">
                Windows Offline &amp; Multi-PC Accounting Suite
              </div>
              <h1 className="text-2xl sm:text-3xl xl:text-4xl font-bold text-slate-900 tracking-tight leading-[1.14]">
                Double-entry accounting, live stock, and GST filing on every computer — online or offline.
              </h1>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                Record GST sales invoices, supplier purchase bills, real-time inventory movements,
                automated Profit &amp; Loss, balanced Balance Sheets, and GSTR-1 / GSTR-3B returns
                with an installable Windows offline desktop setup package.
              </p>

              {/* Animated Visual Financial Preview Strip */}
              <div className="bg-white/85 backdrop-blur-xl border border-white/70 shadow-sm rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-900">
                    Real-Time Ledger &amp; Inventory Flow
                  </span>
                  <span className="font-mono text-slate-600">
                    Offline Ready · Multi-Terminal Sync
                  </span>
                </div>
                <div className="h-20 flex items-end gap-2.5 pt-1">
                  {PREVIEW_BARS.map((bar, i) => (
                    <div key={bar.label} className="flex-1 h-full flex flex-col justify-end items-center gap-1">
                      <motion.div
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{
                          duration: 0.45,
                          delay: 0.1 + i * 0.05,
                          ease: [0.16, 1, 0.3, 1],
                        }}
                        style={{ height: `${bar.h}%`, originY: 1 }}
                        className={`w-full rounded-t-sm ${
                          i === PREVIEW_BARS.length - 1
                            ? 'bg-gradient-to-t from-blue-600 to-cyan-500'
                            : i % 2 === 0
                              ? 'bg-sky-300/80'
                              : 'bg-teal-300/80'
                        }`}
                      />
                      <span className="text-[11px] font-mono text-slate-500">{bar.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-slate-900/10">
                <div>
                  <div className="text-sm font-semibold text-slate-900">Offline + Multi-PC</div>
                  <div className="text-xs text-slate-700 mt-1">
                    Works completely offline on local storage or syncs across PCs via cloud.
                  </div>
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900">Balanced Books</div>
                  <div className="text-xs text-slate-700 mt-1">
                    Automated COGS, P&amp;L, and mathematically balanced Balance Sheet.
                  </div>
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900">GST Ready</div>
                  <div className="text-xs text-slate-700 mt-1">
                    Auto CGST/SGST/IGST split, HSN summary, GSTR-1 &amp; GSTR-3B JSON.
                  </div>
                </div>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              className="lg:col-span-5 bg-white/88 backdrop-blur-xl border border-white/75 shadow-lg rounded-xl p-5 sm:p-6 flex flex-col justify-between space-y-5"
            >
              <div className="space-y-2">
                <h2 className="text-xl font-semibold text-slate-900">
                  Access Company Workspace
                </h2>
                <p className="text-sm text-slate-600">
                  Use Google Cloud Sync across multiple computers, or launch Offline Mode directly
                  on this Windows computer without internet.
                </p>
              </div>

              {errorMsg && (
                <div className="p-3.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg space-y-2.5">
                  <div className="font-medium">{errorMsg}</div>
                  {unauthorizedHost && (
                    <div className="space-y-2 pt-1 border-t border-red-200/80 text-[11px] text-red-700 leading-relaxed">
                      <p>
                        {unauthorizedHost === '127.0.0.1'
                          ? 'Your desktop launcher opened on 127.0.0.1 instead of localhost. Re-download and install the latest Windows Setup Kit (which switches to authorized localhost automatically), or add 127.0.0.1 to Firebase Authorized Domains:'
                          : 'Add this exact domain under Firebase Console → Authentication → Settings → Authorized domains:'}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="px-2 py-1 bg-white border border-red-200 rounded font-mono text-slate-900 select-all">
                          {unauthorizedHost}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(unauthorizedHost);
                            setCopiedHost(true);
                            setTimeout(() => setCopiedHost(false), 2000);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-red-200 rounded text-slate-700 hover:bg-slate-50 font-medium"
                        >
                          {copiedHost ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          {copiedHost ? 'Copied' : 'Copy Domain'}
                        </button>
                        <a
                          href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-red-200 rounded text-blue-700 hover:bg-blue-50 font-medium"
                        >
                          Open Firebase Settings
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-3">
                <motion.button
                  whileTap={{ scale: 0.98 }}
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={busy}
                  className="w-full flex items-center justify-center gap-2.5 px-5 py-3.5 text-sm font-semibold bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-lg hover:from-blue-700 hover:to-cyan-700 shadow-sm transition-all disabled:opacity-60"
                >
                  <LogIn className="w-4 h-4" />
                  {busy ? 'Connecting...' : 'Continue with Google (Cloud Sync)'}
                </motion.button>

                {bundledSnapshot && existingOfflineCompanies.length === 0 && (
                  <button
                    type="button"
                    onClick={handleLoadBundledSnapshot}
                    className="w-full flex items-center justify-center gap-2.5 px-5 py-3 text-sm font-semibold bg-teal-700 text-white rounded-lg hover:bg-teal-800 transition-colors"
                  >
                    <HardDrive className="w-4 h-4" />
                    Load Bundled Offline Company ({bundledSnapshot.name})
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleOpenOfflineMode}
                  className="w-full flex items-center justify-center gap-2.5 px-5 py-3 text-sm font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
                >
                  <HardDrive className="w-4 h-4" />
                  {existingOfflineCompanies.length > 1
                    ? `Open Offline Workspace (${existingOfflineCompanies.length} Companies)`
                    : existingOfflineCompanies.length === 1
                      ? `Open Offline Company (${existingOfflineCompanies[0].name})`
                      : 'Use Offline Mode (No Internet Required)'}
                </button>

                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,.ledgergrid.json"
                  onChange={handleImportBackupFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import Company Backup (.ledgergrid.json)
                </button>
              </div>

              <div className="pt-4 border-t border-slate-200/80 space-y-2.5 text-xs text-slate-600">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Works offline on this computer or synced across Windows PCs</span>
                </div>
                <div className="flex items-center gap-2">
                  <Laptop className="w-4 h-4 text-teal-600 shrink-0" />
                  <span>Downloadable Windows Setup Kit (.exe / .bat) inside workspace</span>
                </div>
              </div>
            </motion.div>
          </div>
        </main>

        <footer className="border-t border-white/60 bg-white/75 backdrop-blur-md px-4 sm:px-6 py-3 text-xs text-slate-600 flex items-center justify-between">
          <span>LedgerGrid Accounting &amp; Inventory</span>
          <span>Offline &amp; Multi-PC Windows Edition</span>
        </footer>
      </div>
    );
  }

  if (!hasCompany || offlineSetupView) {
    const isOfflineFlow = offlineSetupView || !user;
    return (
      <div className="min-h-dvh relative py-4 sm:py-6 px-4 sm:px-6 flex items-center justify-center">
        <AmbientBackdrop />
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
          className="max-w-2xl w-full max-h-[92dvh] overflow-y-auto bg-white/90 backdrop-blur-xl border border-white/75 shadow-lg rounded-xl"
        >
          <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                {isOfflineFlow ? 'Create Offline Company Workspace' : 'Setup Company Workspace'}
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                {isOfflineFlow
                  ? 'All accounting, inventory & GST data is saved locally on this computer'
                  : `Signed in as ${user?.displayName || user?.email}`}
              </p>
            </div>
            {isOfflineFlow ? (
              <button
                type="button"
                onClick={() => {
                  setOfflineSetupView(false);
                  setErrorMsg('');
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Back to Sign-In
              </button>
            ) : (
              <AnimatedTabStrip
                layoutGroup="auth-setup-mode"
                activeId={mode}
                onChange={(id) => {
                  setMode(id);
                  setErrorMsg('');
                }}
                tabs={[
                  { id: 'create', label: 'Create New Company' },
                  { id: 'join', label: 'Join Existing Company' },
                ]}
              />
            )}
          </div>

          {errorMsg && (
            <div className="mx-6 mt-5 p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {errorMsg}
            </div>
          )}

          {isOfflineFlow || mode === 'create' ? (
            <form onSubmit={handleCreateCompany} className="p-6 space-y-5">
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
                    placeholder="e.g. Apex Enterprises Pvt. Ltd."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    GSTIN (15-char, optional)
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
                    This Computer Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={terminalName}
                    onChange={(e) => setTerminalName(e.target.value)}
                    placeholder="Billing-Counter-PC1"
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

              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-200">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors disabled:opacity-60"
                >
                  <Building2 className="w-4 h-4" />
                  {busy
                    ? 'Creating Ledger...'
                    : isOfflineFlow
                      ? 'Start Offline Workspace'
                      : 'Initialize Company Workspace'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleJoinCompany} className="p-6 space-y-5">
              <p className="text-sm text-slate-600">
                Connecting a second or third Windows computer? Paste the Terminal Pairing Key
                generated on your primary computer (Windows Setup &amp; PCs tab).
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
                  placeholder="Warehouse-PC-2"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end border-t border-slate-200">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors disabled:opacity-60"
                >
                  <KeyRound className="w-4 h-4" />
                  {busy ? 'Connecting PC...' : 'Connect Computer to Company'}
                </button>
              </div>
            </form>
          )}
        </motion.div>
      </div>
    );
  }

  return null;
};
