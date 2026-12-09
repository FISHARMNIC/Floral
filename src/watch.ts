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

// shortcut: watches the source's folder and below, not imports from other folders; add those if projects spread out
fs.watch(dir, { recursive: true }, (_event, file) => {
    // generated.cppm is written by --generate itself
    if (!file || !/\.(bud|bconfig|cpp|hpp|h)$/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => start(`${file} changed`), 100); // an editor's save is several events
});
start('watching');
