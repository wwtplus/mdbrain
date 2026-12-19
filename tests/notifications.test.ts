import { execFileSync } from 'node:child_process';
import { beforeEach, expect, it, vi } from 'vitest';
import { notifyDesktop } from '../src/core/notifications.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
const execute = vi.mocked(execFileSync);
beforeEach(() => { execute.mockReset(); });

it('uses a fixed AppleScript with separate notification text on macOS', () => {
  expect(notifyDesktop('已更新至 0.2.2', 'darwin', {})).toBe(true);
  const [file, args, options] = execute.mock.calls[0];
  expect(file).toBe('/usr/bin/osascript');
  expect(args).toContain('display notification (item 1 of argv) with title "mdbrain"');
  expect(args?.at(-1)).toBe('已更新至 0.2.2');
  expect(options).toMatchObject({ stdio: 'ignore', timeout: 2500 });
});

it('uses notify-send on a Linux desktop and falls back on missing or denied access', () => {
  const env = { WAYLAND_DISPLAY: 'wayland-0' };
  expect(notifyDesktop('可更新', 'linux', env)).toBe(true);
  expect(execute).toHaveBeenCalledWith('notify-send', ['--app-name=mdbrain', 'mdbrain', '可更新'], expect.anything());
  execute.mockImplementation(() => { throw new Error('denied'); });
  expect(notifyDesktop('可更新', 'linux', env)).toBe(false);
  expect(notifyDesktop('可更新', 'darwin', {})).toBe(false);
});

it('does not launch a notification process in SSH or headless Linux sessions', () => {
  expect(notifyDesktop('更新', 'linux', {})).toBe(false);
  expect(notifyDesktop('更新', 'linux', { SSH_CONNECTION: 'test', DISPLAY: ':1' })).toBe(false);
  expect(notifyDesktop('更新', 'darwin', { SSH_TTY: 'test' })).toBe(false);
  expect(execute).not.toHaveBeenCalled();
});
