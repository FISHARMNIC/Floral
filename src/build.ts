// One `bud` run: compile a .bud file, then build, run or check it (cli.ts sends --watch elsewhere)

import path from 'path';
import fs from 'fs';
import os from 'os';
import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import { parse } from 'ts-command-line-args';
import ora from 'ora';

import { Walker } from './compiler/walker';
import { BLUE, DSError, GREEN, RED, RESET, YELLOW } from './compiler/DSError';
import { DaisyParser } from './parser';
import { addEnds } from './parser/indent';
import { session } from './compiler/context';
import { sourceName } from './parser/cppNames';
import { MetalEmitter } from './generator/metal';

let args: any;

try {
    args = parse({
        sourcePath: { type: String, defaultOption: true, defaultValue: '' },
        targetPath: { type: String, alias: 'o', defaultValue: '' },
        run: { type: Boolean, defaultValue: false, alias: 'r' },
        generate: { type: Boolean, defaultValue: false, alias: 'g' },
        sanitize: { type: Boolean, defaultValue: false },
        cflags: { type: String, defaultValue: '' },
        time: { type: Boolean, defaultValue: false },
        check: { type: Boolean, defaultValue: false },
        stdin: { type: Boolean, defaultValue: false },
        graph: { type: Boolean, defaultValue: false },
        metal: { type: Boolean, defaultValue: false },
        docs: { type: Boolean, defaultValue: false },
    }, undefined, false);
}
catch {
    args = {};
}

const USAGE = `Usage:
*    bud --run examples/showcase.bud       | compile and run
*    bud examples/showcase.bud -o a.out    | compile to binary
*    bud examples/showcase.bud --generate  | generate C++ code
*    bud examples/showcase.bud --check     | print errors and warnings as JSON (--stdin reads the source from stdin)
*    bud examples/showcase.bud --graph     | print who calls and spawns what as JSON
*    bud shaders.bud --metal -o out.metal  | GPU functions to Metal Shading Language
*    bud --run examples/showcase.bud -w    | run again after every change (works with any of the above)
*    bud --docs                            | link to the documentation`;

if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
}

if (args.docs) {
    console.log('https://fisharmnic.github.io/Floral/');
    process.exit(0);
}

// --graph is --check that answers with the calls and spawns instead of the diagnostics
if (args.graph) args.check = true;

session.reset(path.resolve(args.sourcePath ?? ''));

const shouldRun = args.run;
const shouldSave = args.targetPath !== '';
const shouldGenerate = args.generate;
const shouldSanitize = args.sanitize;
const extraCflags = args.cflags ?? '';
const shouldTime = args.time;

if (!session.inputFileStack.getActive() || (!shouldSave && !shouldRun && !shouldGenerate && !args.check && !args.metal)) {
    console.error(USAGE);
    process.exit(1);
}

// Apple's clang cannot build the generated modules, and shells that skip ~/.zshrc find it first
// one line typed at the terminal, read synchronously: the build below waits for the answer
function askLine(question: string): string {
    process.stdout.write(question);
    const byte = Buffer.alloc(1);
    let line = "";
    while (true) {
        let n: number;
        try { n = fs.readSync(0, byte, 0, 1, null); }
        catch (e: any) { if (e.code === 'EAGAIN') continue; throw e; }
        if (n === 0 || byte[0] === 10) return line.trim();
        line += String.fromCharCode(byte[0]);
    }
}

function findClang(): string {
    const homebrew = ['/opt/homebrew/opt/llvm/bin/clang++', '/usr/local/opt/llvm/bin/clang++'].find(p => fs.existsSync(p));
    return homebrew && spawnSync('clang++', ['--version'], { encoding: 'utf8' }).stdout?.startsWith('Apple') ? homebrew : 'clang++';
}

const PACKAGE_ROOT = path.join(__dirname, '..');
const SOURCE_FILE = /\.(c|cc|cpp|cxx|m|mm)$/;

// clang, with what it printed held back until it is known whether to show it
function compile(args: string[], cwd?: string): Promise<{ code: number | null; output: string }> {
    return new Promise((resolve, reject) => {
        const proc = child = spawn(findClang(), args, { cwd });
        let output = '';
        proc.stdout?.on('data', data => output += data);
        proc.stderr?.on('data', data => output += data);
        proc.on('close', code => resolve({ code, output }));
        proc.on('error', reject);
    });
}

