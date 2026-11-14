import { copyFileSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function openSourceSnapshot(path) {
    const directory = mkdtempSync(join(tmpdir(), 'queree-source-'));
    try {
        const snapshot = join(directory, 'input');
        copyFileSync(path, snapshot);
        // Keep only the descriptor so later input overwrites cannot change it.
        return openSync(snapshot, 'r');
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}
