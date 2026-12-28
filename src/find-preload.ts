/** 글자 찾기 막대(pages/find.html) 전용. 채널 이름은 config.ts와 같은 값을 직접 둔다 (sandbox preload) */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("findBar", {
  /** @param next 같은 글자의 다음·이전 결과로 옮길 때 true, 새로 찾으면 false */
  query: (text: string, next: boolean, forward: boolean) => ipcRenderer.send("find:query", { text, next, forward }),
  close: () => ipcRenderer.send("find:close"),
  /** 막대를 열 때마다. reopened: 닫혀 있던 막대를 다시 열었으면 true (남은 글자로 다시 찾는다) */
  onOpen: (callback: (reopened: boolean) => void) => ipcRenderer.on("find:open", (_event, reopened) => callback(reopened)),
  onResult: (callback: (result: { active: number; total: number }) => void) =>
    ipcRenderer.on("find:result", (_event, result) => callback(result)),
});
