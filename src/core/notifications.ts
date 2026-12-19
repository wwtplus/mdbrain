import { execFileSync } from 'node:child_process';

export function notifyDesktop(
  message: string,
  platform = process.platform,
  env = process.env,
): boolean {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return false;
  const opts = { env, stdio: 'ignore' as const, timeout: 2500, killSignal: 'SIGKILL' as const };
  try {
    if (platform === 'darwin') {
      execFileSync('/usr/bin/osascript', [
        '-e', 'on run argv',
        '-e', 'display notification (item 1 of argv) with title "mdbrain"',
        '-e', 'end run', message,
      ], opts);
    } else if (platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY || env.DBUS_SESSION_BUS_ADDRESS)) {
      execFileSync('notify-send', ['--app-name=mdbrain', 'mdbrain', message], opts);
    } else {
      return false;
    }
    // An accepted notification can still be silenced by OS settings.
    return true;
  } catch {
    return false;
  }
}
