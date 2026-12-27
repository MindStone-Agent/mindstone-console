const fs = require('fs');
const path = require('path');
const { FLOORS, compareVersions, copiesBelowFloor, copyCounts } = require('./floors');

const LOCK_FILE = path.join(__dirname, '..', '..', '..', 'package-lock.json');
const readLock = () => JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));

describe('package-lock.json minimum versions', () => {
  it('has no copy of a listed package below its floor', () => {
    expect(copiesBelowFloor(readLock())).toEqual([]);
  });

  it('has at least one copy of every listed package, so each floor is checked', () => {
    const counts = copyCounts(readLock());
    for (const name of Object.keys(FLOORS)) {
      expect(counts[name]).toBeGreaterThan(0);
    }
  });

  it("finds monaco-editor's nested dompurify 3.4.8 when a lock has it", () => {
    const lock = readLock();
    lock.packages['node_modules/monaco-editor/node_modules/dompurify'] = {
      version: '3.4.8',
      resolved: 'https://registry.npmjs.org/dompurify/-/dompurify-3.4.8.tgz',
    };
    expect(copiesBelowFloor(lock)).toEqual([
      {
        path: 'node_modules/monaco-editor/node_modules/dompurify',
        name: 'dompurify',
        version: '3.4.8',
        floor: '3.5.1',
      },
    ]);
  });

  it('finds a root copy below its floor, and one with no version', () => {
    const lock = readLock();
    lock.packages['node_modules/multer'] = {
      ...lock.packages['node_modules/multer'],
      version: '2.4.9',
    };
    lock.packages['packages/api/node_modules/ws'] = { resolved: 'x' };
    expect(copiesBelowFloor(lock)).toEqual([
      { path: 'node_modules/multer', name: 'multer', version: '2.4.9', floor: '2.5.0' },
      { path: 'packages/api/node_modules/ws', name: 'ws', version: null, floor: '8.23.1' },
    ]);
  });

  it('orders versions numerically, with a pre-release below its release', () => {
    expect(compareVersions('3.10.0', '3.9.9')).toBeGreaterThan(0);
    expect(compareVersions('3.5.1', '3.5.1')).toBe(0);
    expect(compareVersions('3.5.1-rc.1', '3.5.1')).toBeLessThan(0);
    expect(compareVersions('8.23.0', '8.23.1')).toBeLessThan(0);
  });
});
