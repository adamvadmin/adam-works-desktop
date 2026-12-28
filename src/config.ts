import { app } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 불러올 메신저 화면. 로컬 개발은 ADAM_WORKS_URL=http://localhost:3000/messenger.
 * 설치본은 환경 변수를 무시한다 (주소가 바뀌면 신뢰 출처까지 바뀌어 다른 사이트가 PC 기능을 쓰게 된다)
 */
export const APP_URL = (!app.isPackaged && process.env.ADAM_WORKS_URL) || "https://works.adamv.kr/messenger";

/** 창 안에서 이동을 허용하는 출처 (그 외 링크는 기본 브라우저로 연다) */
export const APP_ORIGIN = new URL(APP_URL).origin;

/** 방 전용 창 주소 (seq를 주면 그 메시지로 이동) */
export function roomUrl(roomId: number, seq?: number): string {
  const base = `${APP_ORIGIN}/messenger/rooms/${roomId}`;
  return seq != null ? `${base}?seq=${seq}` : base;
}

/** 새 대화 창 주소 */
export const NEW_ROOM_URL = `${APP_ORIGIN}/messenger/new`;

/** 방 정보 창 주소 */
export function roomInfoUrl(roomId: number): string {
  return `${APP_ORIGIN}/messenger/info/${roomId}`;
}

/** 초대 창 주소 */
export function inviteUrl(roomId: number): string {
  return `${APP_ORIGIN}/messenger/invite/${roomId}`;
}

/** 첨부 미리보기 창 주소 (첨부 정보는 쿼리로 넘긴다. 파일은 화면이 로그인 정보로 받는다) */
export function viewerUrl(query: URLSearchParams): string {
  return `${APP_ORIGIN}/messenger/viewer?${query.toString()}`;
}

export const APP_USER_MODEL_ID = "kr.adamv.works.messenger";

/** 자리비움 판단: 입력 없음 10분 */
export const IDLE_THRESHOLD_SECONDS = 600;
export const IDLE_POLL_MS = 15_000;

/** 화면을 못 불러왔을 때 다시 시도 간격 */
export const RELOAD_RETRY_MS = 5_000;

/** 설정 창 → 목록 창(웹) 계정 설정 요청을 기다리는 시간 */
export const ACCOUNT_REQUEST_TIMEOUT_MS = 10_000;
/** 설정 창이 목록 창에 맡길 수 있는 계정 설정 동작 (업무 알림 읽기·바꾸기·공용 메일함 알림) */
export const ACCOUNT_ACTIONS = ["get", "update", "mailbox"] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** 자동 업데이트 확인 간격 */
export const UPDATE_CHECK_MS = 30 * 60 * 1000;
/** 새 버전을 내려받은 뒤 다시 시작해 적용하기까지 (업데이트는 강제다. 그동안 웹은 업데이트 화면으로 막는다) */
export const UPDATE_RESTART_DELAY_MS = 60 * 1000;
/** 파일을 받거나 저장하는 중이면 업데이트 다시 시작을 이 간격으로 미룬다. 저장 창을 띄운 채 두어도 30분까지만 */
export const UPDATE_BUSY_RETRY_MS = 5 * 1000;
export const UPDATE_BUSY_LIMIT_MS = 30 * 60 * 1000;

/** 시작 화면을 띄운 뒤 웹이 준비 신호를 보내지 않아도 목록 창을 띄우는 시간 (이전 웹 호환·느린 네트워크) */
export const MAIN_REVEAL_FALLBACK_MS = 8_000;

/** 방 창: 준비 신호가 없어도 띄우는 시간 */
export const ROOM_REVEAL_FALLBACK_MS = 2_500;

/** 방 창을 연달아 열 때 겹치지 않게 비켜 놓는 간격 */
export const ROOM_WINDOW_CASCADE_PX = 28;

