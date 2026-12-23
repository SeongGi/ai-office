// AI Office desktop app (Electron).
//
// Opens the floor in its own window, with no browser involved. The floor server
// runs inside this process unless one is already running. The window can be
// closed; the app keeps listening from the menu bar / system tray so hooks
// never have to relaunch it. "Quit" pauses auto-launch for a while.
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, nativeTheme, session, ipcMain, dialog } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { markPng } = require('./icon.cjs');
const { snooze } = require('./state.cjs');
const { resolveTarget, allowInWindow, saveChoice, currentChoice, remoteOrigin } = require('./target.cjs');
const { env } = require('../shared/env.cjs');

// 원격 서버 주소가 있으면 그 서버를, 저장된 선택이 로컬이면 로컬 서버를 연다(desktop/target.cjs).
// 저장된 선택이 없으면 needsChoice가 켜지고, 창에 연결 방식 선택 화면(choose.html)을 띄운다.
let TARGET = resolveTarget();
const startedByHook = process.argv.includes('--from-hook');
// 훅은 로컬 주소일 때만 앱을 연다(bin/ai-office.mjs). 이때 선택 화면을 띄우면 고를 때까지 로컬 서버가
// 없어 이벤트가 버려지므로, 선택을 저장하지 않고 이번에는 로컬로 연다.
if (TARGET.needsChoice && startedByHook) TARGET = { ...TARGET, needsChoice: false };
const PORT = TARGET.port;
const CHOOSER = path.join(__dirname, 'choose.html');
const CHOOSER_URL = pathToFileURL(CHOOSER).href;

app.setName('AI Office');

