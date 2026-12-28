import {
  app,
  dialog,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  type BrowserWindowConstructorOptions,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type NativeImage,
} from "electron";
import { autoUpdater } from "electron-updater";
import { openFindBar } from "./find-bar";
import { readLaunchAtLogin, writeLaunchAtLogin } from "./login-item";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  APP_ORIGIN,
  APP_URL,
  APP_USER_MODEL_ID,
  IDLE_POLL_MS,
  IDLE_THRESHOLD_SECONDS,
  IPC,
  MAIN_REVEAL_FALLBACK_MS,
  NEW_ROOM_URL,
  inviteUrl,
  roomInfoUrl,
  NOT_WORK_PATH,
  RELOAD_RETRY_MS,
  ROOM_REVEAL_FALLBACK_MS,
  ROOM_WINDOW_CASCADE_PX,
  SAFE_OPEN_EXTENSIONS,
  MAX_SAVED_DOWNLOADS,
  EMBEDDABLE_HOST_SUFFIXES,
  LOGIN_ARGS,
  MAX_KEPT_NOTIFICATIONS,
  UPDATE_BUSY_LIMIT_MS,
  UPDATE_BUSY_RETRY_MS,
  CRASH_WINDOW_MS,
  CRASH_RELOAD_LIMIT,
  CRASH_RELOAD_DELAY_MS,
  UPDATE_CHECK_MS,
  UPDATE_RESTART_DELAY_MS,
  iconPath,
  pagePath,
  pagesUrlPrefix,
  roomUrl,
  viewerUrl,
  WORK_HOME_PATH,
  WORK_SIZE,
  WORK_WINDOW_CASCADE_PX,
  ACCOUNT_ACTIONS,
  ACCOUNT_REQUEST_TIMEOUT_MS,
  type AccountAction,
} from "./config";
import {
  initialBounds,
  readPreferences,
  readSettings,
  roomWindowSize,
  trackRoomWindowSize,
  trackViewerWindowSize,
  trackWindowState,
  viewerWindowSize,
  writePreferences,
  writeSettings,
} from "./window-state";

// 화면에 보이는 이름 (창 제목·트레이·알림·확인 창). 설치 폴더·실행 파일·설정 폴더는 productName(V WORKS 메신저) 그대로 둔다
// (바꾸면 설정 폴더가 바뀌어 로그인·설정이 풀린다)
const APP_NAME = "V-WORKS";
/**
 * 웹 화면에 허용하는 권한 (메신저 출처만). 그 외(카메라·마이크·위치·화면 공유 등)는 거부한다.
 * Electron은 따로 막지 않으면 모든 권한 요청을 묻지 않고 허용한다.
 */
/** 웹에 허용하는 권한. geolocation: 사내 IP 밖에서 출퇴근할 때 위치 확인 (Windows 위치 서비스를 쓴다) */
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write", "fullscreen", "geolocation"]);
const SURFACE_COLOR = "#ffffff";
/** 미리보기 화면 배경 (웹 .gw-viewer) */
const VIEWER_COLOR = "#131313";

/** 메인 창 = 대화 목록 (닫으면 트레이로 숨김) */
let win: BrowserWindow | null = null;
/** 방 전용 창 (roomId → 창). 닫으면 없어진다 */
const roomWindows = new Map<number, BrowserWindow>();
/** 시작 화면 (목록 창이 준비되면 닫는다) */
let splash: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
/** 첨부 미리보기 창 (하나만 두고, 다른 첨부를 열면 내용을 바꾼다) */
let viewerWindow: BrowserWindow | null = null;
/** 업무 창 (0.5.0+). 메신저·알림에서 여는 화면은 이 창에 띄운다 */
let workWindow: BrowserWindow | null = null;
/** 업무 창 모두 — 업무 창에서 "새 창"으로 연 화면(웹의 새 탭)까지 */
const workWindows = new Set<BrowserWindow>();
/** 도구 창: 새 대화·방 정보·초대 (종류마다 하나, 다른 방이면 내용을 바꾼다) */
type ToolKind = "new-room" | "room-info" | "invite";
const toolWindows = new Map<ToolKind, BrowserWindow>();
const TOOL_SIZES: Record<ToolKind, { width: number; height: number }> = {
  "new-room": { width: 420, height: 640 },
  "room-info": { width: 400, height: 620 },
  invite: { width: 420, height: 640 },
};
/** 화면을 띄운 창 (웹의 준비 신호·대체 시간 중 먼저 온 쪽에서 한 번만 띄운다) */
const revealed = new WeakSet<BrowserWindow>();
let tray: Tray | null = null;
let quitting = false;
let unreadCount = 0;
let idle = false;
/** 내려받아 둔 업데이트 버전 (다시 시작하면 적용) */
let readyUpdateVersion: string | null = null;
// 알림 객체는 닫힐 때까지 참조를 잡아 둔다 (GC되면 클릭 이벤트가 사라진다). 너무 쌓이면 오래된 것부터 놓는다
const activeNotifications = new Set<Notification>();
/** 방마다 지금 떠 있는 채팅 알림 하나 — 새 알림은 이전 것을 바꿔 끼워 알림이 줄 서서 쌓이지 않게 */
const roomNotifications = new Map<number, Notification>();

function closeRoomNotification(roomId: number) {
  const shown = roomNotifications.get(roomId);
  if (!shown) return;
  roomNotifications.delete(roomId);
  activeNotifications.delete(shown);
  shown.close();
}
// 묻지 않고 화면을 떠나게 할 창 (로그아웃으로 닫거나, 이미 나가기를 고른 이동)
const forceUnload = new WeakSet<BrowserWindow>();

// 다른 주소(로컬 개발 등)로 띄우면 설치본과 데이터·중복 실행 잠금·앱 ID를 나눈다.
// 앱 ID가 같으면 개발 실행 때 띄운 Windows 알림을 눌렀을 때 개발용 electron.exe가 앱 없이 켜진다.
const isDevTarget = !app.isPackaged && Boolean(process.env.ADAM_WORKS_URL);
/** 자동 실행 Run 값 이름 = AppUserModelId (예전 Electron 등록과 같은 이름이라 기존 설정이 그대로 이어진다) */
const loginItemName = isDevTarget ? `${APP_USER_MODEL_ID}.dev` : APP_USER_MODEL_ID;
if (isDevTarget) {
  app.setPath("userData", `${app.getPath("userData")}-dev`);
}

/** 자동 실행(로그인 시 시작)은 트레이에만 두고 창은 띄우지 않는다 */
const startHidden = process.argv.includes("--hidden");

// —— 중복 실행 방지: 두 번째 실행은 기존 창을 띄운다 ——
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow(win));
  app.setAppUserModelId(loginItemName);
  app.whenReady().then(start);
}

/**
 * 기본 User-Agent에는 제품명(productName "V WORKS 메신저")이 들어가는데,
 * 서버(Spring Security 방화벽)가 ASCII가 아닌 헤더 값을 거부해 WebSocket 핸드셰이크가 403이 된다.
 */
function asciiUserAgent() {
  return app.userAgentFallback
    .split(" ")
    .map((token) => (/[^\x20-\x7e]/.test(token) ? `VWorksMessenger/${app.getVersion()}` : token))
    .join(" ");
}

function start() {
  app.userAgentFallback = asciiUserAgent();
  Menu.setApplicationMenu(null);
  restrictPermissions();
  watchDownloads();
  if (isDevTarget && !app.isPackaged) ensureDevShortcut();
  if (!startHidden) createSplash();
  createMainWindow();
  createTray();
  registerIpc();
  watchIdle();
  checkForUpdates();
}

/**
 * 개발 실행용 시작 메뉴 바로가기. 작업표시줄·알림은 앱 ID가 같은 바로가기의 아이콘을 쓰는데,
 * 없으면 Electron이 알림을 띄우며 "Electron.lnk"(원자 아이콘)를 만들어 작업표시줄에 그 아이콘이 나온다.
 */
