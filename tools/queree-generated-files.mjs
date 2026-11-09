import { basename, dirname, join } from 'node:path';
import { mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';

// Finish every output before publishing any. Each rename is atomic; a pair is
// not a filesystem transaction, so consumers still verify its existing hash.
export async function withStagedOutputs(outputs, generate) {
    const staged = [];
    try {
        for ( const output of outputs ) {
            const directory = mkdtempSync(join(dirname(output), '.queree-generate-'));
            staged.push({ directory, path: join(directory, basename(output)), output });
        }
        await generate(staged.map(file => file.path));
        for ( const file of staged ) {
            if ( statSync(file.path).isFile() === false ) {
                throw new Error(`Generator did not produce a file: ${file.output}`);
            }
        }
        for ( const file of staged ) { renameSync(file.path, file.output); }
    } finally {
        for ( const file of staged ) {
            rmSync(file.directory, { recursive: true, force: true });
        }
    }
}