// The runtime, compiled once per set of flags and kept: its headers precompiled and util.cpp as an object, where
// most of a rebuild's time went. undefined when it cannot be made: compile as usual, which shows any error
async function prebuiltRuntime(codeFlags: string[], userFlags: string[], cacheDir: string) {
    // these change what a header means in ways the key cannot see
    if (userFlags.some(f => /^-(include|x|nostd)/.test(f))) return;
    // of the program's flags, the ones that change compiled code, not those that find or link its libraries
    const own = userFlags.filter((f, i) => (/^-(D|U|O|g|m|f|std=)/.test(f) && f !== '-framework') || /^-[DU]$/.test(userFlags[i - 1] ?? ''));
    const flags = [...codeFlags, ...own, `-I${PACKAGE_ROOT}`, `-I${PACKAGE_ROOT}/cpp`];
    const hash = crypto.createHash('sha256');
    hash.update(spawnSync(findClang(), ['--version'], { encoding: 'utf8' }).stdout ?? '').update(JSON.stringify(flags));
    const runtimeDir = path.join(PACKAGE_ROOT, 'cpp', 'runtime');
    for (const f of (fs.readdirSync(runtimeDir, { recursive: true }) as string[]).sort()) {
        const full = path.join(runtimeDir, f), stat = fs.statSync(full);
        // clang also refuses a header that was only touched, so the time counts too
        if (stat.isFile()) hash.update(`${full} ${stat.mtimeMs}`).update(fs.readFileSync(full));
    }
    const base = path.join(cacheDir, `runtime-${hash.digest('hex')}`);
    const build = async (out: string, args: string[]) => {
        if (fs.existsSync(out)) return true;
        const tmp = `${out}.tmp${process.pid}`;
        const { code } = await compile([...flags, ...args, '-o', tmp]);
        if (code === 0) fs.renameSync(tmp, out);
        return code === 0;
    };
    try {
        fs.mkdirSync(cacheDir, { recursive: true });
        const pch = `${base}.pch`, util = `${base}.o`;
        const made = await build(pch, ['-x', 'c++-header', '-Wno-pragma-once-outside-header', path.join(runtimeDir, 'runtime.hpp')])
            && await build(util, ['-c', UTIL_CPP]);
        return made ? { pch, util } : undefined;
    } catch {
        return; // no temp folder to write to, say: only slower
    }
}

// `--generate` output is formatted with the repo's .clang-format, wherever bud runs. Skipped if clang-format is missing
function formatCpp(file: string) {
    const tool = ['/opt/homebrew/opt/llvm/bin/clang-format', '/usr/local/opt/llvm/bin/clang-format'].find(p => fs.existsSync(p)) ?? 'clang-format';
    spawnSync(tool, ['-i', `-style=file:${path.join(PACKAGE_ROOT, '.clang-format')}`, file]);
}
const RUNTIME_HPP = path.join(PACKAGE_ROOT, 'cpp', 'runtime', 'runtime.hpp');
const UTIL_CPP = path.join(PACKAGE_ROOT, 'cpp', 'runtime', 'util.cpp');

if (!fs.existsSync(RUNTIME_HPP) || !fs.existsSync(UTIL_CPP)) {
    console.error('Error: Floral runtime files not found. Is the package installed correctly?');
    process.exit(1);
}

let contents;

try {
    contents = fs.readFileSync(args.check && args.stdin ? 0 : session.inputFileStack.getActive(), "utf-8");
}
catch (e) {
    console.error("Error: No file exists: ", session.inputFileStack.getActive(), e);
    process.exit(1);
}
const baseName = path.basename(session.inputFileStack.getActive(), '.bud');
let ast: any;
const walker = new Walker();
walker.sourceFile = session.inputFileStack.getActive();
// --check stops after the front end and reports as JSON, for editors
if (args.check) console.warn = () => {};
// a type as written in `file`: `widget.Widget` where it imports the module as widget, `Widget` inside the module itself
function sourceType(file: string, type: string): string {
    return sourceName(type).replace(/\bDaisy::(?:\w+::)*/g, '')
        .replace(/\b(bud_\w+?_\d+)::/g, (_, namespace) => { const alias = session.aliases.get(file)?.get(namespace); return alias ? `${alias}.` : ''; });
}