function ensureDevShortcut() {
  if (process.platform !== "win32") return;
  const programs = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  const link = path.join(programs, `${APP_NAME} (개발).lnk`);
  try {
    shell.writeShortcutLink(link, fs.existsSync(link) ? "update" : "create", {
      target: process.execPath,
      args: `"${app.getAppPath()}"`,
      appUserModelId: `${APP_USER_MODEL_ID}.dev`,
      icon: iconPath("icon.ico"),
      iconIndex: 0,
      description: `${APP_NAME} 개발 실행`,
    });
    const electronLink = path.join(programs, "Electron.lnk");
    if (fs.existsSync(electronLink) && shell.readShortcutLink(electronLink).target === process.execPath) {
      fs.unlinkSync(electronLink);
    }
  } catch {
    // 바로가기를 못 만들어도 실행에는 지장 없다 (아이콘만 Electron 기본)
  }
}

function restrictPermissions() {
  const allowed = (permission: string, origin: string) => ALLOWED_PERMISSIONS.has(permission) && isAppUrl(origin);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    allowed(permission, requestingOrigin),
  );
}

/** 저장을 마친 파일 (웹에는 경로 대신 id만 넘긴다) */
const savedDownloads = new Map<string, string>();
/** 저장 위치를 고르는 중이거나 쓰는 중인 파일 */
const activeDownloads = new Set<Electron.DownloadItem>();
/** 웹이 서버에서 파일을 받는 중인 화면 (webContents id) */
const fetchingContents = new Set<number>();

function isDownloading() {
  return activeDownloads.size > 0 || fetchingContents.size > 0;
}

/** 저장 실패(같은 이름 파일이 열려 있음·권한 없음·공간 부족·너무 긴 경로 등)는 말없이 사라지지 않게 알린다 */
function warnSaveFailed(contents: Electron.WebContents, fileName: string) {
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    title: APP_NAME,
    message: "파일을 저장하지 못했습니다.",
    detail: `${fileName}\n\n같은 이름의 파일이 열려 있으면 닫고, 아니면 다른 폴더나 짧은 이름으로 다시 저장해 주세요.`,
    buttons: ["확인"],
    noLink: true,
  };
  const window = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents);
  void (window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

/**
 * 웹 화면의 파일 저장을 지켜보다가 끝나면 그 창에 알린다. 저장 위치는 지금처럼 사용자가 고른다.
 * 웹은 이 알림으로 "열기"·"폴더에서 보기" 버튼을 띄운다
 */
function watchDownloads() {
  session.defaultSession.on("will-download", (_event, item, contents) => {
    revealSaveDialog(item, contents);
    activeDownloads.add(item);
    item.once("done", (_doneEvent, state) => {
      activeDownloads.delete(item);
      if (state === "interrupted" && !quitting) warnSaveFailed(contents, item.getFilename());
      if (contents.isDestroyed() || !isAppUrl(contents.getURL())) return;
      const fileName = item.getFilename();
      const savePath = item.getSavePath();
      if (state !== "completed" || !savePath) {
        contents.send(IPC.downloadDone, { fileName, id: null, state });
        return;
      }
      const id = randomUUID();
      const saveDir = path.dirname(savePath);
      if (saveDir !== readSettings().saveDir) writeSettings({ saveDir });
      savedDownloads.set(id, savePath);
      // 오래 켜 두어도 끝없이 쌓이지 않게 오래된 것부터 놓는다 (열기·폴더 버튼만 안 된다)
      while (savedDownloads.size > MAX_SAVED_DOWNLOADS) {
        const oldest = savedDownloads.keys().next().value;
        if (oldest == null) break;
        savedDownloads.delete(oldest);
      }

      contents.send(IPC.downloadDone, {
        fileName,
        id,
        state,
        savedName: path.basename(savePath),
        canOpen: isSafeToOpen(savePath),
      });
    });
  });
}

/** 저장 위치 창이 열려 있는 다운로드 수 */
let openSaveDialogs = 0;
/** 저장 위치 창 때문에 위에 고정을 잠시 푼 창 */
const unpinnedForSaveDialog = new Set<BrowserWindow>();
/** 저장 위치 창을 띄우려고 잠시 위에 고정한 창 */
const pinnedForSaveDialog = new Set<BrowserWindow>();

/**
 * 저장 위치 창이 위에 고정한 창(목록 창 등) 뒤에 가려지지 않게 한다.
 * 가려지면 요청한 창은 저장 창 때문에 입력을 받지 않아 멈춘 것처럼 보이고,
 * 사용자가 저장을 다시 누르면 저장 창이 줄줄이 쌓인다.
 * 다른 창의 고정을 잠시 풀고 요청한 창을 잠시 고정한다 (저장 창은 그 창에 딸려 함께 위로 온다).
 * 저장 위치를 고르거나 취소하면 되돌린다
 */
function revealSaveDialog(item: Electron.DownloadItem, contents: Electron.WebContents) {
  if (item.getSavePath()) return;
  // 기본 제목은 blob 주소다
  // 폴더는 직접 넘긴다. Electron이 기억하게 두면 저장이 한 번 실패한 뒤로는 늘 다운로드 폴더에서 열린다.
  // 있는지는 확인하지 않는다 (끊긴 네트워크 폴더면 여기서 멈춘다). 없으면 저장 창이 다운로드 폴더로 연다
  const saveDir = readSettings().saveDir || app.getPath("downloads");
  item.setSaveDialogOptions({ title: "다른 이름으로 저장", defaultPath: path.join(saveDir, item.getFilename()) });
  const source = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents);
  openSaveDialogs += 1;
  for (const window of BrowserWindow.getAllWindows()) {
    if (window !== source && !window.isDestroyed() && window.isAlwaysOnTop()) {
      window.setAlwaysOnTop(false);
      unpinnedForSaveDialog.add(window);
    }
  }
  if (source && !source.isDestroyed()) {
    if (!source.isAlwaysOnTop()) {
      source.setAlwaysOnTop(true);
      pinnedForSaveDialog.add(source);
    }
    showWindow(source);
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    item.removeListener("updated", onUpdated);
    openSaveDialogs = Math.max(0, openSaveDialogs - 1);
    if (openSaveDialogs > 0) return;
    for (const window of pinnedForSaveDialog) {
      if (!window.isDestroyed()) window.setAlwaysOnTop(false);
    }
    pinnedForSaveDialog.clear();
    for (const window of unpinnedForSaveDialog) {
      if (!window.isDestroyed()) window.setAlwaysOnTop(true);
    }
    unpinnedForSaveDialog.clear();
  };
  // 위치를 고르면 저장 경로가 생긴다 (취소하면 done: cancelled)
  const onUpdated = () => {
    if (item.getSavePath()) close();
  };
  item.on("updated", onUpdated);
  item.once("done", close);
}