export const IPC = {
  notify: "desktop:notify",
  setBadge: "desktop:set-badge",
  flashFrame: "desktop:flash-frame",
  getVersion: "desktop:get-version",
  idle: "desktop:idle",
  openRoom: "desktop:open-room",
  openRoomWindow: "desktop:open-room-window",
  jumpToMessage: "desktop:jump-to-message",
  openViewerWindow: "desktop:open-viewer-window",
  openNewRoomWindow: "desktop:open-new-room-window",
  openRoomInfoWindow: "desktop:open-room-info-window",
  openInviteWindow: "desktop:open-invite-window",
  appReady: "desktop:app-ready",
  openSettings: "desktop:open-settings",
  windowMinimize: "window:minimize",
  windowToggleMaximize: "window:toggle-maximize",
  windowClose: "window:close",
  windowSetPinned: "window:set-pinned",
  windowGetState: "window:get-state",
  windowState: "window:state",
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  settingsCheckUpdate: "settings:check-update",
  settingsInstallUpdate: "settings:install-update",
  downloadDone: "desktop:download-done",
  downloadOpen: "desktop:download-open",
  downloadShow: "desktop:download-show",
  downloadBusy: "desktop:download-busy",
  notifyLink: "desktop:notify-link",
  clearRoomNotification: "desktop:clear-room-notification",
  openWorkWindow: "desktop:open-work-window",
  getUpdateReady: "desktop:get-update-ready",
  installUpdate: "desktop:install-update",
  updateReady: "desktop:update-ready",
  settingsAccount: "settings:account",
  accountRequest: "desktop:account-request",
  accountResponse: "desktop:account-response",
  findOpen: "find:open",
  findQuery: "find:query",
  findResult: "find:result",
  findClose: "find:close",
} as const;

/** 업무 창에서 여는 첫 화면 */
export const WORK_HOME_PATH = "/home";
/** 업무 창에 두지 않는 화면: 메신저(목록·방 창이 맡는다)와 로그인·비밀번호 화면(업무 창 안에서 옮겨 갈 때만 그대로 둔다) */
export const NOT_WORK_PATH = /^\/(chat\/?$|(messenger|login|reset-password|password-change)(\/|$))/;

/** 업무 창 처음 크기 (웹 사이드바가 펼쳐지는 폭 1280 이상, 화면보다 크면 화면에 맞춘다) */
export const WORK_SIZE = { width: 1360, height: 860 } as const;
/** 업무 창에서 새 창을 열 때 겹치지 않게 비켜 놓는 간격 */
export const WORK_WINDOW_CASCADE_PX = 32;
/** 업무 창 글자 찾기 막대(Ctrl+F) 크기(그림자 여백 포함)와 자리. titleBarHeight 는 웹 제목 줄 높이 */
export const FIND_BAR = { width: 380, height: 64, right: 12, titleBarHeight: 32 } as const;

/** 받은 파일 중 바로 열어도 되는 형식 (그 밖은 실행 파일일 수 있어 폴더만 보여 준다). 매크로가 든 Office 파일(docm·xlsm 등)은 빼 둔다 */
export const SAFE_OPEN_EXTENSIONS = new Set([
  ".pdf", ".txt", ".csv", ".log", ".md", ".rtf",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".hwp", ".hwpx", ".odt", ".ods", ".odp",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".heif",
  ".mp3", ".m4a", ".wav", ".mp4", ".mov", ".avi", ".webm", ".mkv",
  ".zip",
]);

/** 저장한 파일 기억 개수 (열기·폴더 보기용) */
export const MAX_SAVED_DOWNLOADS = 200;

/** 사내 화면 iframe에 띄워도 되는 바깥 주소 (Office 문서 미리보기와 그 안쪽 frame) */
export const EMBEDDABLE_HOST_SUFFIXES = ["officeapps.live.com", "office.net", "office.com", "microsoft.com", "live.net"] as const;

/** 로그인 시 자동 실행 인자 (트레이에만 두고 창은 띄우지 않는다). 읽을 때도 같은 인자로 물어야 Windows가 같은 항목으로 본다 */
export const LOGIN_ARGS = ["--hidden"];

/** 잡아 둘 Windows 알림 수 */
export const MAX_KEPT_NOTIFICATIONS = 50;

/** 화면 프로세스가 죽으면 다시 띄우기: 1분 안에 3번까지, 1초 뒤 */
export const CRASH_WINDOW_MS = 60_000;
export const CRASH_RELOAD_LIMIT = 3;
export const CRASH_RELOAD_DELAY_MS = 1_000;

export function iconPath(name: string): string {
  // 패키징 후에도 app 경로 기준으로 build/icons에 들어 있다
  return path.join(app.getAppPath(), "build", "icons", name);
}

/** 앱에 들어 있는 로컬 화면 (시작 화면·연결 대기·설정) */
export function pagePath(name: string): string {
  return path.join(app.getAppPath(), "pages", name);
}

/** 로컬 화면 주소 접두사 (IPC 발신자 확인용) */
export function pagesUrlPrefix(): string {
  return pathToFileURL(path.join(app.getAppPath(), "pages") + path.sep).href;
}
