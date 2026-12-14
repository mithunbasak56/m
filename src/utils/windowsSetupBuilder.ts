import JSZip from 'jszip';
import { OfflineCompanyBundle, buildPortableCompanyBackupJson } from '../services/offlineStore';
import { buildRupeePngBytes, buildWindowsRupeeIco } from './rupeeIcon';

export interface WindowsSetupKitResult {
  blob: Blob;
  bundledOfflineFiles: number;
}

const MIME_MAP_CODE = `
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
`;

async function fetchOfflineManifest(): Promise<{ basePrefix: string; files: string[] } | null> {
  const candidates = [
    { manifestUrl: '/offline-manifest.json', basePrefix: '' },
    { manifestUrl: '/__offline_bundle/offline-manifest.json', basePrefix: '/__offline_bundle' },
  ];
  for (const cand of candidates) {
    try {
      const res = await fetch(cand.manifestUrl, { cache: 'no-store' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) continue;
      const data = (await res.json()) as { files?: string[] };
      if (Array.isArray(data.files) && data.files.length > 0) {
        return { basePrefix: cand.basePrefix, files: data.files };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function collectOfflineAppAssets(zip: JSZip, payloadAppFolder: JSZip | null): Promise<number> {
  const appFolder = zip.folder('app');
  if (!appFolder) return 0;

  const writeBoth = (relPath: string, data: ArrayBuffer) => {
    appFolder.file(relPath, data);
    payloadAppFolder?.file(relPath, data);
  };

  let count = 0;
  const manifest = await fetchOfflineManifest();
  if (manifest) {
    await Promise.all(
      manifest.files.map(async (relPath) => {
        try {
          const url = `${manifest.basePrefix}/${relPath}`;
          const r = await fetch(url, { cache: 'no-store' });
          if (r.ok) {
            const buf = await r.arrayBuffer();
            writeBoth(relPath, buf);
            count += 1;
          }
        } catch {
          // skip individual asset fetch error
        }
      }),
    );
    return count;
  }

  // Fallback: include public icons if manifest unavailable
  for (const asset of ['icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'apple-touch-icon.png']) {
    try {
      const r = await fetch(`/${asset}`);
      if (r.ok) {
        writeBoth(asset, await r.arrayBuffer());
      }
    } catch {
      // ignore
    }
  }
  return count;
}

export async function generateWindowsSetupKitZip(
  bundle: OfflineCompanyBundle,
  appUrl: string,
): Promise<WindowsSetupKitResult> {
  const zip = new JSZip();
  const payloadZip = new JSZip();
  const safeName = bundle.company.name.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'LedgerGrid';
  const now = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const timeStamp = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const appVersion = `1.0.${dateStamp}.${timeStamp.slice(0, 4)}`;
  const buildId = `${dateStamp}-${timeStamp}-${Math.random().toString(36).slice(2, 6)}`;
  const versionJson = JSON.stringify(
    {
      appVersion,
      buildId,
      builtAt: now.toISOString(),
      companyName: safeName,
    },
    null,
    2,
  );
  const bundledOfflineFiles = await collectOfflineAppAssets(zip, payloadZip.folder('app'));
  const rupeeIco = buildWindowsRupeeIco();
  const rupeePng = await buildRupeePngBytes(512);
  if (rupeePng && rupeePng.length > 0) {
    zip.folder('app')?.file('pwa-512x512.png', rupeePng);
    payloadZip.folder('app')?.file('pwa-512x512.png', rupeePng);
  }

  // 1. Electron main.js desktop shell with embedded offline HTTP server
  const mainJs = `const { app, BrowserWindow, Menu, shell, screen } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const CLOUD_URL = '${appUrl}';
const APP_DIR = path.join(__dirname, 'app');
const PREFERRED_PORT = 41937;
${MIME_MAP_CODE}
let localServer = null;
let localServerUrl = '';

function startLocalOfflineServer() {
  return new Promise((resolve) => {
    const indexFile = path.join(APP_DIR, 'index.html');
    if (!fs.existsSync(indexFile)) {
      resolve('');
      return;
    }

    localServer = http.createServer((req, res) => {
      const reqUrl = (req.url || '/').split('?')[0];
      let relPath = decodeURIComponent(reqUrl).replace(/^\\/+/, '');
      if (!relPath) relPath = 'index.html';

      let target = path.resolve(APP_DIR, relPath);
      if (!target.startsWith(APP_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        // SPA history fallback to index.html
        target = indexFile;
      }

      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(target).pipe(res);
    });

    localServer.on('error', () => {
      // Fallback to random available ephemeral port if 41937 is busy
      localServer.listen(0, '127.0.0.1', () => {
        const addr = localServer.address();
        resolve('http://127.0.0.1:' + addr.port);
      });
    });

    localServer.listen(PREFERRED_PORT, '127.0.0.1', () => {
      resolve('http://localhost:' + PREFERRED_PORT);
    });
  });
}

async function createWindow() {
  try {
    const { session } = require('electron');
    await session.defaultSession.clearCache();
  } catch {}
  localServerUrl = await startLocalOfflineServer();
  const startUrl = localServerUrl ? localServerUrl + '/?v=${buildId}' : CLOUD_URL;
  const workArea = screen.getPrimaryDisplay().workAreaSize;

  const win = new BrowserWindow({
    width: Math.min(1366, workArea.width),
    height: Math.min(820, workArea.height),
    minWidth: Math.min(900, workArea.width),
    minHeight: Math.min(580, workArea.height),
    center: true,
    title: '${safeName} — LedgerGrid Accounting & Inventory',
    icon: fs.existsSync(path.join(__dirname, 'ledgergrid.ico'))
      ? path.join(__dirname, 'ledgergrid.ico')
      : fs.existsSync(path.join(APP_DIR, 'pwa-512x512.png'))
        ? path.join(APP_DIR, 'pwa-512x512.png')
        : undefined,
    autoHideMenuBar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  win.maximize();
  win.loadURL(startUrl);

  win.webContents.on('did-fail-load', () => {
    if (localServerUrl && win.webContents.getURL() !== localServerUrl) {
      win.loadURL(localServerUrl);
    }
  });

  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Launch Offline / Local Mode',
          enabled: Boolean(localServerUrl),
          click: () => {
            if (localServerUrl) win.loadURL(localServerUrl);
          },
        },
        {
          label: 'Connect Cloud Workspace',
          click: () => win.loadURL(CLOUD_URL),
        },
        { type: 'separator' },
        {
          label: 'Print Invoice / Statement',
          accelerator: 'CmdOrCtrl+P',
          click: () => win.webContents.print({ silent: false, printBackground: true }),
        },
        {
          label: 'Reload Ledger',
          accelerator: 'CmdOrCtrl+R',
          click: () => win.reload(),
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit LedgerGrid' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://accounts.google.com') || url.includes('firebaseapp.com')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (localServer) {
    try { localServer.close(); } catch {}
  }
  if (process.platform !== 'darwin') app.quit();
});
`;

  // 2. package.json for Electron + NSIS Windows Setup (.exe)
  const pkgJson = JSON.stringify(
    {
      name: 'ledgergrid-windows',
      version: '1.0.0',
      description: `${safeName} — LedgerGrid Windows Offline & Cloud Accounting Suite`,
      main: 'main.js',
      scripts: {
        start: 'electron .',
        'build:win': 'electron-builder --win nsis',
      },
      build: {
        appId: 'com.ledgergrid.accounting.desktop',
        productName: 'LedgerGrid',
        files: ['main.js', 'ledgergrid.ico', 'version.json', 'app/**/*', 'company-backup.ledgergrid.json'],
        win: {
          icon: 'ledgergrid.ico',
          target: [
            {
              target: 'nsis',
              arch: ['x64', 'ia32'],
            },
          ],
        },
        nsis: {
          oneClick: false,
          allowToChangeInstallationDirectory: true,
          createDesktopShortcut: true,
          createStartMenuShortcut: true,
          shortcutName: 'LedgerGrid Accounting',
          installerIcon: 'ledgergrid.ico',
          uninstallerIcon: 'ledgergrid.ico',
        },
      },
      devDependencies: {
        electron: '^33.2.0',
        'electron-builder': '^25.1.8',
      },
    },
    null,
    2,
  );

  // 3. Inno Setup Script (.iss) for standard Windows Setup Wizard
  const innoScript = `; LedgerGrid Multi-PC Offline Windows Installer Script (Inno Setup 6+)
#define MyAppName "LedgerGrid Accounting & Inventory"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "${safeName}"
#define MyAppURL "${appUrl}"
#define MyAppExeName "LedgerGrid.exe"

[Setup]
AppId={{8F4C9E21-7D3A-4B61-A5E8-1D2C3F9B4E10}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
DefaultDirName={autopf}\\LedgerGrid
DefaultGroupName=LedgerGrid Accounting
AllowNoIcons=yes
OutputDir=dist-installer
OutputBaseFilename=LedgerGrid-Setup-1.0.0
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
SetupIconFile=ledgergrid.ico

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\\win-unpacked\\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\\LedgerGrid Accounting"; Filename: "{app}\\{#MyAppExeName}"; IconFilename: "{app}\\ledgergrid.ico"
Name: "{autodesktop}\\LedgerGrid Accounting"; Filename: "{app}\\{#MyAppExeName}"; IconFilename: "{app}\\ledgergrid.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\\{#MyAppExeName}"; Description: "{cm:LaunchProgram,LedgerGrid Accounting}"; Flags: nowait postinstall skipifsilent
`;

  // 4. Native C# 5.0 Instant Launcher + Splash Screen + Multi-Threaded Offline HTTP Host
  const hostCs = `using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace LedgerGridHost
{
    public class SplashForm : Form
    {
        private Label lblStatus;
        private System.Windows.Forms.Timer timer;
        private int elapsedMs;
        private int servedAtMs = -1;

        public SplashForm()
        {
            this.Text = "LedgerGrid";
            this.ClientSize = new Size(420, 200);
            this.FormBorderStyle = FormBorderStyle.None;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.ShowInTaskbar = false;
            this.TopMost = true;
            this.BackColor = Color.FromArgb(15, 23, 42);
            this.DoubleBuffered = true;
            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Panel accentBar = new Panel();
            accentBar.Dock = DockStyle.Top;
            accentBar.Height = 4;
            accentBar.BackColor = Color.FromArgb(14, 165, 233);
            this.Controls.Add(accentBar);

            Label lblBrand = new Label();
            lblBrand.Text = "LedgerGrid";
            lblBrand.ForeColor = Color.White;
            lblBrand.Font = new Font("Segoe UI", 18F, FontStyle.Bold);
            lblBrand.AutoSize = true;
            lblBrand.Location = new Point(86, 26);
            this.Controls.Add(lblBrand);

            Label lblSub = new Label();
            lblSub.Text = "Accounting, Inventory & GST Suite";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(88, 60);
            this.Controls.Add(lblSub);

            lblStatus = new Label();
            lblStatus.Text = "Starting offline workspace...";
            lblStatus.ForeColor = Color.FromArgb(56, 189, 248);
            lblStatus.Font = new Font("Segoe UI", 9F, FontStyle.Regular);
            lblStatus.AutoSize = true;
            lblStatus.Location = new Point(30, 106);
            this.Controls.Add(lblStatus);

            ProgressBar bar = new ProgressBar();
            bar.Style = ProgressBarStyle.Marquee;
            bar.MarqueeAnimationSpeed = 24;
            bar.Location = new Point(30, 134);
            bar.Size = new Size(360, 14);
            this.Controls.Add(bar);

            Label lblHint = new Label();
            lblHint.Text = "Preparing local server & ledger cache...";
            lblHint.ForeColor = Color.FromArgb(100, 116, 139);
            lblHint.Font = new Font("Segoe UI", 8.25F, FontStyle.Regular);
            lblHint.AutoSize = true;
            lblHint.Location = new Point(30, 160);
            this.Controls.Add(lblHint);

            timer = new System.Windows.Forms.Timer();
            timer.Interval = 40;
            timer.Tick += new EventHandler(OnTick);
            timer.Start();
        }

        private static GraphicsPath CreateRoundRect(RectangleF r, float radius)
        {
            float d = radius * 2F;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;

            RectangleF badgeRect = new RectangleF(28F, 28F, 46F, 46F);
            using (GraphicsPath gp = CreateRoundRect(badgeRect, 10F))
            using (LinearGradientBrush bg = new LinearGradientBrush(
                badgeRect,
                Color.FromArgb(29, 78, 216),
                Color.FromArgb(13, 148, 136),
                45F))
            using (Pen borderPen = new Pen(Color.FromArgb(95, 224, 242, 254), 1.4F))
            {
                e.Graphics.FillPath(bg, gp);
                e.Graphics.DrawPath(borderPen, gp);
            }

            float u = 46F / 100F;
            float ox = 28F;
            float oy = 28F;
            using (Pen rupeePen = new Pen(Color.White, 3.8F))
            {
                rupeePen.StartCap = LineCap.Round;
                rupeePen.EndCap = LineCap.Round;
                rupeePen.LineJoin = LineJoin.Round;
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 25.5F * u, ox + 72F * u, oy + 25.5F * u);
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 41.5F * u, ox + 72F * u, oy + 41.5F * u);
                using (GraphicsPath rp = new GraphicsPath())
                {
                    rp.AddLine(ox + 40F * u, oy + 25.5F * u, ox + 47F * u, oy + 25.5F * u);
                    rp.AddBezier(
                        ox + 47F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 56F * u,
                        ox + 45F * u, oy + 56F * u
                    );
                    rp.AddLine(ox + 45F * u, oy + 56F * u, ox + 31F * u, oy + 56F * u);
                    rp.AddLine(ox + 31F * u, oy + 56F * u, ox + 63F * u, oy + 78F * u);
                    e.Graphics.DrawPath(rupeePen, rp);
                }
            }

            ControlPaint.DrawBorder(
                e.Graphics,
                this.ClientRectangle,
                Color.FromArgb(51, 65, 85),
                ButtonBorderStyle.Solid
            );
        }

        private void OnTick(object sender, EventArgs e)
        {
            elapsedMs += 40;

            if (Program.RequestServed)
            {
                if (servedAtMs < 0)
                {
                    servedAtMs = elapsedMs;
                    lblStatus.Text = "Opening application window...";
                }
                else if (elapsedMs - servedAtMs >= 450)
                {
                    CloseSafely();
                    return;
                }
            }
            else if (Program.ForceCloseSplash && elapsedMs >= 950)
            {
                CloseSafely();
                return;
            }

            if (elapsedMs >= 5000)
            {
                CloseSafely();
            }
        }

        private void CloseSafely()
        {
            timer.Stop();
            this.Close();
        }
    }

    static class Program
    {
        private const int Port = 41937;
        private const string CloudUrl = "${appUrl}";
        private const string AppVersion = "${appVersion}";
        private const string BuildId = "${buildId}";

        public static volatile bool RequestServed = false;
        public static volatile bool ForceCloseSplash = false;

        private static void RunSplash()
        {
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SplashForm());
            }
            catch { }
        }

        private static bool IsSameVersionRunning(string baseUrl)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "__lg_version");
                req.Timeout = 350;
                req.ReadWriteTimeout = 350;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream()))
                {
                    string body = sr.ReadToEnd();
                    return body != null && body.Trim() == BuildId;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void StopOtherInstances()
        {
            int currentPid = Process.GetCurrentProcess().Id;
            try
            {
                Process[] procs = Process.GetProcessesByName("LedgerGrid");
                for (int i = 0; i < procs.Length; i++)
                {
                    try
                    {
                        if (procs[i].Id != currentPid)
                        {
                            procs[i].Kill();
                            procs[i].WaitForExit(2000);
                        }
                    }
                    catch { }
                }
            }
            catch { }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \\"Get-WmiObject Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*Start-LedgerGrid-Offline.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(2500);
                }
            }
            catch { }
        }

        [STAThread]
        static void Main()
        {
            Thread splashThread = new Thread(RunSplash);
            splashThread.SetApartmentState(ApartmentState.STA);
            splashThread.IsBackground = true;
            splashThread.Start();

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string appDir = Path.GetFullPath(Path.Combine(baseDir, "app"));
            string indexPath = Path.Combine(appDir, "index.html");

            if (!File.Exists(indexPath))
            {
                OpenBrowser(CloudUrl);
                ForceCloseSplash = true;
                splashThread.Join(1800);
                return;
            }

            string localhostPrefix = "http://localhost:" + Port + "/";
            string loopbackPrefix = "http://127.0.0.1:" + Port + "/";
            string activePrefix = localhostPrefix;
            string launchUrl = activePrefix + "?v=" + BuildId;

            if (IsSameVersionRunning(localhostPrefix) || IsSameVersionRunning(loopbackPrefix))
            {
                string runningUrl = IsSameVersionRunning(localhostPrefix) ? (localhostPrefix + "?v=" + BuildId) : (loopbackPrefix + "?v=" + BuildId);
                OpenBrowser(runningUrl);
                ForceCloseSplash = true;
                splashThread.Join(1800);
                return;
            }

            HttpListener listener = new HttpListener();
            bool boundDual = false;
            try
            {
                listener.Prefixes.Add(localhostPrefix);
                listener.Prefixes.Add(loopbackPrefix);
                listener.Start();
                boundDual = true;
            }
            catch
            {
                StopOtherInstances();
                Thread.Sleep(450);

                // Retry dual localhost + 127.0.0.1 first
                listener = new HttpListener();
                try
                {
                    listener.Prefixes.Add(localhostPrefix);
                    listener.Prefixes.Add(loopbackPrefix);
                    listener.Start();
                    boundDual = true;
                }
                catch
                {
                    // Fallback to 127.0.0.1 only if Windows URLACL restricts localhost
                    try { listener.Close(); } catch { }
                    listener = new HttpListener();
                    listener.Prefixes.Add(loopbackPrefix);
                    try
                    {
                        listener.Start();
                        activePrefix = loopbackPrefix;
                        launchUrl = activePrefix + "?v=" + BuildId;
                    }
                    catch
                    {
                        OpenBrowser(launchUrl);
                        ForceCloseSplash = true;
                        splashThread.Join(1800);
                        return;
                    }
                }
            }
            if (!boundDual)
            {
                launchUrl = activePrefix + "?v=" + BuildId;
            }

            // Launch browser while splash screen is displayed
            OpenBrowser(launchUrl);

            Dictionary<string, string> mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            mime[".html"] = "text/html; charset=utf-8";
            mime[".js"] = "application/javascript; charset=utf-8";
            mime[".mjs"] = "application/javascript; charset=utf-8";
            mime[".css"] = "text/css; charset=utf-8";
            mime[".json"] = "application/json; charset=utf-8";
            mime[".webmanifest"] = "application/manifest+json; charset=utf-8";
            mime[".svg"] = "image/svg+xml";
            mime[".png"] = "image/png";
            mime[".jpg"] = "image/jpeg";
            mime[".jpeg"] = "image/jpeg";
            mime[".ico"] = "image/x-icon";
            mime[".woff"] = "font/woff";
            mime[".woff2"] = "font/woff2";

            string appDirPrefix = appDir.EndsWith(Path.DirectorySeparatorChar.ToString())
                ? appDir
                : appDir + Path.DirectorySeparatorChar;

            while (listener.IsListening)
            {
                try
                {
                    HttpListenerContext ctx = listener.GetContext();
                    ThreadPool.QueueUserWorkItem(delegate(object state)
                    {
                        Serve((HttpListenerContext)state, appDir, appDirPrefix, indexPath, mime);
                    }, ctx);
                }
                catch
                {
                    break;
                }
            }
        }

        private static void Serve(
            HttpListenerContext ctx,
            string appDir,
            string appDirPrefix,
            string indexPath,
            Dictionary<string, string> mime
        )
        {
            try
            {
                string reqPath = ctx.Request.Url.AbsolutePath.TrimStart('/');
                if (string.IsNullOrWhiteSpace(reqPath)) reqPath = "index.html";

                if (string.Equals(reqPath, "__lg_version", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] verBytes = Encoding.UTF8.GetBytes(BuildId);
                    ctx.Response.ContentType = "text/plain; charset=utf-8";
                    ctx.Response.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate");
                    ctx.Response.AddHeader("Access-Control-Allow-Origin", "*");
                    ctx.Response.ContentLength64 = verBytes.Length;
                    ctx.Response.OutputStream.Write(verBytes, 0, verBytes.Length);
                    ctx.Response.OutputStream.Close();
                    return;
                }

                // Kill-switch for any older Workbox Service Worker cached on 127.0.0.1:41937
                if (string.Equals(reqPath, "sw.js", StringComparison.OrdinalIgnoreCase))
                {
                    string killSw =
                        "self.addEventListener('install',function(){self.skipWaiting();});" +
                        "self.addEventListener('activate',function(e){e.waitUntil(" +
                        "caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n);}));})" +
                        ".then(function(){return self.registration.unregister();})" +
                        ".then(function(){return self.clients.matchAll({type:'window'});})" +
                        ".then(function(cs){cs.forEach(function(c){c.navigate(c.url);});})" +
                        ");});";
                    byte[] swBytes = Encoding.UTF8.GetBytes(killSw);
                    ctx.Response.ContentType = "application/javascript; charset=utf-8";
                    ctx.Response.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate");
                    ctx.Response.ContentLength64 = swBytes.Length;
                    ctx.Response.OutputStream.Write(swBytes, 0, swBytes.Length);
                    ctx.Response.OutputStream.Close();
                    return;
                }

                string relOs = reqPath.Replace('/', Path.DirectorySeparatorChar);
                string fullPath = Path.GetFullPath(Path.Combine(appDir, relOs));
                if (!fullPath.StartsWith(appDirPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    ctx.Response.StatusCode = 403;
                    ctx.Response.OutputStream.Close();
                    return;
                }

                if (!File.Exists(fullPath))
                {
                    fullPath = indexPath;
                }

                string ext = Path.GetExtension(fullPath).ToLowerInvariant();
                string contentType;
                if (!mime.TryGetValue(ext, out contentType))
                {
                    contentType = "application/octet-stream";
                }

                bool isImmutable =
                    relOs.StartsWith("assets" + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(fullPath, indexPath, StringComparison.OrdinalIgnoreCase);

                ctx.Response.ContentType = contentType;
                ctx.Response.AddHeader(
                    "Cache-Control",
                    isImmutable ? "public, max-age=31536000, immutable" : "no-store, no-cache, must-revalidate"
                );

                byte[] bytes = File.ReadAllBytes(fullPath);
                ctx.Response.ContentLength64 = bytes.Length;
                ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
                ctx.Response.OutputStream.Close();
                RequestServed = true;
            }
            catch
            {
                try { ctx.Response.Abort(); } catch { }
            }
        }

        private static void OpenBrowser(string targetUrl)
        {
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(pf86, "Microsoft\\\\Edge\\\\Application\\\\msedge.exe"),
                Path.Combine(pf, "Microsoft\\\\Edge\\\\Application\\\\msedge.exe"),
                Path.Combine(pf, "Google\\\\Chrome\\\\Application\\\\chrome.exe"),
                Path.Combine(pf86, "Google\\\\Chrome\\\\Application\\\\chrome.exe"),
                Path.Combine(local, "Google\\\\Chrome\\\\Application\\\\chrome.exe")
            };

            string browser = null;
            for (int i = 0; i < candidates.Length; i++)
            {
                if (!string.IsNullOrEmpty(candidates[i]) && File.Exists(candidates[i]))
                {
                    browser = candidates[i];
                    break;
                }
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.UseShellExecute = true;
            if (browser != null)
            {
                psi.FileName = browser;
                psi.Arguments = "--app=" + targetUrl + " --start-maximized";
            }
            else
            {
                psi.FileName = targetUrl;
            }
            Process.Start(psi);
        }
    }
}
`;

  // 5. PowerShell offline local HTTP server fallback + Edge/Chrome App launcher
  const offlineServerPs1 = `param(
  [string]$AppDir = "$PSScriptRoot\\app",
  [string]$CloudUrl = "${appUrl}",
  [int]$Port = 41937
)

$browserPaths = @(
  "$env:ProgramFiles(x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe",
  "$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe",
  "$env:ProgramFiles(x86)\\Google\\Chrome\\Application\\chrome.exe",
  "$env:LocalAppData\\Google\\Chrome\\Application\\chrome.exe"
)
$browser = $browserPaths | Where-Object { Test-Path $_ } | Select-Object -First 1

function Open-LedgerWindow([string]$TargetUrl) {
  if ($browser) {
    Start-Process $browser -ArgumentList "--app=$TargetUrl", "--start-maximized"
  } else {
    Start-Process $TargetUrl
  }
}

$indexPath = Join-Path $AppDir "index.html"
if (-not (Test-Path $indexPath)) {
  Open-LedgerWindow $CloudUrl
  exit
}

$mime = @{
  ".html" = "text/html; charset=utf-8"
  ".js" = "application/javascript; charset=utf-8"
  ".mjs" = "application/javascript; charset=utf-8"
  ".css" = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".webmanifest" = "application/manifest+json; charset=utf-8"
  ".svg" = "image/svg+xml"
  ".png" = "image/png"
  ".jpg" = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".ico" = "image/x-icon"
  ".woff" = "font/woff"
  ".woff2" = "font/woff2"
}

$localhostPrefix = "http://localhost:$Port/"
$loopbackPrefix = "http://127.0.0.1:$Port/"
$activePrefix = $localhostPrefix
$launchUrl = $activePrefix + "?v=${buildId}"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($localhostPrefix)
$listener.Prefixes.Add($loopbackPrefix)
try {
  $listener.Start()
} catch {
  # Already running on this port: replace stale server if version differs
  $sameBuild = $false
  try {
    $wc = New-Object System.Net.WebClient
    $runningVer = $wc.DownloadString($loopbackPrefix + "__lg_version").Trim()
    if ($runningVer -eq "${buildId}") { $sameBuild = $true }
  } catch {}
  if ($sameBuild) {
    Open-LedgerWindow $launchUrl
    exit
  }
  Get-Process -Name "LedgerGrid" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 450
  $listener = New-Object System.Net.HttpListener
  $listener.Prefixes.Add($localhostPrefix)
  $listener.Prefixes.Add($loopbackPrefix)
  try {
    $listener.Start()
  } catch {
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add($loopbackPrefix)
    try {
      $listener.Start()
      $activePrefix = $loopbackPrefix
      $launchUrl = $activePrefix + "?v=${buildId}"
    } catch {
      Open-LedgerWindow $launchUrl
      exit
    }
  }
}

Open-LedgerWindow $launchUrl

while ($listener.IsListening) {
  try {
    $context = $listener.GetContext()
    $reqPath = $context.Request.Url.AbsolutePath.TrimStart('/')
    if ([string]::IsNullOrWhiteSpace($reqPath)) { $reqPath = "index.html" }
    if ($reqPath -ieq "__lg_version") {
      $vb = [System.Text.Encoding]::UTF8.GetBytes("${buildId}")
      $context.Response.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
      $context.Response.Headers["Access-Control-Allow-Origin"] = "*"
      $context.Response.ContentType = "text/plain; charset=utf-8"
      $context.Response.ContentLength64 = $vb.Length
      $context.Response.OutputStream.Write($vb, 0, $vb.Length)
      $context.Response.OutputStream.Close()
      continue
    }
    if ($reqPath -ieq "sw.js") {
      $swKill = "self.addEventListener('install',function(){self.skipWaiting();});self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n);}));}).then(function(){return self.registration.unregister();}).then(function(){return self.clients.matchAll({type:'window'});}).then(function(cs){cs.forEach(function(c){c.navigate(c.url);});}));});"
      $sb = [System.Text.Encoding]::UTF8.GetBytes($swKill)
      $context.Response.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
      $context.Response.ContentType = "application/javascript; charset=utf-8"
      $context.Response.ContentLength64 = $sb.Length
      $context.Response.OutputStream.Write($sb, 0, $sb.Length)
      $context.Response.OutputStream.Close()
      continue
    }
    $relOs = $reqPath -replace '/', '\\'
    $fullPath = Join-Path $AppDir $relOs
    if (-not (Test-Path $fullPath -PathType Leaf)) {
      $fullPath = $indexPath
    }
    $ext = [System.IO.Path]::GetExtension($fullPath).ToLower()
    $contentType = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { "application/octet-stream" }
    $isAsset = $relOs.StartsWith("assets\\", [System.StringComparison]::OrdinalIgnoreCase) -and ($fullPath -ne $indexPath)
    $context.Response.Headers["Cache-Control"] = if ($isAsset) { "public, max-age=31536000, immutable" } else { "no-store, no-cache, must-revalidate" }
    $bytes = [System.IO.File]::ReadAllBytes($fullPath)
    $context.Response.ContentType = $contentType
    $context.Response.ContentLength64 = $bytes.Length
    $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $context.Response.OutputStream.Close()
  } catch {
    # continue serving requests cleanly
  }
}
`;

  // 6. Silent VBScript launcher fallback
  const launcherVbs = `Set shell = CreateObject("WScript.Shell")
strDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & strDir & "\\Start-LedgerGrid-Offline.ps1""", 0, False
`;

  const csSafeName = safeName.replace(/[\\"]/g, '');

  // 7. Native Windows WinForms Uninstaller Wizard (strict C# 5.0 for pre-installed .NET 4.x csc.exe)
  const uninstallWizardCs = `using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace LedgerGridUninstall
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new UninstallForm());
        }
    }

    public class UninstallForm : Form
    {
        private CheckBox chkRemoveBackup;
        private ProgressBar progressBar;
        private Label lblStatus;
        private Button btnUninstall;
        private Button btnCancel;
        private bool uninstalling;
        private string installDir;

        public UninstallForm()
        {
            installDir = ResolveInstallDir();

            this.Text = "Uninstall LedgerGrid";
            this.ClientSize = new Size(500, 340);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(248, 250, 252);
            this.Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);
            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 80;
            header.BackColor = Color.FromArgb(15, 23, 42);
            header.Paint += new PaintEventHandler(OnHeaderPaint);

            Label lblTitle = new Label();
            lblTitle.Text = "Uninstall LedgerGrid Accounting";
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 13.5F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(78, 15);
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Removes desktop app, shortcuts, and Windows registration";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 9F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(79, 46);
            header.Controls.Add(lblSub);

            this.Controls.Add(header);

            Label lblInfo = new Label();
            lblInfo.Text = "LedgerGrid Accounting & Inventory will be uninstalled from:\\r\\n" + installDir;
            lblInfo.ForeColor = Color.FromArgb(30, 41, 59);
            lblInfo.AutoSize = false;
            lblInfo.Location = new Point(24, 98);
            lblInfo.Size = new Size(452, 44);
            this.Controls.Add(lblInfo);

            Label lblNote = new Label();
            lblNote.Text = "Desktop shortcut, Start Menu entries, and Windows Apps registration will be removed.";
            lblNote.ForeColor = Color.FromArgb(71, 85, 105);
            lblNote.AutoSize = false;
            lblNote.Location = new Point(24, 146);
            lblNote.Size = new Size(452, 34);
            this.Controls.Add(lblNote);

            chkRemoveBackup = new CheckBox();
            chkRemoveBackup.Text = "Also remove bundled offline company backup file";
            chkRemoveBackup.Checked = true;
            chkRemoveBackup.AutoSize = true;
            chkRemoveBackup.Location = new Point(24, 186);
            this.Controls.Add(chkRemoveBackup);

            progressBar = new ProgressBar();
            progressBar.Location = new Point(24, 224);
            progressBar.Size = new Size(452, 18);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            this.Controls.Add(progressBar);

            lblStatus = new Label();
            lblStatus.Text = "Click Uninstall to remove LedgerGrid from this computer.";
            lblStatus.ForeColor = Color.FromArgb(71, 85, 105);
            lblStatus.AutoSize = false;
            lblStatus.Location = new Point(24, 250);
            lblStatus.Size = new Size(452, 22);
            this.Controls.Add(lblStatus);

            btnUninstall = new Button();
            btnUninstall.Text = "Uninstall";
            btnUninstall.BackColor = Color.FromArgb(220, 38, 38);
            btnUninstall.ForeColor = Color.White;
            btnUninstall.FlatStyle = FlatStyle.Flat;
            btnUninstall.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            btnUninstall.Location = new Point(282, 286);
            btnUninstall.Size = new Size(98, 34);
            btnUninstall.Click += new EventHandler(OnUninstallClick);
            this.Controls.Add(btnUninstall);

            btnCancel = new Button();
            btnCancel.Text = "Cancel";
            btnCancel.Location = new Point(388, 286);
            btnCancel.Size = new Size(88, 34);
            btnCancel.Click += new EventHandler(OnCancelClick);
            this.Controls.Add(btnCancel);

            this.CancelButton = btnCancel;
        }

        private static string ResolveInstallDir()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (File.Exists(Path.Combine(exeDir, "LedgerGridHost.cs")) ||
                File.Exists(Path.Combine(exeDir, "LedgerGrid.exe")) ||
                Directory.Exists(Path.Combine(exeDir, "app")))
            {
                return exeDir;
            }
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\LedgerGrid"))
                {
                    if (key != null)
                    {
                        object loc = key.GetValue("InstallLocation");
                        if (loc != null && !string.IsNullOrEmpty(loc.ToString()))
                        {
                            return loc.ToString();
                        }
                    }
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LedgerGrid");
        }

        private static void OnHeaderPaint(object sender, PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF rect = new RectangleF(22F, 18F, 44F, 44F);
            float d = 20F;
            using (GraphicsPath gp = new GraphicsPath())
            {
                gp.AddArc(rect.X, rect.Y, d, d, 180, 90);
                gp.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
                gp.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
                gp.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
                gp.CloseFigure();
                using (LinearGradientBrush bg = new LinearGradientBrush(
                    rect,
                    Color.FromArgb(29, 78, 216),
                    Color.FromArgb(13, 148, 136),
                    45F))
                using (Pen borderPen = new Pen(Color.FromArgb(95, 224, 242, 254), 1.4F))
                {
                    e.Graphics.FillPath(bg, gp);
                    e.Graphics.DrawPath(borderPen, gp);
                }
            }

            float u = 44F / 100F;
            float ox = 22F;
            float oy = 18F;
            using (Pen rupeePen = new Pen(Color.White, 3.6F))
            {
                rupeePen.StartCap = LineCap.Round;
                rupeePen.EndCap = LineCap.Round;
                rupeePen.LineJoin = LineJoin.Round;
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 25.5F * u, ox + 72F * u, oy + 25.5F * u);
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 41.5F * u, ox + 72F * u, oy + 41.5F * u);
                using (GraphicsPath rp = new GraphicsPath())
                {
                    rp.AddLine(ox + 40F * u, oy + 25.5F * u, ox + 47F * u, oy + 25.5F * u);
                    rp.AddBezier(
                        ox + 47F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 56F * u,
                        ox + 45F * u, oy + 56F * u
                    );
                    rp.AddLine(ox + 45F * u, oy + 56F * u, ox + 31F * u, oy + 56F * u);
                    rp.AddLine(ox + 31F * u, oy + 56F * u, ox + 63F * u, oy + 78F * u);
                    e.Graphics.DrawPath(rupeePen, rp);
                }
            }
        }

        private void OnCancelClick(object sender, EventArgs e)
        {
            if (!uninstalling)
            {
                this.Close();
            }
        }

        private void UpdateProgress(string text, int percent)
        {
            if (this.InvokeRequired)
            {
                this.Invoke((MethodInvoker)delegate() { UpdateProgress(text, percent); });
                return;
            }
            lblStatus.Text = text;
            progressBar.Value = Math.Min(100, Math.Max(0, percent));
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            bool removeBackup = chkRemoveBackup.Checked;
            uninstalling = true;
            btnUninstall.Enabled = false;
            btnCancel.Enabled = false;
            chkRemoveBackup.Enabled = false;

            Thread worker = new Thread(delegate() { RunUninstall(removeBackup); });
            worker.IsBackground = true;
            worker.Start();
        }

        private static void DeleteFileIfExists(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    File.SetAttributes(path, FileAttributes.Normal);
                    File.Delete(path);
                }
            }
            catch { }
        }

        private static void StopRunningInstances()
        {
            try
            {
                Process[] procs = Process.GetProcessesByName("LedgerGrid");
                for (int i = 0; i < procs.Length; i++)
                {
                    try
                    {
                        procs[i].Kill();
                        procs[i].WaitForExit(2000);
                    }
                    catch { }
                }
            }
            catch { }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \\"Get-WmiObject Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*Start-LedgerGrid-Offline.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(3000);
                }
            }
            catch { }
        }

        private void RunUninstall(bool removeBackup)
        {
            try
            {
                UpdateProgress("Stopping running LedgerGrid processes...", 20);
                StopRunningInstances();

                UpdateProgress("Removing Desktop & Start Menu shortcuts...", 45);
                string desktopLnk = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    "LedgerGrid Accounting.lnk"
                );
                DeleteFileIfExists(desktopLnk);

                string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                DeleteFileIfExists(Path.Combine(programsDir, "LedgerGrid Accounting.lnk"));
                DeleteFileIfExists(Path.Combine(programsDir, "Uninstall LedgerGrid.lnk"));

                string startSubDir = Path.Combine(programsDir, "LedgerGrid Accounting");
                try
                {
                    if (Directory.Exists(startSubDir))
                    {
                        Directory.Delete(startSubDir, true);
                    }
                }
                catch { }

                UpdateProgress("Removing Windows registration...", 65);
                try
                {
                    Registry.CurrentUser.DeleteSubKeyTree("Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\LedgerGrid", false);
                }
                catch { }

                UpdateProgress("Removing LedgerGrid application files...", 85);
                string[] appFiles = new string[]
                {
                    "LedgerGrid.exe",
                    "LedgerGridHost.cs",
                    "Start-LedgerGrid-Offline.ps1",
                    "Launch-LedgerGrid.vbs",
                    "Install-Windows-App.bat",
                    "Build-Setup-Exe-No-Node.bat",
                    "Build-Windows-Setup-Exe.bat",
                    "SetupWizard.cs",
                    "payload.zip",
                    "main.js",
                    "package.json",
                    "setup.iss",
                    "version.json",
                    "README-Multi-PC-Offline-Setup.txt"
                };

                if (Directory.Exists(installDir))
                {
                    for (int i = 0; i < appFiles.Length; i++)
                    {
                        DeleteFileIfExists(Path.Combine(installDir, appFiles[i]));
                    }
                    if (removeBackup)
                    {
                        DeleteFileIfExists(Path.Combine(installDir, "company-backup.ledgergrid.json"));
                    }

                    string appSubDir = Path.Combine(installDir, "app");
                    try
                    {
                        if (Directory.Exists(appSubDir))
                        {
                            Directory.Delete(appSubDir, true);
                        }
                    }
                    catch { }
                }

                // Schedule self-cleanup for Uninstall-LedgerGrid.exe, icon, and empty install folder after exit
                try
                {
                    string cleanupBat = Path.Combine(Path.GetTempPath(), "lg_uninstall_" + Guid.NewGuid().ToString("N") + ".cmd");
                    StringBuilder sb = new StringBuilder();
                    sb.AppendLine("@echo off");
                    sb.AppendLine("ping 127.0.0.1 -n 3 >nul");
                    sb.AppendLine("del /f /q \\"" + Path.Combine(installDir, "Uninstall-LedgerGrid.exe") + "\\" >nul 2>&1");
                    sb.AppendLine("del /f /q \\"" + Path.Combine(installDir, "UninstallWizard.cs") + "\\" >nul 2>&1");
                    sb.AppendLine("del /f /q \\"" + Path.Combine(installDir, "Uninstall-LedgerGrid.bat") + "\\" >nul 2>&1");
                    sb.AppendLine("del /f /q \\"" + Path.Combine(installDir, "ledgergrid.ico") + "\\" >nul 2>&1");
                    sb.AppendLine("rd \\"" + installDir + "\\" >nul 2>&1");
                    sb.AppendLine("del /f /q \\"%~f0\\" >nul 2>&1");
                    File.WriteAllText(cleanupBat, sb.ToString(), Encoding.ASCII);

                    ProcessStartInfo cpsi = new ProcessStartInfo();
                    cpsi.FileName = "cmd.exe";
                    cpsi.Arguments = "/c \\"" + cleanupBat + "\\"";
                    cpsi.UseShellExecute = false;
                    cpsi.CreateNoWindow = true;
                    Process.Start(cpsi);
                }
                catch { }

                UpdateProgress("LedgerGrid uninstalled successfully.", 100);

                this.Invoke((MethodInvoker)delegate()
                {
                    uninstalling = false;
                    MessageBox.Show(
                        "LedgerGrid Accounting & Inventory has been uninstalled from your computer.",
                        "Uninstall Complete",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                    this.Close();
                });
            }
            catch (Exception ex)
            {
                this.Invoke((MethodInvoker)delegate()
                {
                    uninstalling = false;
                    btnUninstall.Enabled = true;
                    btnCancel.Enabled = true;
                    chkRemoveBackup.Enabled = true;
                    lblStatus.Text = "Uninstall failed.";
                    MessageBox.Show(ex.Message, "LedgerGrid Uninstall Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                });
            }
        }
    }
}
`;

  // 8. Fallback Windows Batch Uninstaller (works even without .NET or when run from Setup Kit folder)
  const uninstallBat = `@echo off
setlocal EnableExtensions
title Uninstall LedgerGrid Accounting
set "SILENT=0"
if /I "%~1"=="/silent" set "SILENT=1"

set "TARGET_DIR=%~dp0"
if "%TARGET_DIR:~-1%"=="\\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

if not exist "%TARGET_DIR%\\LedgerGrid.exe" if not exist "%TARGET_DIR%\\LedgerGridHost.cs" if not exist "%TARGET_DIR%\\app\\index.html" (
  for /f "tokens=2,*" %%A in ('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LedgerGrid" /v InstallLocation 2^>nul ^| findstr /I "InstallLocation"') do (
    set "TARGET_DIR=%%B"
  )
)
if not exist "%TARGET_DIR%\\LedgerGrid.exe" if not exist "%TARGET_DIR%\\LedgerGridHost.cs" (
  if exist "%LOCALAPPDATA%\\LedgerGrid" set "TARGET_DIR=%LOCALAPPDATA%\\LedgerGrid"
)

if "%SILENT%"=="0" if exist "%TARGET_DIR%\\Uninstall-LedgerGrid.exe" (
  start "" "%TARGET_DIR%\\Uninstall-LedgerGrid.exe"
  exit /b 0
)

if "%SILENT%"=="0" (
  echo ============================================================================
  echo   LedgerGrid Accounting ^& Inventory - Uninstaller
  echo ============================================================================
  echo.
  echo   Target folder: "%TARGET_DIR%"
  echo   This will remove LedgerGrid application files, shortcuts, and Windows entry.
  echo.
  choice /C YN /M "Are you sure you want to uninstall LedgerGrid"
  if errorlevel 2 exit /b 0
)

echo Stopping running LedgerGrid processes...
taskkill /F /IM LedgerGrid.exe >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-WmiObject Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*Start-LedgerGrid-Offline.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul

echo Removing Desktop and Start Menu shortcuts...
del /f /q "%USERPROFILE%\\Desktop\\LedgerGrid Accounting.lnk" >nul 2>nul
del /f /q "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LedgerGrid Accounting.lnk" >nul 2>nul
del /f /q "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Uninstall LedgerGrid.lnk" >nul 2>nul
if exist "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LedgerGrid Accounting" (
  rmdir /s /q "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LedgerGrid Accounting" >nul 2>nul
)

echo Removing Windows Apps registration...
reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LedgerGrid" /f >nul 2>nul

echo Removing installed files...
if exist "%TARGET_DIR%\\app" rmdir /s /q "%TARGET_DIR%\\app" >nul 2>nul
for %%F in (LedgerGrid.exe LedgerGridHost.cs Start-LedgerGrid-Offline.ps1 Launch-LedgerGrid.vbs UninstallWizard.cs Uninstall-LedgerGrid.exe ledgergrid.ico company-backup.ledgergrid.json) do (
  if exist "%TARGET_DIR%\\%%F" del /f /q "%TARGET_DIR%\\%%F" >nul 2>nul
)

if "%SILENT%"=="0" (
  echo.
  echo [OK] LedgerGrid has been uninstalled from this computer.
  pause
)

if /I "%~dp0"=="%TARGET_DIR%\\" (
  > "%TEMP%\\lg_uninstall_cleanup.cmd" echo @echo off
  >> "%TEMP%\\lg_uninstall_cleanup.cmd" echo ping 127.0.0.1 -n 3 ^>nul
  >> "%TEMP%\\lg_uninstall_cleanup.cmd" echo del /f /q "%TARGET_DIR%\\Uninstall-LedgerGrid.bat" ^>nul 2^>^&1
  >> "%TEMP%\\lg_uninstall_cleanup.cmd" echo rd "%TARGET_DIR%" ^>nul 2^>^&1
  >> "%TEMP%\\lg_uninstall_cleanup.cmd" echo del /f /q "%%~f0" ^>nul 2^>^&1
  start "" /min cmd /c "%TEMP%\\lg_uninstall_cleanup.cmd"
) else (
  rd "%TARGET_DIR%" >nul 2>nul
)
exit /b 0
`;

  // 9. Zero-build Windows 10/11 Offline + Multi-PC Installer (.bat)
  const installBat = `@echo off
setlocal EnableExtensions
title LedgerGrid Windows Offline & Multi-PC Installer
echo ============================================================================
echo   LedgerGrid Accounting ^& Inventory - Windows Desktop Installer
echo   Company Workspace: ${safeName}
echo   Package Version  : ${appVersion}
echo ============================================================================
echo.
set "NEW_VERSION=${appVersion}"
set "NEW_BUILD_ID=${buildId}"
set "TARGET_DIR=%LOCALAPPDATA%\\LedgerGrid"
set "PREV_DIR="
set "PREV_VER="

for /f "tokens=2,*" %%A in ('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LedgerGrid" /v InstallLocation 2^>nul ^| findstr /I "InstallLocation"') do (
  set "PREV_DIR=%%B"
)
for /f "tokens=2,*" %%A in ('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LedgerGrid" /v DisplayVersion 2^>nul ^| findstr /I "DisplayVersion"') do (
  set "PREV_VER=%%B"
)
if not "%PREV_DIR%"=="" (
  echo Detected previous installation ^(%PREV_VER%^) at: "%PREV_DIR%"
  set "TARGET_DIR=%PREV_DIR%"
) else if exist "%TARGET_DIR%\\LedgerGrid.exe" (
  echo Detected existing LedgerGrid installation at: "%TARGET_DIR%"
)

echo Stopping any running LedgerGrid processes...
taskkill /F /IM LedgerGrid.exe >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-WmiObject Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*Start-LedgerGrid-Offline.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>nul
ping 127.0.0.1 -n 2 >nul

echo Removing all previous installation files before installing v%NEW_VERSION%...
for %%D in ("%PREV_DIR%" "%TARGET_DIR%" "%LOCALAPPDATA%\\LedgerGrid") do (
  if not "%%~D"=="" if exist "%%~D" if /I not "%%~D\\"=="%~dp0" (
    if exist "%%~D\\app" rmdir /s /q "%%~D\\app" >nul 2>nul
    for %%F in (LedgerGrid.exe LedgerGridHost.cs Uninstall-LedgerGrid.exe UninstallWizard.cs Uninstall-LedgerGrid.bat Start-LedgerGrid-Offline.ps1 Launch-LedgerGrid.vbs ledgergrid.ico version.json company-backup.ledgergrid.json) do (
      if exist "%%~D\\%%F" del /f /q "%%~D\\%%F" >nul 2>nul
    )
    if /I not "%%~D"=="%TARGET_DIR%" rd "%%~D" >nul 2>nul
  )
)

echo Installing LedgerGrid v%NEW_VERSION% into "%TARGET_DIR%"...
if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"

if exist "%~dp0payload.zip" (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%~dp0payload.zip' -DestinationPath '%TARGET_DIR%' -Force"
) else (
  xcopy /E /I /Y "%~dp0*" "%TARGET_DIR%\\" >nul
)

set "CSC_EXE=%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
if not exist "%CSC_EXE%" set "CSC_EXE=%SystemRoot%\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"
if exist "%CSC_EXE%" if exist "%TARGET_DIR%\\LedgerGridHost.cs" (
  echo Optimizing fast native desktop launcher...
  if exist "%TARGET_DIR%\\ledgergrid.ico" (
    "%CSC_EXE%" /nologo /target:winexe /optimize+ /win32icon:"%TARGET_DIR%\\ledgergrid.ico" /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:"%TARGET_DIR%\\LedgerGrid.exe" "%TARGET_DIR%\\LedgerGridHost.cs" >nul 2>nul
  ) else (
    "%CSC_EXE%" /nologo /target:winexe /optimize+ /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:"%TARGET_DIR%\\LedgerGrid.exe" "%TARGET_DIR%\\LedgerGridHost.cs" >nul 2>nul
  )
)
if exist "%CSC_EXE%" if exist "%TARGET_DIR%\\UninstallWizard.cs" (
  if exist "%TARGET_DIR%\\ledgergrid.ico" (
    "%CSC_EXE%" /nologo /target:winexe /optimize+ /win32icon:"%TARGET_DIR%\\ledgergrid.ico" /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:"%TARGET_DIR%\\Uninstall-LedgerGrid.exe" "%TARGET_DIR%\\UninstallWizard.cs" >nul 2>nul
  ) else (
    "%CSC_EXE%" /nologo /target:winexe /optimize+ /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:"%TARGET_DIR%\\Uninstall-LedgerGrid.exe" "%TARGET_DIR%\\UninstallWizard.cs" >nul 2>nul
  )
)

set "DESKTOP_LNK=%USERPROFILE%\\Desktop\\LedgerGrid Accounting.lnk"
set "START_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LedgerGrid Accounting"
set "START_LNK=%START_DIR%\\LedgerGrid Accounting.lnk"
set "UNINSTALL_LNK=%START_DIR%\\Uninstall LedgerGrid.lnk"
set "OLD_START_LNK=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LedgerGrid Accounting.lnk"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$t='%TARGET_DIR%'; $exe=Join-Path $t 'LedgerGrid.exe'; $ico=Join-Path $t 'ledgergrid.ico'; $vbs=Join-Path $t 'Launch-LedgerGrid.vbs'; ^
   $uExe=Join-Path $t 'Uninstall-LedgerGrid.exe'; $uBat=Join-Path $t 'Uninstall-LedgerGrid.bat'; ^
   if(-not (Test-Path '%START_DIR%')){New-Item -ItemType Directory -Path '%START_DIR%' -Force | Out-Null}; ^
   if(Test-Path '%OLD_START_LNK%'){Remove-Item -LiteralPath '%OLD_START_LNK%' -Force -ErrorAction SilentlyContinue}; ^
   $Wsh=New-Object -ComObject WScript.Shell; ^
   foreach($p in @('%DESKTOP_LNK%','%START_LNK%')){ ^
     if(Test-Path $p){Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}; ^
     $s=$Wsh.CreateShortcut($p); ^
     if(Test-Path $exe){$s.TargetPath=$exe;$s.Arguments=''}else{$s.TargetPath='wscript.exe';$s.Arguments=[char]34+$vbs+[char]34}; ^
     if(Test-Path $ico){$s.IconLocation=$ico+',0'}elseif(Test-Path $exe){$s.IconLocation=$exe+',0'}; ^
     $s.WorkingDirectory=$t; $s.Description='LedgerGrid Accounting & Inventory (Offline + Cloud)'; $s.Save() ^
   }; ^
   $su=$Wsh.CreateShortcut('%UNINSTALL_LNK%'); ^
   if(Test-Path $uExe){$su.TargetPath=$uExe;$su.Arguments=''}else{$su.TargetPath='cmd.exe';$su.Arguments='/c '+[char]34+$uBat+[char]34}; ^
   if(Test-Path $ico){$su.IconLocation=$ico+',0'}; ^
   $su.WorkingDirectory=$t; $su.Description='Uninstall LedgerGrid Accounting & Inventory'; $su.Save(); ^
   $reg='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LedgerGrid'; ^
   New-Item -Path $reg -Force | Out-Null; ^
   Set-ItemProperty -Path $reg -Name 'DisplayName' -Value 'LedgerGrid Accounting & Inventory'; ^
   Set-ItemProperty -Path $reg -Name 'DisplayVersion' -Value '%NEW_VERSION%'; ^
   Set-ItemProperty -Path $reg -Name 'BuildId' -Value '%NEW_BUILD_ID%'; ^
   Set-ItemProperty -Path $reg -Name 'Publisher' -Value '${csSafeName}'; ^
   Set-ItemProperty -Path $reg -Name 'InstallLocation' -Value $t; ^
   if(Test-Path $ico){Set-ItemProperty -Path $reg -Name 'DisplayIcon' -Value $ico}elseif(Test-Path $exe){Set-ItemProperty -Path $reg -Name 'DisplayIcon' -Value $exe}; ^
   if(Test-Path $uExe){Set-ItemProperty -Path $reg -Name 'UninstallString' -Value ([char]34+$uExe+[char]34)}else{Set-ItemProperty -Path $reg -Name 'UninstallString' -Value ('cmd.exe /c '+[char]34+$uBat+[char]34)}; ^
   Set-ItemProperty -Path $reg -Name 'QuietUninstallString' -Value ('cmd.exe /c '+[char]34+$uBat+[char]34+' /silent'); ^
   Set-ItemProperty -Path $reg -Name 'NoModify' -Value 1 -Type DWord; ^
   Set-ItemProperty -Path $reg -Name 'NoRepair' -Value 1 -Type DWord"

if exist "%SystemRoot%\\System32\\ie4uinit.exe" "%SystemRoot%\\System32\\ie4uinit.exe" -show >nul 2>nul

echo.
echo [OK] LedgerGrid v%NEW_VERSION% installed cleanly on this computer!
echo Desktop ^& Start Menu shortcuts updated: "LedgerGrid Accounting" ^& "Uninstall LedgerGrid"
echo Launching latest LedgerGrid Desktop Application...
if exist "%TARGET_DIR%\\LedgerGrid.exe" (
  start "" "%TARGET_DIR%\\LedgerGrid.exe"
) else (
  start "" wscript.exe "%TARGET_DIR%\\Launch-LedgerGrid.vbs"
)
`;

  // 10. Native Windows WinForms Setup Wizard source (strict C# 5.0 for pre-installed .NET 4.x csc.exe — no Node.js or IExpress)
  const setupWizardCs = `using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace LedgerGridSetup
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    public class SetupForm : Form
    {
        private const string NewVersion = "${appVersion}";
        private const string NewBuildId = "${buildId}";

        [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

        private TextBox txtPath;
        private Button btnBrowse;
        private CheckBox chkDesktop;
        private CheckBox chkStartMenu;
        private CheckBox chkLaunch;
        private ProgressBar progressBar;
        private Label lblStatus;
        private Button btnInstall;
        private Button btnCancel;
        private bool installing;
        private string previousInstallDir;
        private string previousVersion;

        public SetupForm()
        {
            DetectPreviousInstallation();

            this.Text = "LedgerGrid Setup (v" + NewVersion + ")";
            this.ClientSize = new Size(520, 390);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(248, 250, 252);
            this.Font = new Font("Segoe UI", 9.5F, FontStyle.Regular);
            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Panel header = new Panel();
            header.Dock = DockStyle.Top;
            header.Height = 84;
            header.BackColor = Color.FromArgb(15, 23, 42);
            header.Paint += new PaintEventHandler(OnHeaderPaint);

            Label lblTitle = new Label();
            lblTitle.Text = "LedgerGrid Accounting & Inventory";
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 14F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(78, 16);
            header.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Version " + NewVersion + "  |  Workspace: ${csSafeName}";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 9F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(79, 48);
            header.Controls.Add(lblSub);

            this.Controls.Add(header);

            Label lblDir = new Label();
            lblDir.Text = "Installation Folder:";
            lblDir.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            lblDir.ForeColor = Color.FromArgb(30, 41, 59);
            lblDir.AutoSize = true;
            lblDir.Location = new Point(24, 104);
            this.Controls.Add(lblDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "LedgerGrid"
            );

            txtPath = new TextBox();
            txtPath.Text = !string.IsNullOrEmpty(previousInstallDir) ? previousInstallDir : defaultDir;
            txtPath.Location = new Point(24, 128);
            txtPath.Size = new Size(376, 26);
            this.Controls.Add(txtPath);

            btnBrowse = new Button();
            btnBrowse.Text = "Browse...";
            btnBrowse.Location = new Point(410, 126);
            btnBrowse.Size = new Size(86, 28);
            btnBrowse.Click += new EventHandler(OnBrowseClick);
            this.Controls.Add(btnBrowse);

            chkDesktop = new CheckBox();
            chkDesktop.Text = "Create Desktop shortcut (LedgerGrid Accounting)";
            chkDesktop.Checked = true;
            chkDesktop.AutoSize = true;
            chkDesktop.Location = new Point(24, 172);
            this.Controls.Add(chkDesktop);

            chkStartMenu = new CheckBox();
            chkStartMenu.Text = "Create Start Menu shortcuts (Launch & Uninstall)";
            chkStartMenu.Checked = true;
            chkStartMenu.AutoSize = true;
            chkStartMenu.Location = new Point(24, 200);
            this.Controls.Add(chkStartMenu);

            chkLaunch = new CheckBox();
            chkLaunch.Text = "Launch LedgerGrid Accounting after installation";
            chkLaunch.Checked = true;
            chkLaunch.AutoSize = true;
            chkLaunch.Location = new Point(24, 228);
            this.Controls.Add(chkLaunch);

            progressBar = new ProgressBar();
            progressBar.Location = new Point(24, 268);
            progressBar.Size = new Size(472, 20);
            progressBar.Minimum = 0;
            progressBar.Maximum = 100;
            this.Controls.Add(progressBar);

            lblStatus = new Label();
            if (!string.IsNullOrEmpty(previousInstallDir))
            {
                string prevLabel = string.IsNullOrEmpty(previousVersion) ? "legacy version" : "v" + previousVersion;
                lblStatus.Text = "Detected " + prevLabel + " — will clean old files and install v" + NewVersion + ".";
                lblStatus.ForeColor = Color.FromArgb(29, 78, 216);
            }
            else
            {
                lblStatus.Text = "Ready to install LedgerGrid v" + NewVersion + " and bundled workspace.";
                lblStatus.ForeColor = Color.FromArgb(71, 85, 105);
            }
            lblStatus.AutoSize = false;
            lblStatus.Location = new Point(24, 296);
            lblStatus.Size = new Size(472, 22);
            this.Controls.Add(lblStatus);

            btnInstall = new Button();
            btnInstall.Text = !string.IsNullOrEmpty(previousInstallDir) ? "Upgrade" : "Install";
            btnInstall.BackColor = Color.FromArgb(37, 99, 235);
            btnInstall.ForeColor = Color.White;
            btnInstall.FlatStyle = FlatStyle.Flat;
            btnInstall.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            btnInstall.Location = new Point(304, 334);
            btnInstall.Size = new Size(96, 34);
            btnInstall.Click += new EventHandler(OnInstallClick);
            this.Controls.Add(btnInstall);

            btnCancel = new Button();
            btnCancel.Text = "Close";
            btnCancel.Location = new Point(408, 334);
            btnCancel.Size = new Size(88, 34);
            btnCancel.Click += new EventHandler(OnCancelClick);
            this.Controls.Add(btnCancel);

            this.AcceptButton = btnInstall;
        }

        private void DetectPreviousInstallation()
        {
            previousInstallDir = "";
            previousVersion = "";

            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\LedgerGrid"))
                {
                    if (key != null)
                    {
                        object loc = key.GetValue("InstallLocation");
                        object ver = key.GetValue("DisplayVersion");
                        if (loc != null && Directory.Exists(loc.ToString()))
                        {
                            previousInstallDir = loc.ToString();
                        }
                        if (ver != null)
                        {
                            previousVersion = ver.ToString();
                        }
                    }
                }
            }
            catch { }

            if (string.IsNullOrEmpty(previousInstallDir))
            {
                string defaultDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "LedgerGrid"
                );
                if (File.Exists(Path.Combine(defaultDir, "LedgerGrid.exe")) ||
                    File.Exists(Path.Combine(defaultDir, "LedgerGridHost.cs")) ||
                    Directory.Exists(Path.Combine(defaultDir, "app")))
                {
                    previousInstallDir = defaultDir;
                }
            }
        }

        private void OnBrowseClick(object sender, EventArgs e)
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Choose folder where LedgerGrid will be installed";
                dlg.SelectedPath = txtPath.Text;
                if (dlg.ShowDialog() == DialogResult.OK)
                {
                    txtPath.Text = Path.Combine(dlg.SelectedPath, "LedgerGrid");
                }
            }
        }

        private void OnCancelClick(object sender, EventArgs e)
        {
            if (!installing)
            {
                this.Close();
            }
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            string targetDir = txtPath.Text.Trim();
            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show("Please enter an installation folder.", "LedgerGrid Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            bool makeDesktop = chkDesktop.Checked;
            bool makeStartMenu = chkStartMenu.Checked;
            bool launchNow = chkLaunch.Checked;

            installing = true;
            btnInstall.Enabled = false;
            btnBrowse.Enabled = false;
            txtPath.Enabled = false;
            chkDesktop.Enabled = false;
            chkStartMenu.Enabled = false;
            chkLaunch.Enabled = false;
            btnCancel.Enabled = false;
            progressBar.Style = ProgressBarStyle.Marquee;
            lblStatus.Text = "Extracting offline files and company workspace...";

            Thread worker = new Thread(delegate()
            {
                RunInstall(targetDir, makeDesktop, makeStartMenu, launchNow);
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void UpdateProgress(string text, int percent, bool marquee)
        {
            if (this.InvokeRequired)
            {
                this.Invoke((MethodInvoker)delegate() { UpdateProgress(text, percent, marquee); });
                return;
            }
            lblStatus.Text = text;
            progressBar.Style = marquee ? ProgressBarStyle.Marquee : ProgressBarStyle.Blocks;
            if (!marquee)
            {
                progressBar.Value = percent;
            }
        }

        private Stream OpenPayloadStream()
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            Stream s = asm.GetManifestResourceStream("LedgerGrid.payload.zip");
            if (s != null) return s;

            string[] names = asm.GetManifestResourceNames();
            for (int i = 0; i < names.Length; i++)
            {
                if (names[i].EndsWith("payload.zip", StringComparison.OrdinalIgnoreCase))
                {
                    return asm.GetManifestResourceStream(names[i]);
                }
            }
            return null;
        }

        private static void OnHeaderPaint(object sender, PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            RectangleF rect = new RectangleF(22F, 20F, 44F, 44F);
            float d = 20F;
            using (GraphicsPath gp = new GraphicsPath())
            {
                gp.AddArc(rect.X, rect.Y, d, d, 180, 90);
                gp.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
                gp.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
                gp.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
                gp.CloseFigure();
                using (LinearGradientBrush bg = new LinearGradientBrush(
                    rect,
                    Color.FromArgb(29, 78, 216),
                    Color.FromArgb(13, 148, 136),
                    45F))
                using (Pen borderPen = new Pen(Color.FromArgb(95, 224, 242, 254), 1.4F))
                {
                    e.Graphics.FillPath(bg, gp);
                    e.Graphics.DrawPath(borderPen, gp);
                }
            }

            float u = 44F / 100F;
            float ox = 22F;
            float oy = 20F;
            using (Pen rupeePen = new Pen(Color.White, 3.6F))
            {
                rupeePen.StartCap = LineCap.Round;
                rupeePen.EndCap = LineCap.Round;
                rupeePen.LineJoin = LineJoin.Round;
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 25.5F * u, ox + 72F * u, oy + 25.5F * u);
                e.Graphics.DrawLine(rupeePen, ox + 28F * u, oy + 41.5F * u, ox + 72F * u, oy + 41.5F * u);
                using (GraphicsPath rp = new GraphicsPath())
                {
                    rp.AddLine(ox + 40F * u, oy + 25.5F * u, ox + 47F * u, oy + 25.5F * u);
                    rp.AddBezier(
                        ox + 47F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 25.5F * u,
                        ox + 63F * u, oy + 56F * u,
                        ox + 45F * u, oy + 56F * u
                    );
                    rp.AddLine(ox + 45F * u, oy + 56F * u, ox + 31F * u, oy + 56F * u);
                    rp.AddLine(ox + 31F * u, oy + 56F * u, ox + 63F * u, oy + 78F * u);
                    e.Graphics.DrawPath(rupeePen, rp);
                }
            }
        }

        private static void CompileExe(string csc, string csPath, string outExe, string icoPath)
        {
            if (!File.Exists(csPath)) return;
            try
            {
                string iconArg = File.Exists(icoPath) ? " /win32icon:\\"" + icoPath + "\\"" : "";
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = csc;
                psi.Arguments = "/nologo /target:winexe /optimize+" + iconArg + " /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:\\"" + outExe + "\\" \\"" + csPath + "\\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process proc = Process.Start(psi))
                {
                    proc.WaitForExit();
                }
            }
            catch { }
        }

        private static void CompileFastLauncher(string targetDir)
        {
            try
            {
                string csc = Path.Combine(System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory(), "csc.exe");
                if (!File.Exists(csc)) return;
                string icoPath = Path.Combine(targetDir, "ledgergrid.ico");
                CompileExe(csc, Path.Combine(targetDir, "LedgerGridHost.cs"), Path.Combine(targetDir, "LedgerGrid.exe"), icoPath);
                CompileExe(csc, Path.Combine(targetDir, "UninstallWizard.cs"), Path.Combine(targetDir, "Uninstall-LedgerGrid.exe"), icoPath);
            }
            catch { }
        }

        private static void CreateAppShortcut(string shortcutPath, string targetPath, string arguments, string workingDir, string icoPath, string description)
        {
            string parent = Path.GetDirectoryName(shortcutPath);
            if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent))
            {
                Directory.CreateDirectory(parent);
            }

            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember(
                "CreateShortcut",
                BindingFlags.InvokeMethod,
                null,
                shell,
                new object[] { shortcutPath }
            );
            Type scType = shortcut.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
            scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
            if (!string.IsNullOrEmpty(icoPath) && File.Exists(icoPath))
            {
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { icoPath + ",0" });
            }
            else if (targetPath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && File.Exists(targetPath))
            {
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath + ",0" });
            }
            scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
            scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        }

        private static void CreateLaunchShortcut(string shortcutPath, string targetDir)
        {
            string fastExe = Path.Combine(targetDir, "LedgerGrid.exe");
            string icoPath = Path.Combine(targetDir, "ledgergrid.ico");
            string vbsPath = Path.Combine(targetDir, "Launch-LedgerGrid.vbs");

            if (File.Exists(fastExe))
            {
                CreateAppShortcut(shortcutPath, fastExe, "", targetDir, icoPath, "LedgerGrid Accounting & Inventory (Offline + Cloud)");
            }
            else
            {
                CreateAppShortcut(shortcutPath, "wscript.exe", "\\"" + vbsPath + "\\"", targetDir, icoPath, "LedgerGrid Accounting & Inventory (Offline + Cloud)");
            }
        }

        private static void CreateUninstallShortcut(string shortcutPath, string targetDir)
        {
            string uninstallExe = Path.Combine(targetDir, "Uninstall-LedgerGrid.exe");
            string uninstallBat = Path.Combine(targetDir, "Uninstall-LedgerGrid.bat");
            string icoPath = Path.Combine(targetDir, "ledgergrid.ico");

            if (File.Exists(uninstallExe))
            {
                CreateAppShortcut(shortcutPath, uninstallExe, "", targetDir, icoPath, "Uninstall LedgerGrid Accounting & Inventory");
            }
            else if (File.Exists(uninstallBat))
            {
                CreateAppShortcut(shortcutPath, "cmd.exe", "/c \\"" + uninstallBat + "\\"", targetDir, icoPath, "Uninstall LedgerGrid Accounting & Inventory");
            }
        }

        private static void RegisterUninstaller(string targetDir)
        {
            try
            {
                string fastExe = Path.Combine(targetDir, "LedgerGrid.exe");
                string icoPath = Path.Combine(targetDir, "ledgergrid.ico");
                string uninstallExe = Path.Combine(targetDir, "Uninstall-LedgerGrid.exe");
                string uninstallBat = Path.Combine(targetDir, "Uninstall-LedgerGrid.bat");

                using (RegistryKey key = Registry.CurrentUser.CreateSubKey("Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\LedgerGrid"))
                {
                    if (key == null) return;
                    key.SetValue("DisplayName", "LedgerGrid Accounting & Inventory");
                    key.SetValue("DisplayVersion", NewVersion);
                    key.SetValue("BuildId", NewBuildId);
                    key.SetValue("Publisher", "${csSafeName}");
                    key.SetValue("InstallLocation", targetDir);
                    if (File.Exists(icoPath))
                    {
                        key.SetValue("DisplayIcon", icoPath);
                    }
                    else if (File.Exists(fastExe))
                    {
                        key.SetValue("DisplayIcon", fastExe);
                    }
                    key.SetValue("UninstallString", File.Exists(uninstallExe) ? "\\"" + uninstallExe + "\\"" : "cmd.exe /c \\"" + uninstallBat + "\\"");
                    key.SetValue("QuietUninstallString", "cmd.exe /c \\"" + uninstallBat + "\\" /silent");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch { }
        }

        private static void StopAllLedgerGridProcesses()
        {
            try
            {
                Process[] procs = Process.GetProcessesByName("LedgerGrid");
                for (int i = 0; i < procs.Length; i++)
                {
                    try
                    {
                        procs[i].Kill();
                        procs[i].WaitForExit(2500);
                    }
                    catch { }
                }
            }
            catch { }

            try
            {
                Process[] uProcs = Process.GetProcessesByName("Uninstall-LedgerGrid");
                for (int i = 0; i < uProcs.Length; i++)
                {
                    try
                    {
                        uProcs[i].Kill();
                        uProcs[i].WaitForExit(1500);
                    }
                    catch { }
                }
            }
            catch { }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \\"Get-WmiObject Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*Start-LedgerGrid-Offline.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(3000);
                }
            }
            catch { }

            Thread.Sleep(500);
        }

        private static void DeleteFileSafe(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    File.SetAttributes(path, FileAttributes.Normal);
                    File.Delete(path);
                }
            }
            catch { }
        }

        private static void CleanInstalledDirectory(string dirPath, bool removeEmptyFolder)
        {
            if (string.IsNullOrEmpty(dirPath) || !Directory.Exists(dirPath)) return;

            string appSubDir = Path.Combine(dirPath, "app");
            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    if (Directory.Exists(appSubDir))
                    {
                        Directory.Delete(appSubDir, true);
                    }
                    break;
                }
                catch
                {
                    Thread.Sleep(300);
                }
            }

            string[] oldFiles = new string[]
            {
                "LedgerGrid.exe",
                "LedgerGridHost.cs",
                "Uninstall-LedgerGrid.exe",
                "UninstallWizard.cs",
                "Uninstall-LedgerGrid.bat",
                "Start-LedgerGrid-Offline.ps1",
                "Launch-LedgerGrid.vbs",
                "ledgergrid.ico",
                "version.json",
                "company-backup.ledgergrid.json"
            };

            for (int i = 0; i < oldFiles.Length; i++)
            {
                DeleteFileSafe(Path.Combine(dirPath, oldFiles[i]));
            }

            if (removeEmptyFolder)
            {
                try { Directory.Delete(dirPath, false); } catch { }
            }
        }

        private void CleanPreviousInstallations(string targetDir)
        {
            List<string> dirsToClean = new List<string>();
            if (!string.IsNullOrEmpty(previousInstallDir))
            {
                dirsToClean.Add(previousInstallDir);
            }
            dirsToClean.Add(targetDir);

            string defaultDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "LedgerGrid"
            );
            if (File.Exists(Path.Combine(defaultDir, "LedgerGrid.exe")) ||
                File.Exists(Path.Combine(defaultDir, "LedgerGridHost.cs")) ||
                Directory.Exists(Path.Combine(defaultDir, "app")))
            {
                dirsToClean.Add(defaultDir);
            }

            string normalizedTarget = Path.GetFullPath(targetDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            List<string> visited = new List<string>();

            for (int i = 0; i < dirsToClean.Count; i++)
            {
                try
                {
                    string norm = Path.GetFullPath(dirsToClean[i]).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                    bool alreadyVisited = false;
                    for (int j = 0; j < visited.Count; j++)
                    {
                        if (string.Equals(visited[j], norm, StringComparison.OrdinalIgnoreCase))
                        {
                            alreadyVisited = true;
                            break;
                        }
                    }
                    if (alreadyVisited) continue;
                    visited.Add(norm);

                    bool isDifferent = !string.Equals(norm, normalizedTarget, StringComparison.OrdinalIgnoreCase);
                    CleanInstalledDirectory(norm, isDifferent);
                }
                catch { }
            }

            // Clean old shortcuts & registry entry before recreating latest ones
            DeleteFileSafe(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                "LedgerGrid Accounting.lnk"
            ));
            string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            DeleteFileSafe(Path.Combine(programsDir, "LedgerGrid Accounting.lnk"));
            try
            {
                string startSubDir = Path.Combine(programsDir, "LedgerGrid Accounting");
                if (Directory.Exists(startSubDir)) Directory.Delete(startSubDir, true);
            }
            catch { }
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree("Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\LedgerGrid", false);
            }
            catch { }
        }

        private void RunInstall(string targetDir, bool makeDesktop, bool makeStartMenu, bool launchNow)
        {
            string tempZip = Path.Combine(Path.GetTempPath(), "ledgergrid_payload_" + Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                UpdateProgress("Stopping previous LedgerGrid instances...", 15, true);
                StopAllLedgerGridProcesses();

                UpdateProgress("Deleting all previous version files...", 35, true);
                CleanPreviousInstallations(targetDir);

                Directory.CreateDirectory(targetDir);

                using (Stream res = OpenPayloadStream())
                {
                    if (res == null)
                    {
                        throw new Exception("Embedded application payload was not found inside this setup file.");
                    }
                    using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write))
                    {
                        res.CopyTo(fs);
                    }
                }

                UpdateProgress("Installing latest LedgerGrid v" + NewVersion + "...", 60, true);

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "powershell.exe";
                psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \\"$z=$env:LG_ZIP; $d=$env:LG_DEST; if (Get-Command Expand-Archive -ErrorAction SilentlyContinue) { Expand-Archive -LiteralPath $z -DestinationPath $d -Force } else { Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($z, $d) }\\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardError = true;
                psi.EnvironmentVariables["LG_ZIP"] = tempZip;
                psi.EnvironmentVariables["LG_DEST"] = targetDir;

                using (Process proc = Process.Start(psi))
                {
                    string err = proc.StandardError.ReadToEnd();
                    proc.WaitForExit();
                    if (proc.ExitCode != 0)
                    {
                        throw new Exception("Failed to unpack files: " + err);
                    }
                }

                UpdateProgress("Optimizing launcher, uninstaller & shortcuts...", 85, false);
                CompileFastLauncher(targetDir);
                RegisterUninstaller(targetDir);

                if (makeDesktop)
                {
                    string desktopLnk = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                        "LedgerGrid Accounting.lnk"
                    );
                    CreateLaunchShortcut(desktopLnk, targetDir);
                }

                if (makeStartMenu)
                {
                    string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                    string startSubDir = Path.Combine(programsDir, "LedgerGrid Accounting");
                    CreateLaunchShortcut(Path.Combine(startSubDir, "LedgerGrid Accounting.lnk"), targetDir);
                    CreateUninstallShortcut(Path.Combine(startSubDir, "Uninstall LedgerGrid.lnk"), targetDir);
                }

                try { SHChangeNotify(0x08000000U, 0x0000U, IntPtr.Zero, IntPtr.Zero); } catch { }

                UpdateProgress("Installation complete (v" + NewVersion + ")!", 100, false);

                if (launchNow)
                {
                    string fastExe = Path.Combine(targetDir, "LedgerGrid.exe");
                    string vbs = Path.Combine(targetDir, "Launch-LedgerGrid.vbs");
                    if (File.Exists(fastExe))
                    {
                        Process.Start(fastExe);
                    }
                    else if (File.Exists(vbs))
                    {
                        Process.Start("wscript.exe", "\\"" + vbs + "\\"");
                    }
                }

                this.Invoke((MethodInvoker)delegate()
                {
                    installing = false;
                    MessageBox.Show(
                        "LedgerGrid Accounting & Inventory (v" + NewVersion + ") has been installed cleanly to:\\n" + targetDir + "\\n\\nAll previous installation files were replaced with the latest version.",
                        "Installation Complete",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                    this.Close();
                });
            }
            catch (Exception ex)
            {
                this.Invoke((MethodInvoker)delegate()
                {
                    installing = false;
                    progressBar.Style = ProgressBarStyle.Blocks;
                    progressBar.Value = 0;
                    lblStatus.Text = "Installation failed.";
                    btnInstall.Enabled = true;
                    btnBrowse.Enabled = true;
                    txtPath.Enabled = true;
                    chkDesktop.Enabled = true;
                    chkStartMenu.Enabled = true;
                    chkLaunch.Enabled = true;
                    btnCancel.Enabled = true;
                    MessageBox.Show(ex.Message, "LedgerGrid Setup Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                });
            }
            finally
            {
                try
                {
                    if (File.Exists(tempZip)) File.Delete(tempZip);
                }
                catch { }
            }
        }
    }
}
`;

  // 8. Build-Setup-Exe-No-Node.bat (Zero-Node.js Setup.exe builder using Windows built-in .NET csc.exe — NO IExpress)
  const noNodeExeBat = `@echo off
title Build LedgerGrid-Setup.exe (No Node.js Required)
echo ============================================================================
echo   LedgerGrid Native Windows Setup (.exe) Builder — NO Node.js Needed
echo ============================================================================
echo.

if not exist "%~dp0payload.zip" (
  echo [ERROR] payload.zip was not found. Please extract the entire ZIP folder first
  echo ^(Right-click LedgerGrid-Windows-Setup-Kit.zip -^> Extract All^) before running this.
  pause
  exit /b 1
)

if not exist "%~dp0SetupWizard.cs" (
  echo [ERROR] SetupWizard.cs was not found. Please extract all files from the ZIP first.
  pause
  exit /b 1
)

set "CSC_EXE=%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
if not exist "%CSC_EXE%" set "CSC_EXE=%SystemRoot%\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"

if not exist "%CSC_EXE%" (
  echo [ERROR] Built-in Windows .NET compiler ^(csc.exe^) was not found on this PC.
  echo You can still install right now by double-clicking "Install-Windows-App.bat".
  pause
  exit /b 1
)

echo Compiling native Windows Setup Wizard ^(LedgerGrid-Setup.exe^)...
if exist "%~dp0ledgergrid.ico" (
  "%CSC_EXE%" /nologo /target:winexe /optimize+ /win32icon:"%~dp0ledgergrid.ico" /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /resource:"%~dp0payload.zip",LedgerGrid.payload.zip /out:"%~dp0LedgerGrid-Setup.exe" "%~dp0SetupWizard.cs"
) else (
  "%CSC_EXE%" /nologo /target:winexe /optimize+ /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /resource:"%~dp0payload.zip",LedgerGrid.payload.zip /out:"%~dp0LedgerGrid-Setup.exe" "%~dp0SetupWizard.cs"
)

if errorlevel 1 (
  echo.
  echo [ERROR] Could not compile LedgerGrid-Setup.exe.
  echo You can install directly right now without an .exe by running "Install-Windows-App.bat".
  pause
  exit /b 1
)

echo.
echo ============================================================================
echo   SUCCESS! Standalone Setup.exe created WITHOUT Node.js or IExpress:
echo     %~dp0LedgerGrid-Setup.exe
echo.
echo   Copy LedgerGrid-Setup.exe to any Windows 10/11 PC and double-click to install.
echo ============================================================================
pause
`;

  // 9. Build-Windows-Setup-Exe.bat (Optional Electron NSIS Setup.exe builder if Node.js is installed)
  const buildBat = `@echo off
title Build LedgerGrid Setup 1.0.0.exe (Optional Electron)
echo ============================================================================
echo   LedgerGrid Electron Windows Setup (.exe) Builder
echo ============================================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [INFO] Node.js is not installed. You do NOT need Node.js!
  echo Use "Build-Setup-Exe-No-Node.bat" instead to create LedgerGrid-Setup.exe
  echo using built-in Windows tools, OR run "Install-Windows-App.bat" directly.
  pause
  exit /b 1
)

if not exist "app\\index.html" (
  echo [WARNING] "app\\index.html" was not found inside this folder.
  echo To bundle the offline app inside Setup.exe, download the Windows Setup Kit from
  echo your published App URL ^(after publishing^), not the live dev preview.
  echo Continuing build...
  echo.
)

echo [1/2] Installing Electron and electron-builder packages...
call npm install
if errorlevel 1 (
  echo [ERROR] npm install failed. Check internet connection on this build PC.
  pause
  exit /b 1
)

echo.
echo [2/2] Compiling LedgerGrid Setup 1.0.0.exe ^(x64 + 32-bit Windows installer^)...
call npm run build:win
if errorlevel 1 (
  echo [ERROR] electron-builder failed. Review the error output above.
  pause
  exit /b 1
)

echo.
echo ============================================================================
echo   SUCCESS! Standalone multi-PC Windows Setup installer created:
echo     dist\\LedgerGrid Setup 1.0.0.exe
echo.
echo   Copy that .exe to a USB drive or shared folder and run it on any Windows PC.
echo ============================================================================
pause
`;

  // 10. README-Multi-PC-Offline-Setup.txt
  const readme = `LEDGERGRID — WINDOWS OFFLINE & MULTI-PC INSTALLATION GUIDE
===========================================================
Company Workspace : ${safeName}
Company ID        : ${bundle.company.id}
Offline Assets    : ${bundledOfflineFiles > 0 ? `Bundled (${bundledOfflineFiles} files ready for 100% offline install)` : 'Cloud / PWA mode (Download from published App URL to embed offline app/ files)'}

METHOD A: CREATE A SINGLE "LedgerGrid-Setup.exe" WITHOUT NODE.JS (RECOMMENDED)
1. Extract this ZIP folder on any Windows 10 or Windows 11 computer.
2. Double-click "Build-Setup-Exe-No-Node.bat".
   - Uses Windows' pre-installed .NET compiler (no Node.js, no IExpress, no internet required).
   - Creates a graphical Windows Setup Wizard: "LedgerGrid-Setup.exe" in ~2 seconds.
3. Copy "LedgerGrid-Setup.exe" to a USB drive and double-click it on any other Windows PC!

METHOD B: DIRECT ZERO-BUILD INSTALL ON ANY WINDOWS PC (NO SETUP.EXE NEEDED)
1. Extract this folder and double-click "Install-Windows-App.bat".
2. It installs into "%LOCALAPPDATA%\\LedgerGrid", creates Desktop & Start Menu shortcuts, and launches LedgerGrid.
3. On the welcome screen, click "Load Bundled Offline Company" (or "Use Offline Mode").

METHOD C: OPTIONAL ELECTRON INSTALLER (IF NODE.JS IS INSTALLED)
1. Double-click "Build-Windows-Setup-Exe.bat" on a PC with Node.js LTS installed to build "dist\\LedgerGrid Setup 1.0.0.exe".

UNINSTALLING LEDGERGRID LATER
- Open Windows Settings -> Apps -> Installed apps -> "LedgerGrid Accounting & Inventory" -> Uninstall, OR
- Open Start Menu -> "LedgerGrid Accounting" -> "Uninstall LedgerGrid", OR
- Double-click "Uninstall-LedgerGrid.exe" (or "Uninstall-LedgerGrid.bat") in the install folder.
`;

  const backupJson = buildPortableCompanyBackupJson(bundle);

  payloadZip.file('LedgerGridHost.cs', hostCs);
  payloadZip.file('UninstallWizard.cs', uninstallWizardCs);
  payloadZip.file('Uninstall-LedgerGrid.bat', uninstallBat);
  payloadZip.file('Start-LedgerGrid-Offline.ps1', offlineServerPs1);
  payloadZip.file('Launch-LedgerGrid.vbs', launcherVbs);
  payloadZip.file('version.json', versionJson);
  if (rupeeIco.length > 0) {
    payloadZip.file('ledgergrid.ico', rupeeIco);
    payloadZip.folder('app')?.file('ledgergrid.ico', rupeeIco);
  }
  payloadZip.file('company-backup.ledgergrid.json', backupJson);
  payloadZip.folder('app')?.file('company-backup.ledgergrid.json', backupJson);
  const payloadBytes = await payloadZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

  zip.file('main.js', mainJs);
  zip.file('package.json', pkgJson);
  zip.file('setup.iss', innoScript);
  zip.file('SetupWizard.cs', setupWizardCs);
  zip.file('LedgerGridHost.cs', hostCs);
  zip.file('UninstallWizard.cs', uninstallWizardCs);
  zip.file('version.json', versionJson);
  if (rupeeIco.length > 0) {
    zip.file('ledgergrid.ico', rupeeIco);
    zip.folder('app')?.file('ledgergrid.ico', rupeeIco);
  }
  zip.file('Start-LedgerGrid-Offline.ps1', offlineServerPs1);
  zip.file('Launch-LedgerGrid.vbs', launcherVbs);
  zip.file('Install-Windows-App.bat', installBat);
  zip.file('Uninstall-LedgerGrid.bat', uninstallBat);
  zip.file('Build-Setup-Exe-No-Node.bat', noNodeExeBat);
  zip.file('Build-Windows-Setup-Exe.bat', buildBat);
  zip.file('payload.zip', payloadBytes);
  zip.file('company-backup.ledgergrid.json', backupJson);
  zip.folder('app')?.file('company-backup.ledgergrid.json', backupJson);
  zip.file('README-Multi-PC-Offline-Setup.txt', readme);

  const blob = await zip.generateAsync({ type: 'blob' });
  return { blob, bundledOfflineFiles };
}
