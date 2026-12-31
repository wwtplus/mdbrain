import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { initVault, readMemoryFile } from '../src/core/vault.js';
import { openMemoryIndex } from '../src/core/index-db.js';
import { updateCoreMemoryMap } from '../src/core/memory-map.js';
import { apply, delta, snapshot, peerReport } from '../src/peer/files.js';
import { local, peerStatus, progress, readLink, setLink } from '../src/peer/store.js';
import { connect, lan, listen } from '../src/peer/transport.js';
import { launchAgent } from '../src/peer/service.js';

const dirs: string[] = [];
function vault() {
  const v = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-peer-'));
  dirs.push(v);
  initVault(v, {initGit: false, updateGlobalRc: false});
  fs.mkdirSync(local(v, ''), {recursive:true});
  return v;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, {recursive:true, force:true});
});

function peers() {
  const a = vault(), b = vault();
  const id = 'a'.repeat(64), remote = 'b'.repeat(64);
  setLink(a, {id, remote, initiator: false});
  setLink(b, {id: remote, remote: id, initiator: true});
  function sync() {
    const x = snapshot(a, readLink(a)!);
    const y = snapshot(b, readLink(b)!);
    const first = apply(x, y.manifest, delta(y, x.manifest));
    const second = apply(y, x.manifest, delta(x, y.manifest));
    return [first, second];
  }
  return {a, b, sync};
}
const write = (v: string, file: string, value: string) => fs.writeFileSync(path.join(v, file), value);
const read = (v: string, file: string) => fs.readFileSync(path.join(v, file), 'utf8');

