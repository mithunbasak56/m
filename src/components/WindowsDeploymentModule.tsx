import React, { useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Check,
  Copy,
  Download,
  HardDrive,
  KeyRound,
  Laptop,
  Save,
  Shield,
  Upload,
} from 'lucide-react';
import {
  Company,
  GstFiling,
  INDIAN_STATES,
  InventoryItem,
  JoinCode,
  Party,
  Terminal,
  Voucher,
  VoucherLine,
} from '../types';
import {
  createTerminalJoinCode,
  fetchCompanyJoinCodes,
  getSavedTerminalName,
  registerTerminalHeartbeat,
  setSavedTerminalName,
  toggleJoinCodeActive,
  updateCompanySettings,
} from '../services/firestoreService';
import {
  buildPortableCompanyBackupJson,
  importPortableBackupToOffline,
  isOfflineCompanyId,
} from '../services/offlineStore';
import { generateWindowsSetupKitZip } from '../utils/windowsSetupBuilder';
import { PWAInstallButton } from './PWAInstallButton';
import { formatDateTimeDMY } from '../utils/accounting';

interface WindowsDeploymentModuleProps {
  company: Company;
  user: User | null;
  items: InventoryItem[];
  parties: Party[];
  vouchers: Voucher[];
  voucherLines: VoucherLine[];
  gstFilings: GstFiling[];
  terminals: Terminal[];
  onSwitchToOfflineCompany: (companyId: string) => void;
}