function isAppUrl(url: string) {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function isLocalPageUrl(url: string) {
  return url.startsWith(pagesUrlPrefix());
}

/** 받은 파일을 바로 열어도 되는지: 문서·그림·압축 등 알려진 형식만 연다 (그 밖은 폴더에서 보여 준다). 끝의 점·공백은 떼고 본다 */
function isSafeToOpen(filePath: string): boolean {
  const name = path.basename(filePath).replace(/[. ]+$/, "");
  return SAFE_OPEN_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function openExternal(url: string) {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

/**
 * 새 창으로 열려는 링크(채팅 본문 링크·링크 카드는 target=_blank) 처리.
 * - 사내 앱 대화방 주소(/messenger/rooms/{id}·/chat?room={id})는 그 방 창을 연다
 * - 메신저 목록 주소는 목록 창을 앞으로 띄운다
 * - 그 밖의 사내 앱 주소는 업무 창으로 연다 (업무 창에서 눌렀으면 웹의 새 탭처럼 새 업무 창)
 * - 사내 밖 주소는 http·https만 기본 브라우저로 연다
 */
function openLinkFromApp(target: string, from?: BrowserWindow) {
  const roomId = isAppUrl(target) ? appRoomIdOf(target) : null;
  const workPath = isAppUrl(target) ? appWorkPathOf(target) : null;
  if (roomId != null) openRoomWindow(roomId);
  else if (workPath != null && from && workWindows.has(from)) createWorkWindow(workPath, from);
  else if (workPath != null) openWorkWindow(workPath);
  else if (isAppUrl(target) && /^\/(messenger|chat)\/?$/.test(new URL(target).pathname)) showWindow(win);
  else openExternal(target);
}

/** 업무 창에 그대로 둘 주소: 메신저가 아닌 사내 화면과 로그인·비밀번호 화면 (로그아웃·비밀번호 만료 때 웹이 옮긴다). 사내 밖 주소는 keepInApp 이 따로 본다 */
function isWorkWindowUrl(url: string): boolean {
  if (!isAppUrl(url)) return true;
  if (appWorkPathOf(url) != null) return true;
  try {
    return /^\/(login|reset-password|password-change)(\/|$)/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** 사내 앱 주소가 업무 창에서 여는 화면이면 경로(쿼리 포함), 아니면 null */
function appWorkPathOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== APP_ORIGIN || NOT_WORK_PATH.test(parsed.pathname)) return null;
  return parsed.pathname + parsed.search + parsed.hash;
}

/**
 * 메신저·알림에서 업무 창 열기. 이미 열려 있으면 그 화면으로 옮겨 앞으로 띄운다.
 * 메신저 목록 창은 채팅 전용으로 작게 두고, 업무는 넓은 창에서 웹 화면을 그대로 쓴다.
 * @param workPath 열 웹 경로 (/approvals/42 등)
 */
function openWorkWindow(workPath: string) {
  const url = new URL(workPath, APP_ORIGIN).href;
  if (workWindow && !workWindow.isDestroyed()) {
    const current = workWindow.webContents.getURL();
    if (current !== url) {
      showWindow(workWindow);
      // 메일 쓰기·기안 중이면 먼저 묻는다. 나가기를 골랐으면 웹의 이탈 막기에서 다시 묻지 않는다
      if (isComposeUrl(current)) {
        if (!confirmLeave(workWindow)) return;
        forceUnload.add(workWindow);
      }
      void workWindow.loadURL(url);
    }
    showWindow(workWindow);
    return;
  }
  workWindow = createWorkWindow(workPath);
}

/**
 * 업무 창 하나를 만든다.
 * @param from 새 창을 연 업무 창 — 같은 크기로 조금 비켜 놓는다
 */
function createWorkWindow(workPath: string, from?: BrowserWindow): BrowserWindow {
  const base = from ?? win;
  const area = screen.getDisplayMatching(base && !base.isDestroyed() ? base.getBounds() : screen.getPrimaryDisplay().bounds).workArea;
  const near = from && !from.isDestroyed() ? from.getNormalBounds() : null;
  const width = Math.min(near?.width ?? WORK_SIZE.width, area.width);
  const height = Math.min(near?.height ?? WORK_SIZE.height, area.height);
  const place = (start: number, room: number, size: number, beside?: number) =>
    beside == null ? Math.round(start + (room - size) / 2) : Math.max(start, Math.min(beside + WORK_WINDOW_CASCADE_PX, start + room - size));
  const window = createAppWindow(
    {
      width,
      height,
      x: place(area.x, area.width, width, near?.x),
      y: place(area.y, area.height, height, near?.y),
      minWidth: 720,
      minHeight: 520,
      title: APP_NAME,
    },
    new URL(workPath, APP_ORIGIN).href,
  );
  workWindows.add(window);
  setTimeout(() => reveal(window), ROOM_REVEAL_FALLBACK_MS);
  window.on("closed", () => {
    workWindows.delete(window);
    // 다른 업무 창이 남아 있으면 다음부터 그 창에 띄운다
    if (workWindow === window) workWindow = [...workWindows].at(-1) ?? null;
  });
  // 마우스 옆 단추(뒤로·앞으로)
  window.on("app-command", (_event, command) => {
    if (command === "browser-backward") goInHistory(window, "back");
    else if (command === "browser-forward") goInHistory(window, "forward");
  });
  return window;
}

/** 업무 창 뒤로·앞으로 (브라우저와 같게. 작성 중이면 웹의 이탈 막기가 먼저 묻는다) */
function goInHistory(window: BrowserWindow, to: "back" | "forward") {
  const history = window.webContents.navigationHistory;
  if (to === "back" && history.canGoBack()) history.goBack();
  if (to === "forward" && history.canGoForward()) history.goForward();
}

/** 업무 창에서 브라우저처럼 쓰는 단축키: Alt+←·→ 뒤로·앞으로, F5·Ctrl+R 새로고침, Ctrl+P 인쇄, Ctrl+F 글자 찾기. 처리했으면 true */
function handleWorkShortcut(window: BrowserWindow, input: Electron.Input): boolean {
  if (!workWindows.has(window)) return false;
  if (input.alt && !input.control && !input.shift && input.code === "ArrowLeft") goInHistory(window, "back");
  else if (input.alt && !input.control && !input.shift && input.code === "ArrowRight") goInHistory(window, "forward");
  else if (input.code === "F5" || (input.control && !input.alt && !input.shift && input.code === "KeyR")) window.webContents.reload();
  else if (input.control && !input.alt && !input.shift && input.code === "KeyP") window.webContents.print();
  else if (input.control && !input.alt && !input.shift && input.code === "KeyF") openFindBar(window, handleKeyDown);
  else return false;
  return true;
}

/**
 * 창 단축키. Ctrl+W = 창 닫기. 개발 실행에서만 Ctrl+Shift+I 개발자 도구.
 * 한글 입력 상태에서는 key가 "ㅈ"이 되므로 자판 위치(code)로 본다
 */
function handleKeyDown(window: BrowserWindow, event: Electron.Event, input: Electron.Input) {
  if (input.type !== "keyDown") return;
  if (handleWorkShortcut(window, input)) {
    event.preventDefault();
    return;
  }
  if (!input.control) return;
  if (input.code === "KeyW" && !input.shift && !input.alt) {
    event.preventDefault();
    window.close();
  } else if (input.code === "KeyN" && !input.shift && !input.alt) {
    event.preventDefault();
    openNewRoomWindow();
  } else if (input.code === "Tab" && !input.alt) {
    event.preventDefault();
    focusNextChatWindow(window, input.shift);
  } else if (input.code === "KeyI" && input.shift && !app.isPackaged) {
    event.preventDefault();
    window.webContents.toggleDevTools();
  }
}

/** 사내 앱 주소가 대화방이면 방 ID, 아니면 null */
function appRoomIdOf(url: string): number | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const fromPath = /^\/messenger\/rooms\/(\d+)\/?$/.exec(parsed.pathname)?.[1];
  const fromQuery = /^\/chat\/?$/.test(parsed.pathname) ? parsed.searchParams.get("room") : null;
  const id = Number(fromPath ?? fromQuery);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** 알림 객체를 잡아 둔다. 눌렀거나 닫히면 놓고, 너무 많으면 오래된 것부터 놓는다 */
function keepNotification(notification: Notification) {
  activeNotifications.add(notification);
  notification.once("click", () => activeNotifications.delete(notification));
  while (activeNotifications.size > MAX_KEPT_NOTIFICATIONS) {
    const oldest = activeNotifications.values().next().value;
    if (!oldest) break;
    activeNotifications.delete(oldest);
  }
}

/**
 * 업무 창에 열 경로를 사내 주소로 풀어 본다 (".."·인코딩으로 메신저 화면을 가리키지 않게).
 * @return pathname+search+hash, 사내 주소가 아니거나 채팅 화면이면 null
 */
function workTargetOf(raw: string): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//")) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, APP_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== APP_ORIGIN || /^\/(messenger|chat)(\/|$)/.test(parsed.pathname)) return null;
  return parsed.pathname + parsed.search + parsed.hash;
}

/** 작성 화면 (떠나기 전에 묻는다. 메일 쓰기는 웹이 이탈 막기를 걸지 않아 PC 프로그램이 직접 묻는다) */
function isComposeUrl(url: string): boolean {
  try {
    return /^\/(mail\/new|approvals\/new)(\/|$)/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** 사내 화면 안 iframe으로 띄워도 되는 바깥 주소 (Office 문서 미리보기) */
function isEmbeddableHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return EMBEDDABLE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  } catch {
    return false;
  }
}

/** 작성 중인 화면을 떠날지 묻는다 (나가기면 true) */
function confirmLeave(window: BrowserWindow): boolean {
  const choice = dialog.showMessageBoxSync(window, {
    type: "question",
    title: APP_NAME,
    message: "작성 중인 내용이 있습니다.",
    detail: "나가면 저장하지 않은 내용은 사라집니다.",
    buttons: ["나가기", "계속 쓰기"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return choice === 0;
}

/**
 * 로그아웃됨: 다른 창은 묻지 않고 닫고(쓰던 내용 확인 없이), 목록 창은 로그인 화면으로.
 * @param from 로그인 화면으로 간 창
 */
/**
 * Windows 시작 시 실제로 실행되는지. 작업 관리자 "시작 앱"에서 끄면 등록(Run)은 남고 실행만 막히므로 그 기록까지 본다.
 * 켜기는 그 막힘도 함께 푼다 (login-item.ts: 한글 경로라 Electron 기능 대신 레지스트리를 직접 쓴다)
 */
function launchesAtLogin() {
  return readLaunchAtLogin(loginItemName);
}

function isLoginUrl(url: string) {
  return isAppUrl(url) && new URL(url).pathname.startsWith("/login");
}

function signedOut(from: BrowserWindow) {
  for (const window of allWindows()) {
    if (window === win) continue;
    forceUnload.add(window);
    window.close();
  }
  setBadge(0);
  // 알림창에 남은 앞 사람의 알림은 눌러도 아무것도 열지 않는다
  for (const notification of activeNotifications) notification.removeAllListeners("click");
  activeNotifications.clear();
  for (const roomId of [...roomNotifications.keys()]) closeRoomNotification(roomId);
  if (from !== win && win && !win.isDestroyed() && !new URL(win.webContents.getURL() || APP_URL).pathname.startsWith("/login")) {
    void win.loadURL(APP_URL);
  }
  // 트레이에만 있는 동안(자동 실행·창 닫음) 로그인이 풀리면 알림이 멈추므로 로그인 화면을 보여 준다
  if (win && !win.isDestroyed() && !win.isVisible() && revealed.has(win)) showWindow(win);
}

/** 메인·방·미리보기 창 (웹 화면을 띄우는 창) */
function allWindows(): BrowserWindow[] {
  return [win, ...roomWindows.values(), viewerWindow, ...workWindows, ...toolWindows.values()].filter((w): w is BrowserWindow => w != null && !w.isDestroyed());
}

/** 제목 표시줄 없는 창의 공통 설정. 창 테두리·그림자·Windows 11 둥근 모서리·크기 조절은 유지된다 */
function framelessOptions(): BrowserWindowConstructorOptions {
  return {
    titleBarStyle: "hidden",
    show: false,
    icon: iconPath("icon.png"),
    backgroundColor: SURFACE_COLOR,
    autoHideMenuBar: true,
  };
}

/** 메인·방 창 공통: 보안 설정, 외부 링크, 오프라인 재시도, 우클릭 메뉴, 단축키, 창 상태 전달 */
function createAppWindow(options: BrowserWindowConstructorOptions, url: string): BrowserWindow {
  const window = new BrowserWindow({
    minWidth: 360,
    minHeight: 420,
    ...framelessOptions(),
    ...options,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // 첨부 PDF 미리보기(iframe)용 내장 뷰어
      plugins: true,
    },
  });

  // 허용 출처 밖으로 이동·리디렉션은 막고 기본 브라우저로 (로컬 화면은 loadFile로만 연다). 창 자체(main frame)만 본다
  const keepInApp = (event: Electron.Event, target: string) => {
    if (isAppUrl(target)) return;
    event.preventDefault();
    openExternal(target);
  };
  window.webContents.on("will-navigate", (event, target) => {
    keepInApp(event, target);
    if (!event.defaultPrevented && workWindows.has(window) && !isWorkWindowUrl(target)) {
      event.preventDefault();
      openLinkFromApp(target);
    }
  });
  // 채팅은 메신저 창이 맡는다: 업무 창이 웹 안 이동(주소만 바꾸는 이동)으로 채팅에 가면 되돌리고 메신저 창을 연다
  window.webContents.on("did-navigate-in-page", (_event, target, isMainFrame) => {
    if (!isMainFrame || !workWindows.has(window) || isWorkWindowUrl(target)) return;
    openLinkFromApp(target);
    const history = window.webContents.navigationHistory;
    if (history.canGoBack()) history.goBack();
    else void window.loadURL(new URL(WORK_HOME_PATH, APP_ORIGIN).href);
  });
  window.webContents.on("will-redirect", (event, target, _isInPlace, isMainFrame) => {
    if (isMainFrame) keepInApp(event, target);
  });
  // 사내 화면에 바로 들어 있는 iframe(메일 본문·문서 칸 등)이 사내 밖 웹 주소로 가려 하면 막고 기본 브라우저로.
  // Office 미리보기(view.officeapps.live.com)와 그 안쪽 frame, 첨부 미리보기(blob 등)는 그대로 둔다
  window.webContents.on("will-frame-navigate", (details) => {
    if (details.isMainFrame || !/^https?:/i.test(details.url) || isAppUrl(details.url)) return;
    if (isEmbeddableHost(details.url)) return;
    const parentUrl = details.frame?.parent?.url;
    if (!parentUrl || !isAppUrl(parentUrl)) return;
    details.preventDefault();
    openExternal(details.url);
  });
  // 웹이 "작성 중 이탈 막기"를 걸면 묻는다 (Electron은 묻지 않고 막기만 한다). 종료·로그아웃 중이면 묻지 않고 나간다
  window.webContents.on("will-prevent-unload", (event) => {
    if (quitting || forceUnload.has(window)) {
      forceUnload.delete(window);
      event.preventDefault();
      return;
    }
    if (confirmLeave(window)) event.preventDefault();
  });
  // 옮긴 뒤에는 다시 묻는다. 이탈 막기가 걸리지 않은 빈 화면에서 옮기면 위에서 지워지지 않아, 다음에 쓰던 글이 묻지 않고 사라진다
  window.webContents.on("did-navigate", () => forceUnload.delete(window));
  // 웹이 직접 새 창을 띄우지는 않는다. 주소에 맞는 창(방·목록·업무)이나 기본 브라우저로 연다 (openLinkFromApp)
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openLinkFromApp(target, window);
    return { action: "deny" };
  });

  // 서버에 닿지 않으면 안내 화면을 띄우고 주기적으로 다시 시도 (마지막으로 열려던 사내 화면으로, 재시도는 하나만)
  let retryTimer: NodeJS.Timeout | null = null;
  window.webContents.on("did-fail-load", (_event, errorCode, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 /* ABORTED */) return;
    const retryUrl = isAppUrl(failedUrl) ? failedUrl : url;
    void window.loadFile(pagePath("offline.html"));
    reveal(window);
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!window.isDestroyed()) void window.loadURL(retryUrl);
    }, RELOAD_RETRY_MS);
  });

  // 화면 프로세스가 죽으면(메모리 부족·GPU 등) 다시 띄운다. 목록 창이 죽으면 알림이 모두 멈추기 때문이다.
  // 1분 안에 3번 넘게 죽으면 더 띄우지 않는다
  let lastAppUrl = url;
  window.webContents.on("did-navigate", (_event, target) => {
    if (isAppUrl(target)) lastAppUrl = target;
  });
  // 화면이 바뀌거나 닫히거나 죽으면 받던 것도 끝난 것이다
  const contentsId = window.webContents.id;
  const stopFetching = () => fetchingContents.delete(contentsId);
  window.webContents.on("did-navigate", stopFetching);
  window.webContents.on("render-process-gone", stopFetching);
  window.webContents.once("destroyed", stopFetching);
  const crashes: number[] = [];
  window.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit" || window.isDestroyed()) return;
    const now = Date.now();
    while (crashes.length > 0 && now - crashes[0] > CRASH_WINDOW_MS) crashes.shift();
    crashes.push(now);
    if (crashes.length > CRASH_RELOAD_LIMIT) return;
    setTimeout(() => {
      if (!window.isDestroyed()) void window.loadURL(window === win ? APP_URL : lastAppUrl);
    }, CRASH_RELOAD_DELAY_MS);
  });

  // 어느 창이든 로그인 화면으로 가면(로그아웃·세션 만료·비밀번호 변경) 다른 창을 닫고 목록 창도 로그인 화면으로
  const onLoginPage = (_event: unknown, target: string) => {
    if (!isLoginUrl(target)) return;
    signedOut(window);
  };
  window.webContents.on("did-navigate", onLoginPage);
  window.webContents.on("did-navigate-in-page", onLoginPage);

  // 텍스트 선택·입력창 우클릭 메뉴 (Electron은 기본 메뉴가 없다)
  window.webContents.on("context-menu", (_event, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.isEditable) {
      items.push({ role: "cut", label: "잘라내기" }, { role: "copy", label: "복사" }, { role: "paste", label: "붙여넣기" });
      items.push({ type: "separator" }, { role: "selectAll", label: "전체 선택" });
    } else if (params.selectionText) {
      items.push({ role: "copy", label: "복사" });
    }
    // 이미지(첨부 미리보기·메일 본문 등) 우클릭 = 클립보드로 복사. 원본 크기 그대로 복사한다 (확대·축소 무관)
    if (params.mediaType === "image" && params.hasImageContents) {
      if (items.length > 0) items.push({ type: "separator" });
      items.push({ label: "이미지 복사", click: () => window.webContents.copyImageAt(params.x, params.y) });
    }
    if (params.linkURL && /^https?:/i.test(params.linkURL)) {
      items.push({ label: "링크 열기", click: () => openLinkFromApp(params.linkURL) });
      const workPath = appWorkPathOf(params.linkURL);
      if (workPath != null && workWindows.has(window)) {
        items.push({ label: "새 창으로 열기", click: () => createWorkWindow(workPath, window) });
      }
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window });
  });

  window.webContents.on("before-input-event", (event, input) => handleKeyDown(window, event, input));

  // 손가락 확대(핀치) 막기. 글자 크기는 설정의 화면 배율로만 바꾼다
  void window.webContents.setVisualZoomLevelLimits(1, 1);

  // 화면을 새로 불러오면 현재 자리비움 상태·창 상태·배율을 다시 맞춘다
  window.webContents.on("did-finish-load", () => {
    window.webContents.setZoomFactor(readPreferences().zoom);
    window.webContents.send(IPC.idle, idle);
    sendWindowState(window);
  });
  // 창이 닫히는 도중에도 focus·blur가 올 수 있다 (이미 파괴된 창을 건드리면 메인 프로세스 오류)
  window.on("focus", () => {
    if (!window.isDestroyed()) window.flashFrame(false);
  });
  const syncState = () => sendWindowState(window);
  window.on("maximize", syncState);
  window.on("unmaximize", syncState);
  window.on("restore", syncState);
  window.on("focus", syncState);
  window.on("blur", syncState);
  window.on("always-on-top-changed", syncState);

  void window.loadURL(url);
  return window;
}

