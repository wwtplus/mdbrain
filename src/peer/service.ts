import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupFileBeforeModify } from '../core/symlink.js';
import { atomic, hash } from './store.js';

export function launchAgent(vault: string, install: boolean, home = os.homedir(), load = true) {
  const label = 'com.mdbrain.peer.' + hash(vault).slice(0, 12);
  const dir = path.join(home, 'Library', 'LaunchAgents');
  const file = path.join(dir, label + '.plist');
  const args = [process.execPath, path.resolve(process.argv[1]), 'peer', 'serve', '--path', vault];
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(a => '<string>' + escape(a) + '</string>').join('')}</array>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
</dict></plist>
`;
  const domain = 'gui/' + process.getuid!();
  if (fs.existsSync(file)) {
    backupFileBeforeModify(file);
    if (load) {
      try { execFileSync('/bin/launchctl', ['bootout', domain, file], {stdio: 'ignore'}); }
      catch { /* Already stopped or not yet loaded. */ }
    }
    if (!install) fs.unlinkSync(file);
  }
  if (install) {
    fs.mkdirSync(dir, {recursive: true});
    atomic(file, plist);
    if (load) execFileSync('/bin/launchctl', ['bootstrap', domain, file]);
  }
  return file;
}