export const WindowsDeploymentModule: React.FC<WindowsDeploymentModuleProps> = ({
  company,
  user,
  items,
  parties,
  vouchers,
  voucherLines,
  gstFilings,
  terminals,
  onSwitchToOfflineCompany,
}) => {
  const isOffline = isOfflineCompanyId(company.id);
  const isOwner = isOffline || (user ? company.ownerId === user.uid : false);
  const [terminalName, setTerminalName] = useState(getSavedTerminalName());
  const [joinCodes, setJoinCodes] = useState<JoinCode[]>([]);
  const [newCodeRole, setNewCodeRole] = useState<'operator' | 'accountant'>('operator');
  const [copiedId, setCopiedId] = useState('');
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [errorNotice, setErrorNotice] = useState('');
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  // Company Settings form
  const [compName, setCompName] = useState(company.name);
  const [gstin, setGstin] = useState(company.gstin || '');
  const [stateCode, setStateCode] = useState(company.stateCode);
  const [fy, setFy] = useState(company.financialYear);
  const [openingCash, setOpeningCash] = useState(String(company.openingCash));
  const [openingBank, setOpeningBank] = useState(String(company.openingBank));
  const [openingCapital, setOpeningCapital] = useState(String(company.openingCapital));
  const [address, setAddress] = useState(company.address || '');

  useEffect(() => {
    setCompName(company.name);
    setGstin(company.gstin || '');
    setStateCode(company.stateCode);
    setFy(company.financialYear);
    setOpeningCash(String(company.openingCash));
    setOpeningBank(String(company.openingBank));
    setOpeningCapital(String(company.openingCapital));
    setAddress(company.address || '');
  }, [company]);

  useEffect(() => {
    if (!isOwner || isOffline) return;
    fetchCompanyJoinCodes(company.id).then(setJoinCodes).catch(() => {});
  }, [company.id, isOwner, isOffline]);

  const handleSaveTerminalName = async () => {
    setBusy(true);
    try {
      setSavedTerminalName(terminalName);
      if (user || isOffline) {
        await registerTerminalHeartbeat(company.id, user as User, terminalName);
      }
      setSavedNotice('Terminal name updated.');
      setTimeout(() => setSavedNotice(''), 3000);
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateJoinCode = async () => {
    if (!isOwner || isOffline || !user) return;
    setBusy(true);
    try {
      const jc = await createTerminalJoinCode(company.id, user.uid, newCodeRole);
      setJoinCodes((prev) => [jc, ...prev]);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleCode = async (jc: JoinCode) => {
    if (isOffline) return;
    setBusy(true);
    try {
      await toggleJoinCodeActive(company.id, jc.id, !jc.active, jc.role);
      setJoinCodes((prev) =>
        prev.map((x) => (x.id === jc.id ? { ...x, active: !jc.active } : x)),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyKey = (keyStr: string, id: string) => {
    navigator.clipboard?.writeText(keyStr);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 2000);
  };

  const handleDownloadWindowsKit = async () => {
    setDownloadingZip(true);
    setErrorNotice('');
    try {
      const appUrl = window.location.origin;
      const { blob, bundledOfflineFiles } = await generateWindowsSetupKitZip(
        { company, items, parties, vouchers, voucherLines, gstFilings, terminals },
        appUrl,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'LedgerGrid-Windows-Setup-Kit.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setSavedNotice(
        bundledOfflineFiles > 0
          ? `Windows Setup Kit downloaded with ${bundledOfflineFiles} offline app files and company backup included.`
          : 'Windows Setup Kit downloaded (includes Install-Windows-App.bat, Build-Windows-Setup-Exe.bat, and company backup).',
      );
      setTimeout(() => setSavedNotice(''), 6000);
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleExportPortableBackup = () => {
    const json = buildPortableCompanyBackupJson({
      company,
      items,
      parties,
      vouchers,
      voucherLines,
      gstFilings,
      terminals,
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const safeName = company.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'company';
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.ledgergrid.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setSavedNotice('Portable company backup exported (.ledgergrid.json). Copy to another PC via USB to load offline.');
    setTimeout(() => setSavedNotice(''), 4000);
  };

  const handleImportPortableBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorNotice('');
    try {
      const text = await file.text();
      const imported = importPortableBackupToOffline(text);
      onSwitchToOfflineCompany(imported.id);
      setSavedNotice(`Imported offline company workspace: ${imported.name}`);
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : 'Invalid backup file.');
    } finally {
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const handleSaveCompanySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setBusy(true);
    try {
      const st = INDIAN_STATES.find((s) => s.code === stateCode) || INDIAN_STATES[0];
      await updateCompanySettings(company.id, {
        name: compName,
        gstin,
        stateCode: st.code,
        stateName: st.name,
        address,
        phone: company.phone || '',
        email: company.email || '',
        financialYear: fy,
        openingCash: Number(openingCash) || 0,
        openingBank: Number(openingBank) || 0,
        openingCapital: Number(openingCapital) || 0,
      });
      setSavedNotice('Company profile and opening balances saved.');
      setTimeout(() => setSavedNotice(''), 3000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {savedNotice && (
        <div className="p-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {savedNotice}
        </div>
      )}
      {errorNotice && (
        <div className="p-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-md">
          {errorNotice}
        </div>
      )}

      {/* Windows Offline Setup File Exporter */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-700">
              <Laptop className="w-4 h-4" />
              <span>Windows Offline &amp; Multi-Computer Setup Package</span>
            </div>
            <h2 className="text-lg font-bold text-slate-900">
              Install LedgerGrid on Multiple Windows Computers (Online or Offline)
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Download the Windows Setup Kit to install on any Windows 10/11 PC with{' '}
              <strong>zero extra software or Node.js required</strong>. Run{' '}
              <span className="font-mono text-xs">Build-Setup-Exe-No-Node.bat</span> to create a
              standalone <span className="font-mono text-xs">LedgerGrid-Setup.exe</span> using
              built-in Windows tools, or run{' '}
              <span className="font-mono text-xs">Install-Windows-App.bat</span> directly.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={handleDownloadWindowsKit}
              disabled={downloadingZip}
              className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-lg hover:from-blue-700 hover:to-cyan-700 shadow-xs transition-all whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <Download className="w-4 h-4" />
              {downloadingZip ? 'Packaging Setup Kit...' : 'Download Windows Setup Kit (.zip)'}
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-200/80 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-slate-900">01. Download Setup Kit (.zip)</div>
            <p className="text-slate-600 leading-relaxed">
              Click <strong>Download Windows Setup Kit (.zip)</strong> above — all offline app
              files and your company snapshot are automatically bundled inside.
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-slate-900">02. Extract ZIP on Any PC</div>
            <p className="text-slate-600 leading-relaxed">
              Right-click <span className="font-mono">LedgerGrid-Windows-Setup-Kit.zip</span> &rarr;{' '}
              <strong>Extract All</strong> (e.g. to <span className="font-mono">C:\LedgerGrid</span>).
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-slate-900">03. Create Setup.exe (No Node.js)</div>
            <p className="text-slate-600 leading-relaxed">
              Double-click <span className="font-mono">Build-Setup-Exe-No-Node.bat</span> — it uses
              Windows&apos; built-in .NET compiler to build a graphical{' '}
              <span className="font-mono">LedgerGrid-Setup.exe</span> in 2 seconds (or run{' '}
              <span className="font-mono">Install-Windows-App.bat</span> directly).
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-slate-900">04. Clean Upgrades &amp; Uninstall</div>
            <p className="text-slate-600 leading-relaxed">
              Re-running setup automatically detects any previous version, removes all old files,
              and installs the latest build cleanly. Uninstall anytime from Windows Apps &amp;
              Features, Start Menu, or <span className="font-mono">Uninstall-LedgerGrid.exe</span>.
            </p>
          </div>
        </div>
      </div>

      {/* Offline Mode Portable USB Backup & Restore */}
      <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex items-center gap-2 text-xs font-semibold text-teal-700">
            <HardDrive className="w-4 h-4" />
            <span>
              {isOffline
                ? 'Active Storage: Offline Mode (Saved Locally on This Computer)'
                : 'Offline Data Portability & USB Backup'}
            </span>
          </div>
          <h3 className="text-base font-bold text-slate-900">
            Export or Transfer Company Data Between Offline Windows PCs
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Export your entire ledger, inventory stock, parties, and GST filings as a portable{' '}
            <span className="font-mono">.ledgergrid.json</span> file to copy via USB drive onto
            another offline computer.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleExportPortableBackup}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export Backup (.ledgergrid.json)
          </button>
          <input
            ref={backupInputRef}
            type="file"
            accept=".json,.ledgergrid.json"
            onChange={handleImportPortableBackup}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => backupInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import Backup to Offline PC
          </button>
        </div>
      </div>

      {/* Connected Terminals + Pairing Keys */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Connected Windows Terminals */}
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Registered Computer Terminals ({terminals.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {isOffline
                  ? 'Offline local workstation terminal profile.'
                  : 'All cloud-connected terminals share the same real-time ledger.'}
              </p>
            </div>
          </div>

          <div className="p-6 border-b border-slate-200 bg-slate-50/70 flex items-end gap-3">
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                This Computer Terminal Name
              </label>
              <input
                type="text"
                value={terminalName}
                onChange={(e) => setTerminalName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveTerminalName}
              className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-md hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Update PC Name
            </button>
          </div>

          <div className="divide-y divide-slate-200">
            {terminals.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No terminals registered yet.</div>
            ) : (
              terminals.map((t) => {
                const dt =
                  t.lastSyncAt && typeof (t.lastSyncAt as { toDate?: () => Date }).toDate === 'function'
                    ? formatDateTimeDMY((t.lastSyncAt as { toDate: () => Date }).toDate())
                    : typeof t.lastSyncAt === 'string'
                      ? formatDateTimeDMY(t.lastSyncAt)
                      : 'Active';
                return (
                  <div key={t.id} className="px-6 py-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-slate-900">{t.name}</div>
                      <div className="text-xs text-slate-500">
                        {t.operatorName} · {t.platform}
                      </div>
                    </div>
                    <div className="text-xs font-mono text-slate-500">{dt}</div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Multi-PC Terminal Pairing Keys */}
        <div className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Multi-PC Cloud Terminal Pairing Keys
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Generate a Pairing Key to link additional online staff computers in real time.
            </p>
          </div>

          {isOffline ? (
            <div className="p-6 text-xs text-slate-600 space-y-2 leading-relaxed">
              <div className="flex items-center gap-2 font-semibold text-slate-900">
                <HardDrive className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Running in Offline Local PC Mode</span>
              </div>
              <p>
                Cloud Terminal Pairing Keys require Google Cloud Sync. To install and run on another
                computer completely offline, click <strong>Download Windows Setup Kit (.zip)</strong>{' '}
                above—it automatically bundles your company data backup inside the installer folder.
              </p>
            </div>
          ) : !isOwner ? (
            <div className="p-6 text-xs text-slate-600 flex items-center gap-2">
              <Shield className="w-4 h-4 text-slate-400" />
              <span>Only the Company Owner can generate or revoke Terminal Pairing Keys.</span>
            </div>
          ) : (
            <div className="p-6 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={newCodeRole}
                  onChange={(e) => setNewCodeRole(e.target.value as 'operator' | 'accountant')}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="operator">Billing / Stock Operator</option>
                  <option value="accountant">Accountant (Full Reports &amp; GST)</option>
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleGenerateJoinCode}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Generate Pairing Key
                </button>
              </div>

              <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                {joinCodes.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">
                    No pairing keys generated yet. Click &ldquo;Generate Pairing Key&rdquo; to
                    connect another computer.
                  </div>
                ) : (
                  joinCodes.map((jc) => {
                    const fullKey = `${company.id}:${jc.code}`;
                    return (
                      <div
                        key={jc.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <div className="text-xs font-mono font-semibold text-slate-900 break-all">
                            {fullKey}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 capitalize">
                            Role: {jc.role} · {jc.active ? 'Active' : 'Revoked'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopyKey(fullKey, jc.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                          >
                            {copiedId === jc.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy Key
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleCode(jc)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                          >
                            {jc.active ? 'Revoke' : 'Activate'}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Company Settings & Opening Balances */}
      <form
        onSubmit={handleSaveCompanySettings}
        className="bg-white/90 backdrop-blur-md border border-white/75 shadow-xs rounded-xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Company GST Registration &amp; Opening Balances
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {isOffline
                ? 'Saved locally on this Windows computer.'
                : 'Changes propagate automatically to all connected Windows computers.'}
            </p>
          </div>
          {isOwner && (
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Save Settings
            </button>
          )}
        </div>

        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">Company Name</label>
            <input
              type="text"
              disabled={!isOwner}
              value={compName}
              onChange={(e) => setCompName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN</label>
            <input
              type="text"
              disabled={!isOwner}
              maxLength={15}
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">State</label>
            <select
              disabled={!isOwner}
              value={stateCode}
              onChange={(e) => setStateCode(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-50"
            >
              {INDIAN_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} — {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Financial Year</label>
            <input
              type="text"
              disabled={!isOwner}
              value={fy}
              onChange={(e) => setFy(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Opening Cash (₹)</label>
            <input
              type="number"
              disabled={!isOwner}
              step="0.01"
              value={openingCash}
              onChange={(e) => setOpeningCash(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Opening Bank (₹)</label>
            <input
              type="number"
              disabled={!isOwner}
              step="0.01"
              value={openingBank}
              onChange={(e) => setOpeningBank(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Opening Capital (₹)
            </label>
            <input
              type="number"
              disabled={!isOwner}
              step="0.01"
              value={openingCapital}
              onChange={(e) => setOpeningCapital(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
            <input
              type="text"
              disabled={!isOwner}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md disabled:bg-slate-50"
            />
          </div>
        </div>
      </form>
    </div>
  );
};
