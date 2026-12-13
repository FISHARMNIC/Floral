import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { BLUE, RED, RESET } from './compiler/DSError';

// Runs `bud` with the same arguments, minus --watch, and again after every change.
// The program's own output and input stay on this terminal; Ctrl-C stops both
const args = process.argv.slice(2).filter(a => a !== '--watch' && a !== '-w');
const source = args.find(a => a.endsWith('.bud'));
if (!source || !fs.existsSync(source)) {
    console.error(`${RED}--watch needs an existing .bud file${RESET}`);
    process.exit(1);
}
const dir = path.dirname(path.resolve(source));

let child: ChildProcess | undefined;
let timer: NodeJS.Timeout | undefined;

function start(reason: string) {
    // build.ts kills the compiler or program it started when it gets SIGTERM
    child?.kill('SIGTERM');
    console.log(`${BLUE}── ${new Date().toLocaleTimeString()} ${reason}, building ${path.basename(source!)} (Ctrl-C to stop) ──${RESET}`);
    child = spawn(process.execPath, [path.join(__dirname, 'build.js'), ...args], { stdio: 'inherit', env: { ...process.env, BUD_WATCH: '1' } });
}

// folders of the files imported by path, from anywhere. `<lib>` imports are left out
function importFolders(file: string, seen = new Set<string>()): Set<string> {
    if (!seen.has(file) && fs.existsSync(file)) {
        seen.add(file);
        for (const [, to] of fs.readFileSync(file, 'utf8').matchAll(/^\s*import\s[^"'<#\n]*["']([^"'\n]+)["']/gm)) importFolders(path.resolve(path.dirname(file), to), seen);
    }
    return new Set([...seen].map(f => path.dirname(f)));
}

const watched: string[] = [];
function watch() {
    for (const folder of [dir, ...importFolders(path.resolve(source!))]) {
        if (watched.some(w => folder === w || folder.startsWith(w + path.sep))) continue;
        watched.push(folder);
        fs.watch(folder, { recursive: true }, (_event, file) => {
            // generated.cppm is written by --generate itself
            if (!file || !/\.(bud|bconfig|cpp|hpp|h)$/.test(file)) return;
            clearTimeout(timer);
            // an editor's save is several events; the save may also have added an import
            timer = setTimeout(() => { watch(); start(`${file} changed`); }, 100);
        });
    }
}
watch();
start('watching');