function windowState(window: BrowserWindow) {
  // 저장 위치 창 때문에 잠시 바꾼 고정은 원래대로 알린다 (핀 단추가 깜빡이지 않게)
  const pinned = unpinnedForSaveDialog.has(window) || (window.isAlwaysOnTop() && !pinnedForSaveDialog.has(window));
  return { maximized: window.isMaximized(), pinned, focused: window.isFocused() };
}

function sendWindowState(window: BrowserWindow) {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send(IPC.windowState, windowState(window));
}

/** 시작 화면: 목록 창이 서버에서 화면을 받아 그릴 때까지 띄워 둔다 (빈 창·로딩 글자 대신) */
function createSplash() {
  splash = new BrowserWindow({
    width: 300,
    height: 340,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    center: true,
    icon: iconPath("icon.png"),
    backgroundColor: SURFACE_COLOR,
    title: APP_NAME,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  splash.once("ready-to-show", () => splash?.show());
  splash.on("closed", () => {
    splash = null;
  });
  void splash.loadFile(pagePath("splash.html"));
}

function closeSplash() {
  if (splash && !splash.isDestroyed()) splash.close();
}

/** 창을 처음 띄운다. 웹의 준비 신호(appReady)·연결 실패·대체 시간 중 먼저 오는 쪽에서 한 번만 */
function reveal(window: BrowserWindow) {
  if (window.isDestroyed() || revealed.has(window)) return;
  revealed.add(window);
  if (window === win) {
    closeSplash();
    // 자동 실행은 트레이에만 둔다. 다만 로그인이 풀려 있으면 알림을 받을 수 없으니 로그인 화면을 띄운다
    if (startHidden && !isLoginUrl(window.webContents.getURL())) return;
    if (readSettings().maximized) window.maximize();
    showWindow(window);
    return;
  }
  showWindow(window);
}

function createMainWindow() {
  const settings = readSettings();
  win = createAppWindow({ ...initialBounds(), title: APP_NAME }, APP_URL);
  if (settings.mainPinned) win.setAlwaysOnTop(true);
  trackWindowState(win);

  const main = win;
  setTimeout(() => reveal(main), MAIN_REVEAL_FALLBACK_MS);

  // 닫기 = 트레이로 숨김 (설정에서 "닫으면 종료"를 고르면 종료)
  win.on("close", (event) => {
    if (quitting) return;
    if (!readPreferences().closeToTray) {
      quitting = true;
      app.quit();
      return;
    }
    event.preventDefault();
    win?.hide();
    if (!readSettings().trayHintShown) {
      writeSettings({ trayHintShown: true });
      new Notification({
        title: APP_NAME,
        body: "트레이에서 계속 실행 중입니다. 종료하려면 트레이 아이콘을 우클릭하세요.",
      }).show();
    }
  });
}

/** 방 창 열기 (이미 열려 있으면 앞으로). seq를 주면 그 메시지로 이동 */
function openRoomWindow(roomId: number, seq?: number) {
  const existing = roomWindows.get(roomId);
  if (existing && !existing.isDestroyed()) {
    showWindow(existing);
    if (seq != null) existing.webContents.send(IPC.jumpToMessage, seq);
    return;
  }
  const bounds = fitToWorkArea({ ...roomWindowSize(), ...cascadePosition() });
  const room = createAppWindow({ ...bounds, title: APP_NAME }, roomUrl(roomId, seq));
  roomWindows.set(roomId, room);
  trackRoomWindowSize(room);
  setTimeout(() => reveal(room), ROOM_REVEAL_FALLBACK_MS);
  room.on("closed", () => roomWindows.delete(roomId));
}

/** 첨부 미리보기 창 열기. 이미 열려 있으면 그 창에 새 첨부를 띄운다. 마우스가 있는 화면 가운데에 연다 */
function openViewerWindow(query: URLSearchParams) {
  const url = viewerUrl(query);
  // 창 제목 = 파일명 (웹은 페이지 제목을 "V WORKS"로 덮어쓰므로 여기서 고정한다)
  const title = query.get("name") || APP_NAME;
  if (viewerWindow && !viewerWindow.isDestroyed()) {
    viewerWindow.setTitle(title);
    void viewerWindow.loadURL(url);
    showWindow(viewerWindow);
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const saved = viewerWindowSize();
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  const viewer = createAppWindow(
    {
      width,
      height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      minHeight: 320,
      title,
      backgroundColor: VIEWER_COLOR,
    },
    url,
  );
  viewerWindow = viewer;
  viewer.on("page-title-updated", (event) => event.preventDefault());
  trackViewerWindowSize(viewer);
  setTimeout(() => reveal(viewer), ROOM_REVEAL_FALLBACK_MS);
  viewer.on("closed", () => {
    if (viewerWindow === viewer) viewerWindow = null;
  });
}

/**
 * 도구 창 열기 (새 대화·방 정보·초대). 종류마다 하나만 두고, 이미 열려 있으면 앞으로(주소가 다르면 바꾼다).
 * 요청한 창(없으면 목록 창) 가운데 위에 연다.
 */
function openToolWindow(kind: ToolKind, url: string, near?: BrowserWindow | null) {
  const existing = toolWindows.get(kind);
  if (existing && !existing.isDestroyed()) {
    if (existing.webContents.getURL() !== url) void existing.loadURL(url);
    showWindow(existing);
    return;
  }
  const { width, height } = TOOL_SIZES[kind];
  const position: { x?: number; y?: number } = {};
  const anchor = near && !near.isDestroyed() && near.isVisible() ? near : win;
  if (anchor && !anchor.isDestroyed() && anchor.isVisible()) {
    const bounds = anchor.getBounds();
    position.x = Math.round(bounds.x + (bounds.width - width) / 2);
    position.y = Math.round(bounds.y + Math.max(0, (bounds.height - height) / 2));
  }
  const window = createAppWindow({ width, height, ...position, minHeight: 480, title: APP_NAME }, url);
  toolWindows.set(kind, window);
  setTimeout(() => reveal(window), ROOM_REVEAL_FALLBACK_MS);
  window.on("closed", () => {
    if (toolWindows.get(kind) === window) toolWindows.delete(kind);
  });
}

function openNewRoomWindow() {
  openToolWindow("new-room", NEW_ROOM_URL);
}

/** Ctrl+Tab: 목록·방 창 사이를 차례로 옮겨 다닌다 (Shift면 거꾸로) */
function focusNextChatWindow(from: BrowserWindow, backward: boolean) {
  const order = [win, ...roomWindows.values()].filter(
    (w): w is BrowserWindow => w != null && !w.isDestroyed() && w.isVisible(),
  );
  if (order.length < 2) return;
  const index = order.indexOf(from);
  const next = order[(index + (backward ? -1 : 1) + order.length) % order.length];
  showWindow(next);
}

/** 미리보기 창 요청 검증 → 창 주소 쿼리 */
function viewerQuery(payload: unknown): URLSearchParams | null {
  if (payload == null || typeof payload !== "object") return null;
  const target = payload as Record<string, unknown>;
  const roomId = Number(target.roomId);
  const attachmentId = Number(target.attachmentId);
  if (!Number.isInteger(roomId) || roomId <= 0 || !Number.isInteger(attachmentId) || attachmentId <= 0) return null;
  const text = (value: unknown, max: number) => String(value ?? "").slice(0, max);
  return new URLSearchParams({
    room: String(roomId),
    id: String(attachmentId),
    name: text(target.fileName, 255),
    ext: text(target.ext, 20),
    mime: text(target.mime, 100),
    size: String(Math.max(0, Number(target.sizeBytes) || 0)),
    preview: target.previewable === true ? "1" : "0",
    by: text(target.senderName, 100),
    at: text(target.createdAt, 40),
  });
}

/** 마지막으로 연 방 창(없으면 메인 창) 옆으로 비켜 놓는다 */
/** 창이 화면(작업 영역) 밖으로 나가지 않게 크기·위치를 맞춘다 (모니터 오른쪽 끝·큰 모니터에서 저장한 크기) */
function fitToWorkArea(bounds: { width: number; height: number; x?: number; y?: number }) {
  const anchor = bounds.x != null && bounds.y != null
    ? screen.getDisplayMatching({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = anchor.workArea;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  if (bounds.x == null || bounds.y == null) return { width, height };
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  return { width, height, x, y };
}

function cascadePosition(): { x?: number; y?: number } {
  const last = [...roomWindows.values()].filter((w) => !w.isDestroyed()).pop() ?? win;
  if (!last || last.isDestroyed() || !last.isVisible()) return {};
  const [x, y] = last.getPosition();
  if (last === win) {
    const [width] = last.getSize();
    return { x: x + width + 8, y };
  }
  return { x: x + ROOM_WINDOW_CASCADE_PX, y: y + ROOM_WINDOW_CASCADE_PX };
}

/** 설정 창 (앱 안 로컬 화면). 하나만 띄운다 */
function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    showWindow(settingsWindow);
    return;
  }
  settingsWindow = new BrowserWindow({
    ...framelessOptions(),
    width: 400,
    height: 660,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    title: `${APP_NAME} 설정`,
    parent: win && win.isVisible() ? win : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const window = settingsWindow;
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && (input.key === "Escape" || (input.control && input.code === "KeyW"))) {
      event.preventDefault();
      window.close();
    }
  });
  window.on("focus", () => sendWindowState(window));
  window.on("blur", () => sendWindowState(window));
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    settingsWindow = null;
  });
  void window.loadFile(pagePath("settings.html"));
}

