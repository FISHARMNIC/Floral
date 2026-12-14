const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const lang = require('./language');
const spawnTree = require('./spawntree');

const compiler = () => vscode.workspace.getConfiguration('floral').get('compilerPath') || 'bud';

// --- Reading files ---

const modulePath = (from, name) => name.startsWith('<') ? libPath(from, name.slice(1, -1)) : path.resolve(path.dirname(from), name.endsWith('.bud') ? name : name + '.bud');

// `import <name>`, found like the compiler does (resolveLib in src/parser/index.ts): name.bud or name/name.bud, first in
// the "libs" folders of the nearest .bconfig that has them (from the file's folder up), then in bud's own lib/. '' when there is none
function libPath(from, name) {
    for (const folder of [...configLibs(from), budLibDir()]) {
        for (const file of [`${name}.bud`, path.join(name, `${name}.bud`)]) {
            const found = path.join(folder, file);
            if (folder && fs.existsSync(found)) return found;
        }
    }
    return '';
}

function configLibs(from) {
    for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
        let files = [];
        try { files = fs.readdirSync(dir).filter(f => f.endsWith('.bconfig')).sort(); } catch { }
        for (const config of files) {
            let libs;
            try { libs = JSON.parse(fs.readFileSync(path.join(dir, config), 'utf8')).libs; } catch { return []; }
            if (libs !== undefined) return [].concat(libs).map(f => path.resolve(dir, String(f)));
        }
        if (dir === path.dirname(dir)) return [];
    }
}

// lib/ of the installed bud: its command is a link to <package>/dist/cli.js
function budLibDir() {
    const bud = compiler();
    for (const dir of path.isAbsolute(bud) ? [''] : (process.env.PATH || '').split(path.delimiter)) {
        try { return path.join(path.dirname(fs.realpathSync(path.join(dir, bud))), '..', 'lib'); } catch { }
    }
    return '';
}