function report(error?: unknown): never {
    // hints have no message for the Problems panel, the editor shows them inline
    const diagnostics: object[] = [...session.warnings.map(w => ({ ...w, message: sourceType(w.file, w.message) })), ...session.hints.map(h => ({ ...h, severity: 'hint', message: h.kind })),
        ...session.types.map(t => ({ ...t, type: sourceType(t.file, t.type), severity: 'type', message: '' }))];
    if (error instanceof DSError) {
        diagnostics.push({ file: error.file, line: error.sourceLine, severity: 'error', message: sourceType(error.file, error.raw) });
    } else if (error) {
        diagnostics.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), severity: 'error', message: `Compiler crashed: ${error}` });
    }
    const failed = diagnostics.find((d: any) => d.severity === 'error');
    const graph = args.graph && { file: session.mainFile, functions: Object.fromEntries(session.functions), edges: [...session.edges.values()], error: failed };
    fs.writeFileSync(1, JSON.stringify(graph || diagnostics) + '\n');
    process.exit(error ? 1 : 0);
}
try {
    const parser = new DaisyParser();
    const processedLines = addEnds(contents);
    const source = processedLines.map(l => l.content).join('\n');
    const lineMap = processedLines.map(l => l.lineNumber);
    ast = parser.parse(source, lineMap);
    walker.visit(ast);
} catch (err) {
    if (args.check) report(err);
    if (err instanceof DSError) {
        DSError.print(err);
    } else {
        console.error(err);
    }
    process.exit(1);
}
if (args.check) report();
// GPU code: printed as Metal instead of built
if (args.metal) {
    try {
        const metal = `// Generated by \`bud --metal\` from ${path.basename(session.inputFileStack.getActive())}: edit that file, not this one\n#include <metal_stdlib>\n\n`
            + new MetalEmitter(session.inputFileStack.getActive()).program(ast);
        if (shouldSave) {
            fs.mkdirSync(path.dirname(path.resolve(args.targetPath)), { recursive: true });
            fs.writeFileSync(path.resolve(args.targetPath), metal);
        }
        else process.stdout.write(metal);
    } catch (err) {
        if (err instanceof DSError) DSError.print(err); else console.error(err);
        process.exit(1);
    }
    process.exit(0);
}
// the prefix keeps `int.bud` or `const.bud` from naming the module a C++ keyword
const toCppVarName = (s: string): string => s.replace(/\W/g, '_');

const cppCode = `
module;
#include <runtime/runtime.hpp>
#include <cstdint>
#include <cstdio>
#include <string>
${walker.includeCode}
export module daisy_main_${toCppVarName(baseName)};

${walker.moduleCode}
${walker.globalCode}

extern "C++" {
int main() {
Daisy::builtin::file::_exe_path = ${JSON.stringify(session.inputFileStack.getActive())};

${walker.usesCpp ? "Daisy::_goConcurrent();\n" : ""}${walker.executableCode}

Daisy::Threads::join_all();
return 0;
}
}
`;

// A fresh folder per compile, so two compiles at the same time never overwrite each other
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'floral-build-'));
process.on('exit', () => fs.rmSync(buildDir, { recursive: true, force: true }));
// a killed cli (test timeout, Ctrl-C) takes the compiler or program with it and still cleans up
let child: ReturnType<typeof spawn> | undefined;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
        child?.kill('SIGKILL');
        process.exit(1);
    });
}

for (const { src, basename } of walker.localIncludes) {
    try {
        fs.copyFileSync(src, path.join(buildDir, basename));
    }
    catch {
        console.log(`Error: File "${src}" does not exist`);
        process.exit(1)
    }
}

const cppFile = path.join(buildDir, `${baseName}.cppm`);
fs.writeFileSync(cppFile, cppCode);

if (shouldGenerate) {
    let localCpp = path.join(process.cwd(), 'generated.cppm');
    // asks before replacing a file. Without a terminal to ask (the extension, scripts, tests) it keeps the old one:
    // generated-2.cppm, generated-3.cppm...
    while (fs.existsSync(localCpp)) {
        // --watch rebuilds on every save, so it replaces without asking
        if (process.env.BUD_WATCH) break;
        if (!process.stdin.isTTY) {
            for (let n = 2; fs.existsSync(localCpp); n++) localCpp = path.join(process.cwd(), `generated-${n}.cppm`);
            break;
        }
        const answer = askLine(`${YELLOW}${path.basename(localCpp)} exists. Type y/yes to replace it, or a new file name: ${RESET}`);
        if (/^y(es)?$/i.test(answer)) break;
        if (answer) localCpp = path.resolve(answer);
    }
    fs.writeFileSync(localCpp, cppCode);
    formatCpp(localCpp);
    console.log(`${BLUE}Generated C++: ${localCpp}${RESET}`);
}