function showWindow(window: BrowserWindow | null | undefined) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** 작업표시줄 오버레이(안 읽음 숫자, 10 이상은 9+)·트레이 아이콘·툴팁 */
type BadgeImage = { scaleFactor: number; dataURL: string };

/** preload가 Windows 글꼴로 배율별로 그린 배지. 없거나 이상하면 미리 만든 그림(1~9, 9+) */
function badgeOverlay(count: number, images: BadgeImage[]): NativeImage {
  const image = nativeImage.createEmpty();
  for (const { scaleFactor, dataURL } of images) {
    if (typeof dataURL === "string" && dataURL.startsWith("data:image/png;base64,") && dataURL.length < 64_000) {
      image.addRepresentation({ scaleFactor: Number(scaleFactor) || 1, dataURL });
    }
  }
  if (!image.isEmpty()) return image;
  return nativeImage.createFromPath(iconPath(count > 9 ? "overlay-9plus.png" : `overlay-${count}.png`));
}

function setBadge(count: number, images: BadgeImage[] = []) {
  unreadCount = count;
  if (win && !win.isDestroyed()) {
    win.setOverlayIcon(count > 0 ? badgeOverlay(count, images) : null, count > 0 ? `안 읽은 메시지 ${count}` : "");
  }
  refreshTray();
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath("tray.png")));
  tray.on("click", () => showWindow(win));
  refreshTray();
}