describe('LAN peers', () => {
  it('pairs two temporary vaults over TLS, reconnects and rejects untrusted clients', async () => {
    const a = vault(), b = vault(), c = vault();
    const checks: string[] = [];
    const pairing = {code:'123456', confirm: async (check: string) => {checks.push(check); return true;}};
    write(a, 'notes/a.md', 'north');
    write(b, 'notes/b.md', 'south');
    for (const first of [true, false]) {
      const opts = first ? pairing : undefined;
      const server = await listen(a, opts, 0);
      const port = (server.address() as {port:number}).port;
      try {
        if (first) await expect(connect(b, '127.0.0.1', {...pairing,code:'888888'}, port)).rejects.toThrow();
        else {
          await expect(connect(c,'127.0.0.1', pairing, port)).rejects.toThrow();
          expect(readLink(c)).toBeUndefined();
          write(a, 'notes/a.md', 'new');
        }
        const done = once(server, 'synced');
        await connect(b, '127.0.0.1', opts, port);
        await done;
        expect(read(a, 'notes/b.md')).toBe('south');
        expect(read(b, 'notes/a.md')).toBe(first ? 'north' : 'new');
      } finally { server.close(); }
    }
    expect(checks).toHaveLength(2);
    expect(checks[0]).toBe(checks[1]);
    expect(peerStatus(b)?.recent).toBe(true);
    setLink(a, null);
    expect(readLink(a)).toBeUndefined();
  }, 15000);

  it('aborts a pending pairing without recording trust or transferring files', async () => {
    const a = vault(), b = vault();
    const cancel = new AbortController();
    const code = '123456';
    const server = await listen(a, {code, signal:cancel.signal, confirm: async () => {
      cancel.abort();
      return false;
    }}, 0);
    const port = (server.address() as {port:number}).port;
    write(a,'notes/only-here.md','local');
    try {
      await expect(connect(b,'127.0.0.1',{code,confirm:async () => true},port)).rejects.toThrow();
      expect(readLink(a)).toBeUndefined();
      expect(readLink(b)).toBeUndefined();
      expect(fs.existsSync(path.join(b,'notes/only-here.md'))).toBe(false);
    } finally { server.close(); }
  }, 10000);
  it('keeps both daily writers, indexes both, and leaves runtime data private', () => {
    const {a,b,sync} = peers();
    const daily = 'daily/2026-12-24.md';
    write(a,daily,'localMac');
    write(b,daily,'remoteMac');
    write(a,'.mdbrain/state.json', 'private');
    write(a,'skills-inbox/test.md', 'draft');
    write(a,'projects/计划.md', 'project');
    write(a,'monthly/2026-12.md', 'monthly');
    fs.mkdirSync(path.join(a,'skills/x'));
    write(a,'skills/x/SKILL.md', 'skill');
    updateCoreMemoryMap(a);
    sync();
    for (const v of [a,b]) {
      const doc = readMemoryFile(v, daily);
      expect(doc.raw).toContain('localMac');
      expect(doc.raw).toContain('remoteMac');
      expect(read(v,'CORE.md').match(/2026-12-24/g)).toHaveLength(1);
      const db = openMemoryIndex(v);
      try { expect(db.search({query:'remoteMac'})).toHaveLength(1); } finally { db.close(); }
    }
    expect(read(b,'skills/x/SKILL.md')).toBe('skill');
    expect(read(b,'monthly/2026-12.md')).toBe('monthly');
    expect(read(b,'projects/计划.md')).toBe('project');
    expect(fs.existsSync(path.join(b,'.mdbrain/state.json'))).toBe(false);
    expect(fs.existsSync(path.join(b,'skills-inbox/test.md'))).toBe(false);
    expect(sync().map(r => r.changed)).toEqual([0,0]);
    write(a,daily,'localMac2');
    write(b,daily,'remoteMac2');
    sync();
    expect(readMemoryFile(a,daily).raw).toContain('remoteMac2');
    expect(readMemoryFile(b,daily).raw).toContain('localMac2');
  });
  it('merges independent edits, preserves conflicts and backs up deletions', () => {
    const {a,b,sync} = peers();
    const file = 'notes/x.md';
    write(a,file,'one\ntwo\nthree\n');
    sync();
    write(a,file,'ONE\ntwo\nthree\n');
    write(b,file,'one\ntwo\nTHREE\n');
    sync();
    expect(read(b,file)).toBe('ONE\ntwo\nTHREE\n');
    write(a,file,'left');
    write(b,file,'right');
    expect(sync().map(s => s.conflicts)).toEqual([1,1]);
    expect(read(a,file)).toBe('left');
    expect(fs.readFileSync(progress(a,readLink(a)!).conflicts[0].copy,'utf8')).toBe('right');
    write(a,file,'right');
    sync();
    fs.unlinkSync(path.join(a,file));
    sync();
    expect(fs.existsSync(path.join(b,file))).toBe(false);
    expect(fs.existsSync(local(b,'versions'))).toBe(true);
    expect(peerStatus(a)?.conflicts).toBe(0);
  });
  it('does not apply a deletion over an edit or leak data after revocation', () => {
    const {a,b,sync} = peers();
    const name = 'notes/wip.md';
    write(a,name,'draft');
    sync();
    expect(peerReport(b)?.pending).toBe(0);
    write(a,name,'updated offline');
    fs.unlinkSync(path.join(b,name));
    expect(peerReport(a)?.pending).toBe(1);
    expect(sync().map(s => s.conflicts)).toEqual([1,1]);
    expect(read(a,name)).toBe('updated offline');
    expect(progress(a,readLink(a)!).conflicts[0].deleted).toBe(true);
    const x = snapshot(a,readLink(a)!);
    const y = snapshot(b,readLink(b)!);
    setLink(a,null);
    expect(() => apply(x,y.manifest,delta(y,x.manifest))).toThrow('配对已变化');
  });
  it('shares hand-written rules without copying the generated map', () => {
    const {a,b,sync} = peers();
    write(a,'CORE.md',read(a,'CORE.md').replace('## 1.', 'Shared preference\n## 1.'));
    updateCoreMemoryMap(a);
    expect(sync().map(r => r.conflicts)).toEqual([0,0]);
    expect(read(b,'CORE.md')).toContain('Shared preference');
    write(a,'CORE.md', read(a,'CORE.md').replace('Shared preference','Changed preference'));
    sync();
    expect(read(b,'CORE.md')).toContain('Changed preference');
    expect(fs.readdirSync(b).some(f => f.startsWith('CORE.md.bak.'))).toBe(true);
    const x=snapshot(a,readLink(a)!), y=snapshot(b,readLink(b)!);
    expect(delta(x,y.manifest)).toEqual({});
  });
  it('rejects internal files, traversal, symlinks, and changing files mid-transfer', () => {
    const {a,b} = peers();
    write(b,'notes/test.md','new');
    const x=snapshot(a,readLink(a)!), y=snapshot(b,readLink(b)!);
    for (const name of ['notes/../.mdbrain/config.md','.git/test.md','CORE.md/evil','notes/.private/a.md','notes/a.exe']) {
      expect(() => delta(x,{...y.manifest,[name]:[null,null]})).toThrow();
    }
    const incoming = delta(y,x.manifest);
    write(a,'notes/test.md','edited');
    expect(() => apply(x,y.manifest,incoming)).toThrow();
    expect(read(a,'notes/test.md')).toBe('edited');
    fs.symlinkSync(b,path.join(a,'notes/link'));
    write(b,'notes/safe.md','unchanged');
    fs.mkdirSync(path.join(b,'notes/link'));
    write(b,'notes/link/escaping.md','unsafe');
    const z = snapshot(b,readLink(b)!);
    const current = snapshot(a,readLink(a)!);
    expect(() => apply(current,z.manifest,delta(z,current.manifest))).toThrow();
    expect(fs.existsSync(path.join(b,'escaping.md'))).toBe(false);
    expect(lan('8.8.8.8')).toBe(false);
  });
  it('keeps frontmatter inert and backs up the Mac login job on changes', () => {
    const v=vault();
    write(v,'notes/js.md','---js\n({title:"executable"})\n---\nhello');
    expect(readMemoryFile(v,'notes/js.md').title).not.toBe('executable');
    const file=launchAgent(v + '&',true,v,false);
    expect(fs.readFileSync(file,'utf8')).toContain('&amp;');
    launchAgent(v + '&',false,v,false);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(path.dirname(file))[0]).toContain('.plist.bak.');
  });
});