(async () => {
    try {
        const binPath = path.join(buildDir, baseName);
        // flags the program's libraries ask for: cppFlags() as written, cppFlagsFrom() by running the program (no shell)
        const libFlags = [...walker.cppFlags];
        for (const [command, ...commandArgs] of walker.cppFlagCommands) {
            const out = spawnSync(command, commandArgs, { encoding: 'utf8' });
            if (out.status !== 0) {
                console.error(`Error: cppFlagsFrom: "${[command, ...commandArgs].join(' ')}" failed${out.error ? ` (${out.error.message})` : ''}\n${out.stderr ?? ''}`);
                process.exit(1);
            }
            libFlags.push(...out.stdout.split(/\s+/).filter(Boolean));
        }
        const allFlags = [...libFlags, ...extraCflags.split(/\s+/).filter(Boolean)];
        // arguments are passed as a list, so paths with spaces or quotes are safe
        const codeFlags = [
            '-std=c++20', '-pthread',
            '-O3', // an -O in --cflags comes later, so it wins
            // inlines the runtime's .cpp into the program. Only tried with macOS's linker, others may need a plugin
            ...(process.platform === 'darwin' ? ['-flto'] : []),
            ...(shouldSanitize ? ['-fsanitize=address'] : []),
        ];
        const clangArgs = [
            ...codeFlags,
            ...allFlags,
            cppFile, UTIL_CPP,
            `-I${PACKAGE_ROOT}`, `-I${PACKAGE_ROOT}/cpp`,
            '-o', binPath,
        ];

        // the same C++, flags, runtime and included .cpp files build the same binary: reuse it
        // shortcut: the cache in the temp folder is never pruned, the OS clears it; add a size limit if it grows too big
        const hash = crypto.createHash('sha256');
        hash.update(cppCode).update(JSON.stringify([findClang(), clangArgs.filter(a => !a.startsWith(buildDir) && a !== binPath)]));
        const runtimeDir = path.join(PACKAGE_ROOT, 'cpp');
        for (const f of (fs.readdirSync(runtimeDir, { recursive: true }) as string[]).sort()) {
            const full = path.join(runtimeDir, f);
            if (fs.statSync(full).isFile()) hash.update(f).update(fs.readFileSync(full));
        }
        for (const { src } of walker.localIncludes) hash.update(fs.readFileSync(src));
        // source files given as flags (an Objective-C++ .mm, say) are compiled too
        for (const arg of allFlags) if (SOURCE_FILE.test(arg) && fs.existsSync(arg)) hash.update(fs.readFileSync(arg));
        const cacheDir = path.join(os.tmpdir(), 'floral-cache');
        const cached = path.join(cacheDir, hash.digest('hex'));

        const spinner = ora(`${BLUE}Compiling...${RESET}`)
        spinner.spinner = "sand";
        spinner.start()

        if (fs.existsSync(cached)) {
            fs.copyFileSync(cached, binPath);
            fs.chmodSync(binPath, 0o755);
            spinner.succeed(`${GREEN}Compiled${RESET} (unchanged, reused)`);
        } else {
            const ready = await prebuiltRuntime(codeFlags, allFlags, cacheDir);
            // a .mm or .c given as a flag cannot take the C++ header, it still gets the ready util.cpp
            const header = ready && !allFlags.some(f => SOURCE_FILE.test(f)) ? ['-include-pch', ready.pch] : [];
            let result = await compile(ready ? clangArgs.flatMap(arg => arg === UTIL_CPP ? [ready.util] : arg === cppFile ? [...header, arg] : [arg]) : clangArgs, buildDir);
            // clang refuses a precompiled header that no longer matches, after a system update say: build without
            if (result.code !== 0 && ready && /precompiled|\bpch\b/i.test(result.output)) {
                for (const file of [ready.pch, ready.util]) fs.rmSync(file, { force: true });
                result = await compile(clangArgs, buildDir);
            }
            if (result.code !== 0) {
                spinner.fail('Compilation failed');
                process.stderr.write(result.output);
                throw new Error(`Compilation failed with code ${result.code}`);
            }
            spinner.succeed(`${GREEN}Compiled${RESET}`);
            process.stderr.write(result.output);
            try {
                fs.mkdirSync(cacheDir, { recursive: true });
                fs.copyFileSync(binPath, `${cached}.tmp${process.pid}`);
                fs.renameSync(`${cached}.tmp${process.pid}`, cached); // two builds at once never see half a file
            } catch { } // no cache is only slower
        }

        if (shouldSave) {
            const outPath = path.resolve(args.targetPath!);
            fs.copyFileSync(binPath, outPath);
            fs.chmodSync(outPath, 0o755);
            console.log(`${BLUE}Built: ${outPath}${RESET}`);
        }

        if (shouldRun) {
            await new Promise<void>((resolve, reject) => {
                // const proc = spawn((shouldTime? "time " : "") + binPath, [], { stdio: ['inherit', 'inherit', 'inherit'] });
                const proc = child = spawn(shouldTime ? "time" : binPath, shouldTime ? [binPath] : [], {
                    stdio: ['inherit', 'inherit', 'inherit'],
                });
                proc.on('close', (code, signal) => {
                    if (code === 0) resolve();
                    else reject(new Error(`Process exited with code "${code}", signal "${signal}"`));
                });
            });
        }
    } catch (err) {
        console.log(`${RED}[ !CRASH! ]${RESET} - ${err}`)
        process.exit(1);
    }
})();
