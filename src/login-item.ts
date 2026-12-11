import { execFileSync } from "node:child_process";

/**
 * Windows 시작 시 자동 실행 (HKCU Run) 을 레지스트리에 직접 읽고 쓴다.
 * Electron 의 setLoginItemSettings·getLoginItemSettings 는 실행 파일 경로에 한글이 있으면
 * ("V WORKS 메신저.exe") 아무것도 쓰지 않고 늘 꺼짐으로 읽어서, 설정 스위치가 켜지지 않았다 (Electron 44 확인).
 */
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/** 작업 관리자 "시작 앱"에서 끈 기록. 값이 없으면 켜짐, 첫 바이트가 짝수(02·06)면 켜짐, 홀수면 꺼짐 */
const APPROVED_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";

/** reg.exe 실행. 실패(값 없음 등)면 null. 출력은 16진수·값 이름만 쓰므로 latin1로 읽어도 된다 */
function reg(args: string[]): string | null {
  try {
    return execFileSync("reg.exe", args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).toString("latin1");
  } catch {
    return null;
  }
}

/** 로그인할 때 실제로 실행되는지 (Run 에 등록돼 있고 작업 관리자에서 끄지 않았는지) */
export function readLaunchAtLogin(name: string): boolean {
  if (reg(["query", RUN_KEY, "/v", name]) == null) return false;
  const approved = reg(["query", APPROVED_KEY, "/v", name]);
  if (approved == null) return true;
  const first = /REG_BINARY\s+([0-9A-Fa-f]{2})/.exec(approved);
  return first == null || (parseInt(first[1], 16) & 1) === 0;
}

/**
 * 켜기: Run 에 "exe" 인자 를 쓰고, 작업 관리자에서 끈 기록이 있으면 지운다.
 * 끄기: 둘 다 지운다.
 */
export function writeLaunchAtLogin(name: string, exePath: string, args: string[], on: boolean) {
  if (on) {
    const command = [`"${exePath}"`, ...args].join(" ");
    reg(["add", RUN_KEY, "/v", name, "/t", "REG_SZ", "/d", command, "/f"]);
  } else {
    reg(["delete", RUN_KEY, "/v", name, "/f"]);
  }
  reg(["delete", APPROVED_KEY, "/v", name, "/f"]);
}