function readFile(file) {
    const open = vscode.workspace.textDocuments.find(d => d.uri.fsPath === file);
    if (open) return open.getText();
    try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

// file -> `line:name` -> the type the compiler gave that variable, from the last `bud --check`
const compilerTypes = new Map();
// the same for a use of a narrowed variable, as in `if (e is Int):`
const narrowedTypes = new Map();

function analyse(document) {
    const symbols = lang.parseSymbols(document.getText());
    // the compiler knows types the text alone does not, like a function's result. Lines may be stale while typing
    const known = compilerTypes.get(document.uri.fsPath);
    for (const s of known ? symbols : []) {
        const type = known.get(`${s.line + 1}:${s.name}`);
        if (!type) continue;
        s.type = type;
        // hover shows the type even when the declaration leaves it out: `let List<Handler<None>> wd_handles`
        const keywords = (s.detail.match(/^(?:export\s+)?(?:(?:let|const|shared|unsafe)\s+)+/)?.[0] ?? 'let ')
            .replace(type.startsWith('shared ') ? /\bshared\s+/ : /^$/, '');
        s.detail = `${keywords}${type} ${s.name}`;
    }
    const load = name => lang.parseSymbols(readFile(modulePath(document.uri.fsPath, name)));
    return { symbols, load };
}

const prefixOf = (document, position) => document.getText(new vscode.Range(new vscode.Position(0, 0), position));

// the word under the cursor and what it is qualified by
function target(document, position) {
    const range = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
    if (!range || lang.inText(prefixOf(document, range.end))) return;
    const before = document.lineAt(range.start.line).text.slice(0, range.start.character);
    return { range, name: document.getText(range), qualifier: before.match(new RegExp(`(${lang.CHAIN})\\.$`))?.[1] };
}

function find(document, position, qualifier, name) {
    const { symbols, load } = analyse(document);
    return lang.lookup(symbols, position.line, qualifier, name, load);
}

// --- Language features ---

const KINDS = { function: 'Function', method: 'Method', class: 'Class', type: 'Struct', variable: 'Variable', parameter: 'Variable', field: 'Field', import: 'Module' };

function completionItem(symbol) {
    const item = new vscode.CompletionItem(symbol.name, vscode.CompletionItemKind[KINDS[symbol.kind]]);
    item.detail = symbol.detail;
    if (symbol.doc) item.documentation = new vscode.MarkdownString(symbol.doc);
    return item;
}

const completions = {
    provideCompletionItems(document, position, token, context) {
        const prefix = prefixOf(document, position);
        if (lang.inText(prefix)) return;
        const named = namedArgCompletions(document, position, prefix);
        if (context?.triggerCharacter === '(' || context?.triggerCharacter === ',') return named;
        const line = document.lineAt(position).text.slice(0, position.character);
        const { symbols, load } = analyse(document);
        const exposed = lang.exposeCompletions(document.getText().split(/\r?\n/), position.line, position.character);
        if (exposed) return exposed.map(completionItem);
        const fields = lang.structCompletions(symbols, document.getText().split(/\r?\n/), position.line, position.character, load);
        if (fields) return fields.map(completionItem);
        if (context?.triggerCharacter === '{') return; // `{` only opens the list for a struct literal

        const dotted = line.match(new RegExp(`(${lang.CHAIN}|["'\\])])\\.\\w*$`));
        if (dotted) {
            const qualifier = /^["']$/.test(dotted[1]) ? '"literal"' : dotted[1];
            const list = qualifier === '"literal"'
                ? lang.members(lang.parseSymbols('let String s'), 0, 's', load)
                : lang.members(symbols, position.line, qualifier, load);
            return list.map(completionItem);
        }
        if (/\d\.$/.test(line)) return;

        const items = new Map();
        for (const s of lang.visible(symbols, position.line)) if (!items.has(s.name)) items.set(s.name, completionItem(s));
        for (const [name, f] of Object.entries(lang.FUNCTIONS)) if (!items.has(name)) items.set(name, completionItem({ name, kind: 'function', detail: f.signature, doc: f.doc }));
        const plain = (names, kind) => names.map(n => new vscode.CompletionItem(n, vscode.CompletionItemKind[kind]));
        return [...named, ...items.values(), ...plain(lang.KEYWORDS, 'Keyword'), ...plain(lang.TYPES, 'Class'), ...plain([...Object.keys(lang.OBJECTS), 'thread'], 'Module')];
    }
};

const hovers = {
    provideHover(document, position) {
        const at = target(document, position);
        const found = at && find(document, position, at.qualifier, at.name);
        if (!found) return;
        const narrowed = !at.qualifier && narrowedTypes.get(document.uri.fsPath)?.get(`${position.line + 1}:${at.name}`);
        const markdown = new vscode.MarkdownString().appendCodeblock(narrowed ? `${narrowed.replace(/\bInteger\b/g, 'Int')} ${at.name}` : found.detail, 'floral');
        const source = found.file ? readFile(modulePath(document.uri.fsPath, found.file)) : document.getText();
        const doc = found.builtin ? found.doc : lang.docComment(source, found.line);
        if (doc) markdown.appendMarkdown(doc.replace(/\n/g, '  \n'));
        return new vscode.Hover(markdown, at.range);
    }
};

const definitions = {
    provideDefinition(document, position) {
        const toFile = (name, line = 0, column = 0) => new vscode.Location(vscode.Uri.file(modulePath(document.uri.fsPath, name)), new vscode.Position(line, column));
        const imported = document.lineAt(position).text.match(/^\s*import\s+(?:(["'])(.+?)\1|(<\w+>))/);
        if (imported && position.character < imported[0].length && modulePath(document.uri.fsPath, imported[2] ?? imported[3])) return toFile(imported[2] ?? imported[3]);
        const at = target(document, position);
        const found = at && find(document, position, at.qualifier, at.name);
        if (!found || found.builtin) return;
        if (found.file) return toFile(found.file, found.line, found.column);
        // a field or method of an imported type
        const typed = at.qualifier && find(document, position, undefined, at.qualifier)?.type?.match(/^(\w+)\./)?.[1];
        const module = typed && find(document, position, undefined, typed);
        if (module?.kind === 'import') return toFile(module.path, found.line, found.column);
        return new vscode.Location(document.uri, new vscode.Position(found.line, found.column));
    }
};

// The call the cursor is inside, the function or constructor it calls, and its parameters
function callInfo(document, position, prefix) {
    const call = lang.callAt(prefix);
    let found = call && find(document, position, call.qualifier, call.name);
    if (!found) return;
    if (found.kind === 'class') {
        const symbols = found.file ? analyse(document).load(found.file) : lang.parseSymbols(document.getText());
        found = symbols.find(s => s.name === 'constructor' && s.container?.name === found.name);
        if (!found) return;
    }
    const params = lang.parameters(found.detail);
    return { call, found, params, names: params.map(p => p.match(/(\w+)\s*$/)?.[1]) };
}

const signatures = {
    provideSignatureHelp(document, position) {
        const prefix = prefixOf(document, position);
        const info = callInfo(document, position, prefix);
        if (!info) return;
        const { call, found, params, names } = info;
        const signature = new vscode.SignatureInformation(found.detail, found.doc);
        signature.parameters = params.map(p => new vscode.ParameterInformation(p));
        const help = new vscode.SignatureHelp();
        help.signatures = [signature];
        // `f(1, size: |`: the named parameter, not the position
        const named = names.indexOf(prefix.match(/[(,]\s*(\w+)\s*:[^,]*$/)?.[1]);
        help.activeParameter = named >= 0 ? named : params.at(-1)?.endsWith('...') ? Math.min(call.argument, params.length - 1) : call.argument;
        return help;
    }
};

// At the start of an argument: `name:` for each parameter not given by name yet
function namedArgCompletions(document, position, prefix) {
    if (!/[(,]\s*\w*$/.test(prefix)) return [];
    const info = callInfo(document, position, prefix);
    if (!info) return [];
    const given = new Set([...lang.mask(prefix.slice(info.call.open)).matchAll(/[(,]\s*(\w+)\s*:/g)].map(m => m[1]));
    return info.names.filter(n => n && !given.has(n)).map((name, i) => {
        const item = new vscode.CompletionItem(`${name}:`, vscode.CompletionItemKind.Field);
        item.insertText = `${name}: `;
        item.detail = info.params[info.names.indexOf(name)];
        item.sortText = `0${i}`;
        return item;
    });
}

const outline = {
    provideDocumentSymbols(document) {
        const made = new Map();
        const roots = [];
        for (const s of lang.parseSymbols(document.getText())) {
            // locals and parameters would drown the outline
            if (s.kind === 'parameter' || (s.kind === 'variable' && s.container) || s.inherited) continue;
            const full = new vscode.Range(s.line, 0, s.endLine ?? s.line, document.lineAt(s.endLine ?? s.line).text.length);
            const name = new vscode.Range(s.line, s.column, s.line, s.column + s.name.length);
            const symbol = new vscode.DocumentSymbol(s.name, s.detail, vscode.SymbolKind[KINDS[s.kind]], full, full.contains(name) ? name : full);
            made.set(s, symbol);
            (made.get(s.container)?.children ?? roots).push(symbol);
        }
        return roots;
    }
};

// --- Copy hints from `bud --check`: `copies` / `shares` in front of an argument or after an `=` ---

const copyHints = new Map(); // file -> Map(key -> hint)
const hintsChanged = new vscode.EventEmitter();

// Column where argument `arg` (or the one named `param:`) of the first `call(` on the line starts
// shortcut: only the first call of that name on the line, and only calls that start on that line
// generics: in a declaration `<...>` holds types, whose commas do not split parameters
function argumentColumn(text, call, arg, param, generics = false) {
    const code = lang.mask(text);
    const found = new RegExp(`\\b${call}\\s*(?:<[^()]*>)?\\s*\\(`).exec(code);
    if (!found) return undefined;
    const starts = [];
    let depth = 0, start = found.index + found[0].length;
    for (let i = start; i <= code.length; i++) {
        const c = code[i];
        if (i === code.length || (depth === 0 && (c === ',' || c === ')'))) {
            const offset = code.slice(start, i).search(/\S/);
            if (offset >= 0) starts.push(start + offset);
            if (i === code.length || c === ')') break;
            start = i + 1;
        } else if ((generics ? '([{<' : '([{').includes(c)) depth++;
        else if ((generics ? ')]}>' : ')]}').includes(c)) depth--;
    }
    const named = starts.find(s => new RegExp(`^${param}\\s*:`).test(code.slice(s)));
    if (named !== undefined) return named;
    // a positional argument cannot come after a named one
    return starts.slice(0, arg + 1).some(s => /^\w+\s*:/.test(code.slice(s))) ? undefined : starts[arg];
}

function registerCopyHints(context) {
    context.subscriptions.push(hintsChanged, vscode.languages.registerInlayHintsProvider('floral', {
        onDidChangeInlayHints: hintsChanged.event,
        provideInlayHints(document, range) {
            const hints = [];
            for (const h of copyHints.get(document.uri.fsPath)?.values() ?? []) {
                const line = h.line - 1;
                if (line < range.start.line || line > range.end.line || line >= document.lineCount) continue;
                const text = document.lineAt(line).text;
                let column, before;
                if (h.call !== undefined || h.def !== undefined) {
                    column = argumentColumn(text, h.call ?? h.def, h.arg, h.param, h.def !== undefined);
                    before = true;
                } else if (h.item !== undefined) {
                    // a `/* */` earlier on the line moves columns, then the first mention is the best guess
                    column = text.startsWith(h.item, h.column) ? h.column : new RegExp(`\\b${h.item}\\b`).exec(lang.mask(text))?.index;
                    before = true;
                } else {
                    const found = new RegExp(`\\b${h.name}\\s*\\??\\s*=(?!=)`).exec(lang.mask(text));
                    column = found && found.index + found[0].length;
                }
                if (column === undefined || column === null) continue;
                const hint = new vscode.InlayHint(new vscode.Position(line, column), h.kind, vscode.InlayHintKind.Parameter);
                hint.tooltip = h.kind === 'lock' ? 'A lock is taken here: other threads using this value wait.'
                    : h.def !== undefined
                    ? (h.kind === 'copy' ? 'Each call and spawn gets its own copy of this argument: the caller does not see changes to it.' : 'Calls get the caller\'s value itself: changes through it are seen by the caller. A const one is copied on spawn.')
                    : h.kind === 'copy'
                    ? 'This value is copied here: changes on either side are not seen by the other.'
                    : 'A reference to the same value: changes through either name are seen by both.';
                if (before) hint.paddingRight = true; else hint.paddingLeft = true;
                hints.push(hint);
            }
            // the compiler's type in front of a name declared without one: `let <List<Int>> xs = ...`
            const showTypes = vscode.workspace.getConfiguration('floral', document.uri).get('inlineTypes');
            for (const [key, type] of showTypes ? compilerTypes.get(document.uri.fsPath) ?? [] : []) {
                const [lineText, name] = key.split(':');
                const line = Number(lineText) - 1;
                if (line < range.start.line || line > range.end.line || line >= document.lineCount) continue;
                const found = new RegExp(`\\b(?:let|const|shared|unsafe)\\s+(?=${name}\\b)`).exec(lang.mask(document.lineAt(line).text));
                if (!found) continue;
                const label = type.replace(/^shared /, '').replace(/\bInteger\b/g, 'Int'); // `shared` is already written
                const hint = new vscode.InlayHint(new vscode.Position(line, found.index + found[0].length), label, vscode.InlayHintKind.Type);
                hint.paddingRight = true;
                hints.push(hint);
            }
            return hints;
        },
    }));
}

// --- "spawned at N places" above functions that run as threads ---

function registerSpawnLens(context) {
    context.subscriptions.push(vscode.languages.registerCodeLensProvider('floral', {
        provideCodeLenses(document) {
            if (!vscode.workspace.getConfiguration('floral', document.uri).get('spawnLens')) return [];
            const code = lang.mask(document.getText());
            // shortcut: counts spawns in this file only, by name; a method and a function of the same name count together
            const sites = new Map();
            for (const m of code.matchAll(/\bspawn\s+(?:[\w!?]+\.)*(\w+)\s*(?:<[^()]*>)?\s*\(/g)) {
                const position = document.positionAt(m.index);
                sites.set(m[1], [...sites.get(m[1]) ?? [], new vscode.Location(document.uri, position)]);
            }
            return lang.parseSymbols(document.getText())
                .filter(s => (s.kind === 'function' || s.kind === 'method') && !s.inherited && sites.has(s.name))
                .map(s => {
                    const where = sites.get(s.name);
                    const at = new vscode.Position(s.line, s.column);
                    return new vscode.CodeLens(new vscode.Range(at, at), {
                        title: `spawned at ${where.length} place${where.length === 1 ? '' : 's'}`,
                        command: 'editor.action.showReferences',
                        arguments: [document.uri, at, where],
                    });
                });
        },
    }));
}

// --- Diagnostics from `bud --check` ---

function registerDiagnostics(context) {
    const collection = vscode.languages.createDiagnosticCollection('floral');
    const output = vscode.window.createOutputChannel('Floral');
    const results = new Map(); // checked file -> its diagnostics, which may point into imports
    const running = new Map();
    const timers = new Map();
    let warned = false;

    const publish = () => {
        const byFile = new Map();
        copyHints.clear();
        compilerTypes.clear();
        narrowedTypes.clear();
        for (const list of results.values()) {
            for (const d of list) {
                if (d.severity === 'type') {
                    const byName = d.narrowed ? narrowedTypes : compilerTypes;
                    if (!byName.has(d.file)) byName.set(d.file, new Map());
                    const types = byName.get(d.file);
                    if (!types.has(`${d.line}:${d.name}`)) types.set(`${d.line}:${d.name}`, d.type); // template instances repeat them
                    continue;
                }
                if (d.severity === 'hint') {
                    if (!copyHints.has(d.file)) copyHints.set(d.file, new Map());
                    copyHints.get(d.file).set(`${d.line}:${d.kind}:${d.call ?? ''}:${d.arg ?? ''}:${d.name ?? ''}:${d.item ?? ''}:${d.column ?? ''}`, d); // template instances repeat them
                    continue;
                }
                if (!byFile.has(d.file)) byFile.set(d.file, new Map());
                byFile.get(d.file).set(`${d.line}:${d.message}`, d);
            }
        }
        collection.clear();
        for (const [file, list] of byFile) {
            const lines = readFile(file).split(/\r?\n/);
            collection.set(vscode.Uri.file(file), [...list.values()].map(d => {
                const line = Math.min(Math.max(d.line - 1, 0), lines.length - 1);
                const range = new vscode.Range(line, lines[line].search(/\S|$/), line, lines[line].trimEnd().length);
                const severity = d.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error;
                const diagnostic = new vscode.Diagnostic(range, lang.shortMessage(d.message), severity);
                diagnostic.source = 'bud';
                return diagnostic;
            }));
        }
        hintsChanged.fire();
    };

    const broken = detail => {
        output.appendLine(detail);
        if (warned) return;
        warned = true;
        vscode.window.showWarningMessage('Floral: error checking is off, could not run `bud --check`. Rebuild the compiler (npm run build) or set its path.', 'Open Settings', 'Show Log')
            .then(choice => {
                if (choice === 'Open Settings') vscode.commands.executeCommand('workbench.action.openSettings', 'floral');
                if (choice === 'Show Log') output.show();
            });
    };

    const stop = key => {
        clearTimeout(timers.get(key));
        const old = running.get(key);
        if (old?.pid) old.kill(); // one that never started has no pid, and kill() on it signals our own process group
        running.delete(key);
    };

    const check = document => {
        const key = document.uri.fsPath;
        stop(key);
        const child = execFile(compiler(), [key, '--check', '--stdin'], { cwd: path.dirname(key), timeout: 15000, maxBuffer: 4 << 20 }, (error, stdout, stderr) => {
            if (running.get(key) !== child) return; // superseded or closed
            running.delete(key);
            try {
                const found = JSON.parse(stdout.trim().split('\n').pop());
                // a file with an error reports no types: keep the last ones, so completions still work while typing
                const stale = found.some(d => d.severity === 'type') ? [] : (results.get(key) ?? []).filter(d => d.severity === 'type');
                results.set(key, [...found, ...stale]);
            } catch {
                results.delete(key);
                broken(`${compiler()} ${key} --check\n${error?.message ?? ''}\n${stderr}${stdout}`);
            }
            publish();
        });
        running.set(key, child);
        child.stdin.on('error', () => {}); // the compiler may exit before reading
        child.stdin.end(document.getText());
    };

    const wanted = document => document.languageId === 'floral' && document.uri.scheme === 'file'
        && vscode.workspace.getConfiguration('floral', document.uri).get('check') !== 'off';

    const schedule = (document, delay) => {
        if (!wanted(document)) return;
        const key = document.uri.fsPath;
        clearTimeout(timers.get(key));
        timers.set(key, setTimeout(() => check(document), delay));
    };

    const checkOpen = () => vscode.workspace.textDocuments.forEach(d => schedule(d, 0));

    context.subscriptions.push(collection, output,
        vscode.workspace.onDidOpenTextDocument(d => schedule(d, 0)),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (vscode.workspace.getConfiguration('floral', e.document.uri).get('check') === 'onType') schedule(e.document, 400);
        }),
        // a saved file may be imported by the others
        vscode.workspace.onDidSaveTextDocument(d => { if (d.languageId === 'floral') checkOpen(); }),
        vscode.workspace.onDidCloseTextDocument(d => { stop(d.uri.fsPath); results.delete(d.uri.fsPath); publish(); }),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (!e.affectsConfiguration('floral')) return;
            warned = false;
            results.clear();
            publish();
            checkOpen();
        }),
        { dispose: () => [...timers.keys()].forEach(stop) });
    checkOpen();
}

// --- Running, building ---

function runTask(name, execution) {
    const task = new vscode.Task({ type: 'floral', task: name }, vscode.TaskScope.Workspace, name, 'floral', execution, []);
    task.presentationOptions = { clear: true, focus: true }; // focus, so programs can read stdin
    return vscode.tasks.executeTask(task);
}

// the active Floral file, saved
async function currentFile() {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.languageId !== 'floral' || document.isUntitled) {
        vscode.window.showErrorMessage('Open a saved Floral file first.');
        return;
    }
    if (document.isDirty && !await document.save()) return;
    return document.uri.fsPath;
}

// a .bconfig's scripts: each is one command, or a list of lines that are joined with spaces
function readScripts(file) {
    const scripts = JSON.parse(fs.readFileSync(file, 'utf8')).scripts ?? {};
    return Object.fromEntries(Object.entries(scripts).map(([name, script]) => [name, Array.isArray(script) ? script.join(' ') : script]));
}

// a .bconfig script, run in the config's folder
function runScript(label, script, configFile) {
    // not the user's login shell: that rebuilds PATH and can lose the compiler this window sees
    const shell = process.platform === 'win32' ? {} : { executable: '/bin/sh', shellArgs: ['-c'], env: process.env };
    return runTask(label, new vscode.ShellExecution(script, { cwd: path.dirname(configFile), ...shell }));
}

// A script in a .bconfig next to the file that runs it (`bud --run main.bud --cflags ...`), so Run gets its flags
function scriptFor(file) {
    const dir = path.dirname(file);
    const name = path.basename(file);
    for (const config of fs.readdirSync(dir).filter(f => f.endsWith('.bconfig')).sort()) {
        try {
            const scripts = readScripts(path.join(dir, config));
            const found = Object.entries(scripts).find(([, script]) => /--run\b/.test(script) && new RegExp(`(^|[\\s/'"])${name.replace(/\./g, '\\.')}($|[\\s'"])`).test(script));
            if (found) return { label: found[0], script: found[1], configFile: path.join(dir, config) };
        } catch { } // an invalid .bconfig shows up in the scripts view
    }
}

// arguments go to the process as a list, so odd file names are never read by a shell
function fileCommand(name, args, useScript = false) {
    return vscode.commands.registerCommand(name, async () => {
        const file = await currentFile();
        if (!file) return;
        const script = useScript && scriptFor(file);
        if (script) return runScript(script.label, script.script, script.configFile);
        const extra = vscode.workspace.getConfiguration('floral').get('runArguments') ?? [];
        await runTask(`${name.split('.')[1]} ${path.basename(file)}`,
            new vscode.ProcessExecution(compiler(), [file, ...args(file), ...extra], { cwd: path.dirname(file) }));
    });
}

async function showCpp() {
    const file = await currentFile();
    if (!file) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floral-cpp-'));
    const generated = path.join(dir, 'generated.cppm');
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Generating C++…' }, () =>
        new Promise(resolve => execFile(compiler(), [file, '--generate'], { cwd: dir, timeout: 120000 }, resolve)));
    if (!fs.existsSync(generated)) {
        vscode.window.showErrorMessage('No C++ was generated, check the Problems panel.');
        return;
    }
    const document = await vscode.workspace.openTextDocument(generated);
    await vscode.languages.setTextDocumentLanguage(document, 'cpp');
    await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true });
}

// --- Bconfig Scripts Tree View ---

function registerBconfigView(context) {
    const changed = new vscode.EventEmitter();
    const item = (label, props, state = vscode.TreeItemCollapsibleState.None) => Object.assign(new vscode.TreeItem(label, state), props);

    const provider = {
        onDidChangeTreeData: changed.event,
        getTreeItem: element => element,
        async getChildren(element) {
            if (element) {
                return Object.entries(element.scripts).map(([name, script]) => {
                    const child = item(name, { description: script, tooltip: script, script, configFile: element.configFile, contextValue: 'floralScript', iconPath: new vscode.ThemeIcon('play') });
                    child.command = { command: 'floral.runScript', title: 'Run Script', arguments: [child] };
                    return child;
                });
            }
            const items = [];
            for (const uri of await vscode.workspace.findFiles('**/*.bconfig', '**/node_modules/**')) {
                try {
                    const scripts = readScripts(uri.fsPath);
                    if (Object.keys(scripts).length === 0) continue;
                    items.push(item(vscode.workspace.asRelativePath(uri), { scripts, configFile: uri.fsPath, iconPath: new vscode.ThemeIcon('json') }, vscode.TreeItemCollapsibleState.Expanded));
                } catch {
                    items.push(item(vscode.workspace.asRelativePath(uri), { description: 'invalid JSON', scripts: {}, resourceUri: uri, iconPath: new vscode.ThemeIcon('warning') }));
                }
            }
            return items;
        }
    };

    const watcher = vscode.workspace.createFileSystemWatcher('**/*.bconfig');
    const refresh = () => changed.fire();
    context.subscriptions.push(watcher,
        watcher.onDidChange(refresh), watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
        vscode.window.createTreeView('floralScripts', { treeDataProvider: provider, showCollapseAll: true }),
        vscode.commands.registerCommand('floral.refreshScripts', refresh),
        vscode.commands.registerCommand('floral.runScript', element => {
            if (!element?.script) return;
            return runScript(element.label, element.script, element.configFile);
        }));
}

// --- Activate ---

function activate(context) {
    const floral = { language: 'floral' };
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(floral, completions, '.', '{', '(', ','),
        vscode.languages.registerHoverProvider(floral, hovers),
        vscode.languages.registerDefinitionProvider(floral, definitions),
        vscode.languages.registerSignatureHelpProvider(floral, signatures, '(', ','),
        vscode.languages.registerDocumentSymbolProvider(floral, outline),
        fileCommand('floral.runFile', () => ['--run'], true),
        fileCommand('floral.runSanitized', () => ['--run', '--sanitize']),
        fileCommand('floral.buildFile', file => ['-o', file.replace(/\.bud$/, '')]),
        vscode.commands.registerCommand('floral.showCpp', showCpp));
    registerDiagnostics(context);
    registerCopyHints(context);
    registerSpawnLens(context);
    registerBconfigView(context);
    spawnTree.register(context, vscode, compiler, readFile);
}

function deactivate() {}

module.exports = { activate, deactivate };