if (!app.requestSingleInstanceLock()) {
  // Another window is already open; it will focus itself (see second-instance).
  app.quit();
} else {
  let win = null;
  let tray = null;
  let floor = null;
  let quitting = false;
  let chooseShown = false; // 지금 창에 선택 화면(choose.html)이 떠 있는지

  async function serverIsUp(timeoutMs = 600) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      // 같은 포트의 다른 프로그램이 200을 주는 경우를 AI Office 서버로 보지 않는다.
      const body = res.ok ? await res.json().catch(() => null) : null;
      return body?.ok === true && typeof body.version === 'number';
    } catch {
      return false;
    }
  }

  async function ensureServer() {
    if (TARGET.remote || TARGET.needsChoice) return; // 원격 서버를 볼 때와 선택 전에는 로컬 서버를 띄우지 않는다.
    if (await serverIsUp()) return;
    const { startServer } = await import(pathToFileURL(path.join(__dirname, '../server/index.mjs')).href);
    try {
      floor = await startServer({ port: PORT, log: () => {} });
    } catch (err) {
      // 포트를 이미 쓰고 있다. 느리게 답한 AI Office 서버라면 그 서버를 창에 띄우면 된다.
      if (err?.code === 'EADDRINUSE' && err.port === PORT && (await serverIsUp(2500))) return;
      throw err;
    }
  }

  function loadChooser() {
    chooseShown = true;
    win.loadFile(CHOOSER);
  }

  // forceChoose가 true이면 서버 대신 선택 화면을 띄운다. 저장된 선택이 없을 때도 선택 화면을 띄운다.
  function createWindow(forceChoose = false) {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (forceChoose === true && !chooseShown) loadChooser();
      return;
    }
    chooseShown = false;
    win = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 720,
      minHeight: 480,
      title: 'AI Office',
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0e13' : '#e7ebf0',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      autoHideMenuBar: true,
      icon: nativeImage.createFromBuffer(markPng(256, { background: true })),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: true, preload: path.join(__dirname, 'preload.cjs') },
    });
    win.once('ready-to-show', () => {
      // Opened by an agent hook: show without stealing focus from your editor.
      if (startedByHook && process.platform === 'darwin') win.showInactive();
      else win.show();
    });
    // Links (like the GitHub button) open in the real browser; the window stays on the floor.
    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      // 선택 화면에서는 어디로도 이동하지 못하게 하고, 외부 링크는 브라우저로 연다.
      if (chooseShown || !allowInWindow(TARGET, url)) {
        e.preventDefault();
        shell.openExternal(url);
      }
    });
    win.on('close', (e) => {
      // Closing the window keeps the floor listening in the tray.
      if (!quitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on('closed', () => (win = null));
    if (forceChoose === true || TARGET.needsChoice) loadChooser();
    else win.loadURL(TARGET.url);
  }

  // 선택 화면(choose.html)에서 온 요청만 믿는다. 원격 서버의 페이지는 이 IPC를 부를 수 없다.
  function fromChooser(e) {
    try {
      const u = new URL(e.senderFrame?.url || '');
      return `${u.protocol}//${u.host}${u.pathname}` === CHOOSER_URL;
    } catch {
      return false;
    }
  }

  ipcMain.handle('choice:current', (e) => {
    if (!fromChooser(e)) return null;
    // 환경변수 주소가 우선이면 선택 화면이 그 사실을 알려 줄 수 있도록 envUrl을 함께 준다.
    return { ...(currentChoice() || {}), envUrl: remoteOrigin(env('URL')) || '', canCancel: !TARGET.needsChoice };
  });

  // 서버 바꾸기를 취소하면 지금 연결된 곳으로 돌아간다. 아직 고르지 않았으면 돌아갈 곳이 없다.
  ipcMain.handle('choice:cancel', (e) => {
    if (!fromChooser(e) || TARGET.needsChoice || !win) return false;
    chooseShown = false;
    win.loadURL(TARGET.url);
    return true;
  });

  ipcMain.handle('choice:save', (e, c) => {
    if (!fromChooser(e)) return { ok: false, error: '허용되지 않은 요청이에요.' };
    let choice;
    if (c && typeof c === 'object' && c.mode === 'local') choice = { mode: 'local' };
    else if (c && typeof c === 'object' && typeof c.url === 'string') choice = { url: c.url };
    else return { ok: false, error: '연결 방식을 고르지 못했어요.' };
    const result = saveChoice(choice);
    if (result.ok) {
      // 다시 시작하면 로컬 서버를 띄우거나 끄는 처리를 새 실행이 알아서 한다.
      try {
        floor?.close();
      } catch {
        /* 종료 중이므로 무시한다 */
      }
      // 훅이 띄웠다는 표시는 넘기지 않는다. 사람이 고른 뒤의 실행이므로 실패하면 알려야 한다.
      app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--from-hook') });
      app.exit(0);
    }
    return result;
  });

  function createTray() {
    const image =
      process.platform === 'darwin'
        ? nativeImage.createFromBuffer(markPng(32, { template: true }), { scaleFactor: 2 })
        : nativeImage.createFromBuffer(markPng(32));
    if (process.platform === 'darwin') image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setToolTip('AI Office');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show AI Office', click: () => createWindow() },
        { label: 'Change server…', click: () => createWindow(true) },
        { type: 'separator' },
        {
          label: 'Quit (pause auto-open for 6 hours)',
          click: () => {
            snooze(6);
            quitting = true;
            app.quit();
          },
        },
        {
          label: 'Quit',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on('click', () => createWindow());
  }

  app.on('second-instance', () => createWindow());
  app.on('activate', () => createWindow());
  app.on('before-quit', () => (quitting = true));
  app.on('window-all-closed', () => {
    /* keep running in the tray */
  });
  app.on('will-quit', () => floor?.close());

  app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock?.setIcon(nativeImage.createFromBuffer(markPng(512, { background: true })));
    // 서버 바꾸기는 상태 막대 아이콘 메뉴에만 있으면 찾기 어려우므로 위쪽 메뉴에도 둔다.
    // macOS의 첫 메뉴 제목은 실행 파일 묶음 이름(소스 설치에서는 Electron)을 따르므로, 제목을 정할 수 있는 Server 메뉴를 따로 만든다.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
        { label: 'Server', submenu: [{ label: 'Change server…', click: () => createWindow(true) }] },
        { role: 'editMenu' },
        { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
        { role: 'windowMenu' },
      ]),
    );
    try {
      await ensureServer();
    } catch (err) {
      // 서버를 띄우지 못하면 창도 상태 막대 아이콘도 없이 프로세스만 남는다. 이유를 알리고 끝낸다.
      // 훅이 띄운 경우에는 일할 때마다 알림이 뜨지 않도록 조용히 끝낸다.
      if (!startedByHook) {
        const why = err?.code === 'EADDRINUSE' ? `Port ${err.port ?? PORT} is already in use by another program. Quit that program, or choose a free port (AI_OFFICE_PORT, AI_OFFICE_MACHINE_PORT).` : String(err?.message || err);
        dialog.showErrorBox('AI Office could not start', why);
      }
      app.exit(1);
      return;
    }
    if (TARGET.remote && TARGET.token) {
      // 토큰은 주소에 싣지 않고 그 서버에만 가는 쿠키로 넣는다(desktop/target.cjs 설명 참고).
      await session.defaultSession.cookies
        .set({ url: TARGET.origin, name: 'af_token', value: TARGET.token, httpOnly: true, secure: TARGET.origin.startsWith('https:'), sameSite: 'lax', expirationDate: Date.now() / 1000 + 31536000 })
        .catch(() => {});
    }
    createTray();
    createWindow();
  });
}
