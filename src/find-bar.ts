import path from "node:path";
import { WebContentsView, type BrowserWindow } from "electron";
import { FIND_BAR, IPC, pagePath } from "./config";

type KeyHandler = (window: BrowserWindow, event: Electron.Event, input: Electron.Input) => void;

/** 업무 창마다 하나. 닫아도 숨기기만 해서 다시 열면 앞에 찾던 글자가 남아 있다 */
const findBars = new WeakMap<BrowserWindow, WebContentsView>();

/**
 * 업무 창의 글자 찾기 막대(Ctrl+F)를 연다. 이미 열려 있으면 찾기 칸으로 옮겨 글자를 모두 선택한다.
 * 막대는 웹 화면과 따로 띄운다 (같은 화면에 두면 찾기 칸에 쓴 글자까지 찾는다).
 * @param window 업무 창
 * @param onKey 막대에 초점이 있을 때 누른 키 (창 단축키를 그대로 쓰게)
 */
export function openFindBar(window: BrowserWindow, onKey: KeyHandler) {
  const view = findBars.get(window) ?? createFindBar(window, onKey);
  const reopened = !view.getVisible();
  place(window, view);
  view.setVisible(true);
  view.webContents.focus();
  view.webContents.send(IPC.findOpen, reopened);
}

function createFindBar(window: BrowserWindow, onKey: KeyHandler): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "find-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  findBars.set(window, view);
  view.setBackgroundColor("#00000000");
  window.contentView.addChildView(view);

  const page = window.webContents;
  const bar = view.webContents;
  let requestId = 0;
  const close = (focusPage: boolean) => {
    if (window.isDestroyed() || !view.getVisible()) return;
    page.stopFindInPage("keepSelection");
    view.setVisible(false);
    if (focusPage) page.focus();
  };

  // 이 막대의 화면이 보낸 것만 받는다
  bar.ipc.on(IPC.findQuery, (_event, query: { text?: unknown; next?: unknown; forward?: unknown }) => {
    if (typeof query?.text !== "string" || !view.getVisible()) return;
    if (!query.text) {
      requestId = 0;
      page.stopFindInPage("clearSelection");
      return;
    }
    // Electron의 findNext 는 이름과 달리 "새로 찾기 시작"이면 true 다
    requestId = page.findInPage(query.text, { forward: query.forward !== false, findNext: query.next !== true });
  });
  bar.ipc.on(IPC.findClose, () => close(true));
  page.on("found-in-page", (_event, result) => {
    if (result.requestId !== requestId || !result.finalUpdate || bar.isDestroyed()) return;
    bar.send(IPC.findResult, { active: result.activeMatchOrdinal, total: result.matches });
  });

  // 다른 화면으로 가면 닫는다 (탭·필터처럼 주소 뒤만 바뀌면 그대로 둔다)
  const pathOf = (url: string) => url.split(/[?#]/)[0];
  let currentPath = pathOf(page.getURL());
  page.on("did-navigate", (_event, url) => {
    currentPath = pathOf(url);
    close(false);
  });
  page.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (!isMainFrame || pathOf(url) === currentPath) return;
    currentPath = pathOf(url);
    close(false);
  });

  bar.on("before-input-event", (event, input) => onKey(window, event, input));
  bar.on("will-navigate", (event) => event.preventDefault());
  bar.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("resize", () => place(window, view));
  window.once("closed", () => {
    if (!bar.isDestroyed()) bar.close();
  });
  void bar.loadFile(pagePath("find.html"));
  return view;
}

/** 제목 줄 바로 아래 오른쪽 (제목 줄은 웹이 그려 화면 배율을 따른다) */
function place(window: BrowserWindow, view: WebContentsView) {
  const [width] = window.getContentSize();
  view.setBounds({
    x: Math.max(0, width - FIND_BAR.width - FIND_BAR.right),
    y: Math.round(FIND_BAR.titleBarHeight * window.webContents.getZoomFactor()),
    width: FIND_BAR.width,
    height: FIND_BAR.height,
  });
}