function refreshTray() {
  if (!tray) return;
  const preferences = readPreferences();
  tray.setImage(nativeImage.createFromPath(iconPath(unreadCount > 0 ? "tray-unread.png" : "tray.png")));
  tray.setToolTip(unreadCount > 0 ? `${APP_NAME} · 안 읽은 메시지 ${unreadCount}` : APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "열기", click: () => showWindow(win) },
      { label: "설정", click: openSettingsWindow },
      { type: "separator" },
      {
        label: "알림 끄기",
        type: "checkbox",
        checked: !preferences.notify,
        click: (item) => {
          writePreferences({ notify: !item.checked });
          refreshTray();
        },
      },
      { type: "separator" },
      { label: `버전 ${app.getVersion()}`, enabled: false },
      readyUpdateVersion
        ? { label: `업데이트 적용하고 다시 시작 (${readyUpdateVersion})`, click: installUpdateNow }
        : { label: "업데이트 확인", enabled: app.isPackaged, click: checkUpdateNow },
      { type: "separator" },
      {
        label: "종료",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

/** 우리 창(메인·방)이 허용 출처에서 보낸 IPC만 받는다 */
function fromApp(event: IpcMainEvent | IpcMainInvokeEvent) {
  const url = event.senderFrame?.url ?? "";
  return allWindows().some((w) => w.webContents === event.sender) && isAppUrl(url);
}

function fromMainWindow(event: IpcMainEvent) {
  return fromApp(event) && event.sender === win?.webContents;
}

function fromSettings(event: IpcMainEvent | IpcMainInvokeEvent) {
  return settingsWindow != null && !settingsWindow.isDestroyed() && event.sender === settingsWindow.webContents;
}

/** 창 버튼: 우리 창이 웹 화면이나 앱 안 로컬 화면(연결 대기·설정)에서 보낸 것만 */
function controlledWindow(event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null {
  const url = event.senderFrame?.url ?? "";
  if (!isAppUrl(url) && !isLocalPageUrl(url)) return null;
  const window = BrowserWindow.fromWebContents(event.sender);
  const ours = window != null && (allWindows().includes(window) || window === settingsWindow);
  return ours && !window.isDestroyed() ? window : null;
}

type AccountResponse = { id: number; ok: boolean; data?: unknown; reason?: string };
const accountRequests = new Map<number, (response: AccountResponse) => void>();
let accountRequestSeq = 0;

/**
 * 계정 설정(업무 알림 등)은 서버에 있어 로그인한 목록 창(웹)에 맡긴다. 설정 창은 로컬 화면이라 로그인 정보가 없다.
 * @param action 맡길 동작
 * @param payload 동작 값
 * @return 웹이 돌려준 결과. 목록 창이 없거나 로그인 전·응답 없음이면 ok=false
 */
function askMainWindow(action: AccountAction, payload: unknown): Promise<AccountResponse> {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) {
      resolve({ id: 0, ok: false, reason: "unavailable" });
      return;
    }
    const id = ++accountRequestSeq;
    const timer = setTimeout(() => {
      accountRequests.delete(id);
      resolve({ id, ok: false, reason: "timeout" });
    }, ACCOUNT_REQUEST_TIMEOUT_MS);
    accountRequests.set(id, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    win.webContents.send(IPC.accountRequest, { id, action, payload });
  });
}

/** @param hiddenBody 미리보기를 끈 때 내용 대신 보일 글 (채팅은 "새 메시지가 있습니다.") */
function notificationContent(payload: { title: string; body: string }, hiddenBody = "새 메시지가 있습니다.") {
  return readPreferences().preview
    ? { title: payload.title, body: payload.body }
    : { title: APP_NAME, body: hiddenBody };
}

/** 결재·메일 등 알림을 미리보기 없이 보일 때의 글 (열 화면 경로로 종류를 가린다) */
function linkAlertBody(workPath: string | null): string {
  const pathname = workPath?.split(/[?#]/)[0] ?? "";
  if (/^\/mail(\/|$)/.test(pathname)) return "새 메일이 있습니다.";
  if (/^\/approvals(\/|$)/.test(pathname)) return "새 결재 알림이 있습니다.";
  if (/^\/calendar(\/|$)/.test(pathname)) return "새 일정 알림이 있습니다.";
  return "새 알림이 있습니다.";
}

function registerIpc() {
  // 알림은 메인(목록) 창만 요청한다. 해당 방 창을 보고 있으면 알림 대신 아무것도 하지 않는다
  ipcMain.on(IPC.notify, (event, payload: { title: string; body: string; roomId: number }) => {
    if (!fromMainWindow(event)) return;
    const room = roomWindows.get(payload.roomId);
    if (room && !room.isDestroyed() && room.isVisible() && room.isFocused()) return;
    if (room && !room.isDestroyed() && room.isVisible()) room.flashFrame(true);
    else if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
    const preferences = readPreferences();
    if (!preferences.notify || !Notification.isSupported()) return;
    const notification = new Notification({
      ...notificationContent(payload),
      icon: iconPath("icon.png"),
      silent: !preferences.sound,
    });
    keepNotification(notification);
    notification.on("click", () => {
      if (Number.isFinite(payload.roomId)) openRoomWindow(payload.roomId);
      else showWindow(win);
    });
    // Windows는 팝업이 시간이 지나 알림 센터로 들어갈 때도 close를 보낸다. 방 알림(roomNotifications)은 그대로 잡고 있어야
    // 다음 알림이 바꿔 끼우고 읽었을 때 알림 센터에서 지울 수 있다
    notification.on("close", () => activeNotifications.delete(notification));
    closeRoomNotification(payload.roomId);
    roomNotifications.set(payload.roomId, notification);
    notification.show();
  });

  // 다른 기기(웹·앱)에서 그 방을 읽었으면 남아 있는 알림을 지운다
  ipcMain.on(IPC.clearRoomNotification, (event, roomId: number) => {
    if (!fromMainWindow(event) || !Number.isFinite(roomId)) return;
    closeRoomNotification(roomId);
  });

  // 결재·메일 등 알림 (0.5.0+). 누르면 업무 창에서 그 화면을 연다 (경로가 없으면 목록 창)
  ipcMain.on(IPC.notifyLink, (event, payload: { title: string; body: string; path: string }) => {
    if (!fromMainWindow(event)) return;
    if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
    const preferences = readPreferences();
    if (!preferences.notify || !Notification.isSupported()) return;
    // 사내 앱 안 경로만, 채팅 화면은 업무 창에 띄우지 않는다 (풀어 본 경로로 판단)
    const normalized = workTargetOf(payload?.path);
    const target = normalized ? appWorkPathOf(APP_ORIGIN + normalized) : null;
    const notification = new Notification({
      ...notificationContent(payload, linkAlertBody(normalized)),
      icon: iconPath("icon.png"),
      silent: !preferences.sound,
    });
    keepNotification(notification);
    notification.on("click", () => {
      if (target) openWorkWindow(target);
      else if (normalized) openExternal(new URL(normalized, APP_ORIGIN).href);
      else showWindow(win);
    });
    notification.on("close", () => activeNotifications.delete(notification));
    notification.show();
  });

  // 목록 창 왼쪽 업무 단추 → 업무 창 (0.5.0+)
  ipcMain.on(IPC.openWorkWindow, (event, workPath: string) => {
    if (!fromApp(event) || typeof workPath !== "string") return;
    const normalized = workTargetOf(workPath);
    const target = normalized ? appWorkPathOf(APP_ORIGIN + normalized) : null;
    if (target != null) openWorkWindow(target);
  });

  // 0.4.3+ preload는 { count, images }, 이전 형식은 숫자만
  ipcMain.on(IPC.setBadge, (event, payload: number | { count: number; images?: BadgeImage[] }) => {
    if (!fromMainWindow(event)) return;
    const count = Math.max(0, Math.floor(Number(typeof payload === "number" ? payload : payload?.count) || 0));
    const images = typeof payload === "object" && Array.isArray(payload?.images) ? payload.images.slice(0, 8) : [];
    setBadge(count, images);
  });

  ipcMain.on(IPC.flashFrame, (event) => {
    if (!fromApp(event)) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && !window.isFocused()) window.flashFrame(true);
  });

  // 0.2.x 웹은 방 ID 숫자만, 0.3.0+는 { roomId, seq }를 보낸다
  ipcMain.on(IPC.openRoomWindow, (event, payload: number | { roomId: number; seq?: number }) => {
    if (!fromApp(event)) return;
    const roomId = typeof payload === "number" ? payload : payload?.roomId;
    const seq = typeof payload === "object" && Number.isInteger(payload?.seq) ? payload.seq : undefined;
    if (!Number.isInteger(roomId) || roomId <= 0) return;
    openRoomWindow(roomId, seq != null && seq > 0 ? seq : undefined);
  });

  ipcMain.on(IPC.openNewRoomWindow, (event) => {
    if (fromApp(event)) openNewRoomWindow();
  });

  ipcMain.on(IPC.openRoomInfoWindow, (event, roomId: unknown) => {
    if (!fromApp(event) || !Number.isInteger(roomId) || (roomId as number) <= 0) return;
    openToolWindow("room-info", roomInfoUrl(roomId as number), BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.on(IPC.openInviteWindow, (event, roomId: unknown) => {
    if (!fromApp(event) || !Number.isInteger(roomId) || (roomId as number) <= 0) return;
    openToolWindow("invite", inviteUrl(roomId as number), BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.on(IPC.openViewerWindow, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    const query = viewerQuery(payload);
    if (query) openViewerWindow(query);
  });

  ipcMain.handle(IPC.downloadOpen, async (event, id: unknown) => {
    const savePath = fromApp(event) && typeof id === "string" ? savedDownloads.get(id) : undefined;
    if (!savePath || !fs.existsSync(savePath)) return false;
    if (!isSafeToOpen(savePath)) {
      shell.showItemInFolder(savePath);
      return true;
    }
    // 연결된 프로그램이 없으면 오류 문자열이 온다
    return (await shell.openPath(savePath)) === "";
  });

  ipcMain.handle(IPC.downloadShow, (event, id: unknown) => {
    const savePath = fromApp(event) && typeof id === "string" ? savedDownloads.get(id) : undefined;
    if (!savePath || !fs.existsSync(savePath)) return false;
    shell.showItemInFolder(savePath);
    return true;
  });

  ipcMain.on(IPC.downloadBusy, (event, busy: unknown) => {
    if (!fromApp(event)) return;
    if (busy === true) fetchingContents.add(event.sender.id);
    else fetchingContents.delete(event.sender.id);
  });

  ipcMain.handle(IPC.getVersion, (event) => (fromApp(event) || fromSettings(event) ? app.getVersion() : ""));
  // 내려받아 둔 업데이트 버전 (없으면 null). 웹이 설정 톱니바퀴에 배지를 붙인다 (0.5.1+)
  ipcMain.handle(IPC.getUpdateReady, (event) => (fromApp(event) ? readyUpdateVersion : null));
  ipcMain.on(IPC.installUpdate, (event) => {
    if (fromApp(event)) installUpdateNow();
  });

  ipcMain.on(IPC.appReady, (event) => {
    if (!fromApp(event)) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) reveal(window);
  });

  ipcMain.on(IPC.openSettings, (event) => {
    if (fromApp(event)) openSettingsWindow();
  });

  // —— 창 버튼 (웹이 그리는 제목 표시줄) ——
  ipcMain.on(IPC.windowMinimize, (event) => controlledWindow(event)?.minimize());
  ipcMain.on(IPC.windowToggleMaximize, (event) => {
    const window = controlledWindow(event);
    if (!window || !window.isMaximizable()) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on(IPC.windowClose, (event) => controlledWindow(event)?.close());
  ipcMain.on(IPC.windowSetPinned, (event, pinned: boolean) => {
    const window = controlledWindow(event);
    if (!window) return;
    // 저장 위치 창이 열려 있는 동안 직접 바꾼 고정은 저장 창이 닫힐 때 되돌리지 않는다
    unpinnedForSaveDialog.delete(window);
    pinnedForSaveDialog.delete(window);
    window.setAlwaysOnTop(Boolean(pinned));
    if (window === win) writeSettings({ mainPinned: Boolean(pinned) });
    sendWindowState(window);
  });
  ipcMain.handle(IPC.windowGetState, (event) => {
    const window = controlledWindow(event);
    return window ? windowState(window) : null;
  });

  // —— 설정 창 ——
  ipcMain.handle(IPC.settingsGet, (event) => {
    if (!fromSettings(event)) return null;
    return {
      ...readPreferences(),
      openAtLogin: launchesAtLogin(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      readyUpdateVersion,
    };
  });
  ipcMain.handle(IPC.settingsSet, (event, patch: Record<string, unknown>) => {
    if (!fromSettings(event) || patch == null || typeof patch !== "object") return null;
    if (typeof patch.openAtLogin === "boolean") {
      writeLaunchAtLogin(loginItemName, process.execPath, LOGIN_ARGS, patch.openAtLogin);
    }
    const preferences = writePreferences(patch);
    for (const window of allWindows()) window.webContents.setZoomFactor(preferences.zoom);
    refreshTray();
    return { ...preferences, openAtLogin: launchesAtLogin() };
  });
  // 업무 알림(결재·메일·그 밖의 알림, 메일 받을 주소): 서버 설정이라 목록 창(웹)에 맡긴다 (0.5.3+)
  ipcMain.handle(IPC.settingsAccount, (event, request: { action?: unknown; payload?: unknown }) => {
    if (!fromSettings(event) || request == null || typeof request !== "object") return null;
    const action = request.action;
    if (typeof action !== "string" || !(ACCOUNT_ACTIONS as readonly string[]).includes(action)) return null;
    return askMainWindow(action as AccountAction, request.payload);
  });
  ipcMain.on(IPC.accountResponse, (event, response: AccountResponse) => {
    if (!fromMainWindow(event) || response == null || typeof response.id !== "number") return;
    const done = accountRequests.get(response.id);
    if (!done) return;
    accountRequests.delete(response.id);
    done({ id: response.id, ok: response.ok === true, data: response.data, reason: typeof response.reason === "string" ? response.reason : undefined });
  });
  ipcMain.handle(IPC.settingsCheckUpdate, async (event) => {
    if (!fromSettings(event)) return null;
    return checkUpdateForSettings();
  });
  ipcMain.on(IPC.settingsInstallUpdate, (event) => {
    if (fromSettings(event)) installUpdateNow();
  });
}

/** 입력 없음 10분 또는 화면 잠금이면 자리비움 (모든 창에 알린다) */
function watchIdle() {
  const update = (next: boolean) => {
    if (next === idle) return;
    idle = next;
    for (const window of allWindows()) window.webContents.send(IPC.idle, idle);
  };
  const poll = () => update(powerMonitor.getSystemIdleState(IDLE_THRESHOLD_SECONDS) !== "active");
  setInterval(poll, IDLE_POLL_MS);
  powerMonitor.on("lock-screen", () => update(true));
  powerMonitor.on("unlock-screen", poll);
  powerMonitor.on("suspend", () => update(true));
  powerMonitor.on("resume", poll);
}

/**
 * GitHub Releases 자동 업데이트 (설치본에서만). 업데이트는 강제다.
 * 내려받기가 끝나면 알리고 UPDATE_RESTART_DELAY_MS 뒤 다시 시작해 적용한다 (알림·트레이·웹 화면에서 바로 적용도 된다).
 * 창 닫기는 트레이로 숨김이라 종료가 드물어, 종료할 때 설치에만 맡기면 옛 버전이 오래 남는다.
 */
function checkForUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.on("update-downloaded", (info) => {
    readyUpdateVersion = info.version;
    refreshTray();
    // 목록 창 설정(톱니바퀴) 배지 (0.5.1+)
    for (const window of allWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send(IPC.updateReady, readyUpdateVersion);
    }
    const notification = new Notification({
      title: `${APP_NAME} 업데이트`,
      body: `새 버전 ${info.version}으로 업데이트합니다. 1분 뒤 자동으로 다시 시작하며, 이 알림을 누르면 바로 적용합니다. 받는 중인 파일이 있으면 저장이 끝난 뒤 시작합니다.`,
      icon: iconPath("icon.png"),
    });
    keepNotification(notification);
    notification.on("click", installUpdateNow);
    notification.on("close", () => activeNotifications.delete(notification));
    notification.show();
    setTimeout(installUpdateNow, UPDATE_RESTART_DELAY_MS);
  });
  checkUpdateNow();
  setInterval(checkUpdateNow, UPDATE_CHECK_MS);
}

function checkUpdateNow() {
  if (!app.isPackaged || readyUpdateVersion) return;
  void autoUpdater.checkForUpdates().catch(() => undefined);
}

/** 설정 창의 "업데이트 확인" 결과 */
async function checkUpdateForSettings(): Promise<{ state: "dev" | "ready" | "latest" | "downloading" | "error"; version?: string }> {
  if (!app.isPackaged) return { state: "dev" };
  if (readyUpdateVersion) return { state: "ready", version: readyUpdateVersion };
  try {
    const result = await autoUpdater.checkForUpdates();
    return result?.isUpdateAvailable
      ? { state: "downloading", version: result.updateInfo.version }
      : { state: "latest" };
  } catch {
    return { state: "error" };
  }
}

let installingUpdate = false;
/** 받는 파일 때문에 다시 시작을 미루기 시작한 시각 */
let updateWaitingSince: number | null = null;
let updateRetryTimer: NodeJS.Timeout | null = null;

function installUpdateNow() {
  // 자동 다시 시작 타이머와 알림·웹 단추가 겹쳐 불러도 한 번만
  if (!readyUpdateVersion || installingUpdate) return;
  // 받거나 저장하는 중에 다시 시작하면 파일이 사라진다. 끝날 때까지 미룬다
  if (isDownloading()) {
    updateWaitingSince ??= Date.now();
    if (Date.now() - updateWaitingSince < UPDATE_BUSY_LIMIT_MS) {
      updateRetryTimer ??= setTimeout(() => {
        updateRetryTimer = null;
        installUpdateNow();
      }, UPDATE_BUSY_RETRY_MS);
      return;
    }
  }
  installingUpdate = true;
  quitting = true;
  autoUpdater.quitAndInstall(true, true);
}

app.on("before-quit", () => {
  quitting = true;
});

// 트레이 상주: 창을 모두 닫아도 종료하지 않는다
app.on("window-all-closed", () => undefined);
