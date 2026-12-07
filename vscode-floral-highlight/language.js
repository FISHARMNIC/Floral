// Language knowledge with no VS Code dependency, so `node test.js` can check it.

// "signature|description"; the name is the text before `(` or `:`
const table = rows => Object.fromEntries(rows.map(row => {
    const [signature, doc] = row.split('|');
    return [signature.match(/^[\w.]+/)[0], { signature, doc }];
}));

// Mirrors src/compiler/Scope.ts and DTypes.ts: update both together
const FUNCTIONS = table([
    'print(values...)|Prints its arguments separated by spaces.',
    'sleep_ms(Int ms)|Pauses the current thread.',
    'waitUntil(Bool condition)|Blocks until the condition is true.',
    'timeout(Handler<T> | Future<String> child, Int ms) -> TimeoutResponse<T>|Waits at most `ms`. Check `.fail` before reading `.res`.',
    'toInteger(String value) -> Int|Parses an integer.',
    'toFloat(String value) -> Float|Parses a float.',
    'toString(value) -> String|Formats a value as text.',
    'complex(Float real, Float imag) -> Complex|Makes a complex number.',
    'copy(T value) -> T|A deep copy of a list, struct or optional. Class objects are never copied.',
    'genlist<T>(Int n) -> List<T>|A list of `n` zero values.',
    'send(String msg)|Sends a message to the parent thread.',
    'receive() -> Future<String>|Next message from the parent: `await` it.',
    'canReceive() -> Bool|Whether a message from the parent is waiting.',
    'pending() -> Int|Number of messages from the parent waiting.',
]);

const mathFns = (names, args, ret) => names.split(' ').map(n => `${n}(${args}) -> ${ret}|`);

const OBJECTS = {
    io: table(['print(values...)|Prints its arguments.', 'prompt(message...) -> String|Shows a message and reads a line.']),
    file: table([
        'read(String path) -> String|File contents, empty on error.',
        'write(String path, String content) -> Bool|Replaces the file.',
        'append(String path, String content) -> Bool|Appends to the file.',
        'exists(String path) -> Bool|Whether a file or directory exists.',
        'delete(String path) -> Bool|Deletes a file.',
        'mkdir(String path) -> Bool|Creates a directory and its parents.',
        'size(String path) -> Int|Size in bytes, -1 on error.',
        'listDir(String path) -> List<String>|Names in a directory.',
        'resolve(String filename) -> String|Path relative to the source file.',
    ]),
    web: table(['fetch(String url) -> String|Response body, empty on error.']),
    process: table(['exec(String command) -> String|Runs a shell command and returns its output.']),
    math: table([
        ...mathFns('sin cos tan asin acos atan sqrt abs floor ceil round log log2 log10 exp', 'Float x', 'Float'),
        ...mathFns('pow', 'Float base, Float exp', 'Float'),
        ...mathFns('atan2', 'Float y, Float x', 'Float'),
        ...mathFns('min max', 'Float a, Float b', 'Float'),
        ...mathFns('minInt maxInt', 'Int a, Int b', 'Int'),
        ...mathFns('absInt', 'Int x', 'Int'),
        ...mathFns('random pi', '', 'Float'),
        ...mathFns('randomInt', 'Int min, Int max', 'Int'),
    ]),
};

const number = ['toString() -> String|', 'toByte() -> Byte|'];
const METHODS = {
    Int: table([...number, 'toFloat() -> Float|']),
    Float: table([...number, 'toInteger() -> Int|']),
    Bool: table(['toString() -> String|']),
    String: table([
        'length() -> Int|', 'at(Int i) -> String|Character at `i`; negative counts from the end.',
        'slice(Int start, Int end?) -> String|Substring, end exclusive.', 'split(String delim) -> List<String>|',
        'indexOf(String find) -> Int|', 'toInteger() -> Int|', 'toFloat() -> Float|', 'toString() -> String|',
    ]),
    List: table([
        'length() -> Int|', 'push(item)|Appends to the end.', 'pop() -> item|Removes the last item.',
        'pushFront(item)|Inserts at the start.', 'popFront() -> item|Removes the first item.', 'tryPop() -> item?|Removes the last item, or gives None when empty.', 'tryPopFront() -> item?|Removes the first item, or gives None when empty.',
        'delete(Int index)|Removes the item at `index`.', 'resize(Int size)|',
        'join(String sep) -> String|', 'map(fn) -> List|The callback needs an explicit return type.',
        'filter(fn) -> List|Keeps items where `fn` is true.', 'reduce(fn) -> value|`fn(acc, item)`.',
        'forEach(fn)|', 'sort(comparator?)|Stable, in place. Negative result puts `a` first.',
        'next() -> Handler|Waits for any handler in the list to finish and removes it.',
    ]),
    Handler: table([
        'send(String msg)|Sends a message to the thread.', 'receive() -> Future<String>|Next message from the thread: `await` it.',
        'canReceive() -> Bool|', 'pending() -> Int|Messages waiting.', 'done() -> Bool|Whether the thread has finished.',
    ]),
    Timer: table(['start()|Starts the stopwatch.', 'finish() -> Int|Milliseconds since `start`.']),
    Signal: table(['wait() -> T|Blocks until `notify`.', 'notify(T value?)|Wakes all waiting threads.']),
    Complex: table(['real() -> Float|', 'imag() -> Float|', 'abs() -> Float|', 'arg() -> Float|', 'norm() -> Float|', 'conj() -> Complex|']),
};

const THREAD = {
    'thread': table(['id: Int|This thread\'s id.', 'cancelled: Bool|Set when a `timeout` gave up on this thread.', 'parent: object|Messaging with the spawning thread.', 'children: object|Threads spawned by this one.']),
    'thread.parent': table(['send(String msg)|Sends a message to the parent.', 'receive() -> Future<String>|', 'canReceive() -> Bool|', 'pending() -> Int|']),
    'thread.children': table(['pending() -> Int|Spawned threads still running.']),
};

const KEYWORDS = 'let const shared unsafe def function return if elif else while repeat break continue try catch spawn await lambda type class import export as declare end true false this exposes lock'.split(' ');
const TYPES = 'Int Integer Float String Bool Byte Complex None List Handler Future Signal Timer Function TimeoutResponse Optional'.split(' ');

// Blanks comments and string contents, keeping every column; `${...}` stays code
function mask(text) {
    let out = '', i = 0;
    const stack = []; // open quotes, and brace depths of interpolations
    const blank = s => s.replace(/[^\n]/g, ' ');
    while (i < text.length) {
        const c = text[i], top = stack.at(-1);
        if (typeof top === 'string') {
            if (c === '\\') { out += blank(text.slice(i, i + 2)); i += 2; continue; }
            if (c === top) { stack.pop(); out += c; }
            else if (c === '$' && text[i + 1] === '{') { stack.push(0); out += '${'; i += 2; continue; }
            else out += blank(c);
        } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
            const close = text[i + 1] === '/' ? '\n' : '*/';
            let end = text.indexOf(close, i + 2);
            end = end < 0 ? text.length : end + (close === '*/' ? 2 : 0);
            out += blank(text.slice(i, end)); i = end; continue;
        } else {
            if (c === '"' || c === "'") stack.push(c);
            else if (c === '{' && typeof top === 'number') stack[stack.length - 1]++;
            else if (c === '}' && typeof top === 'number') { if (top === 0) stack.pop(); else stack[stack.length - 1]--; }
            out += c;
        }
        i++;
    }
    return out;
}

// True when the end of `prefix` (the document up to the cursor) is inside a string or comment
function inText(prefix) {
    return !mask(prefix + '\u0001').endsWith('\u0001');
}

// Splits on commas outside of any bracket
function splitArgs(text) {
    const parts = [''];
    let depth = 0;
    for (const c of text) {
        if ('([{<'.includes(c)) depth++;
        else if (')]}>'.includes(c) && depth > 0) depth--;
        if (c === ',' && depth === 0) parts.push('');
        else parts[parts.length - 1] += c;
    }
    return parts.map(p => p.trim()).filter(Boolean);
}

// The base name used to look methods up: `shared List<Int>` -> List
function baseType(type) {
    const base = type?.replace(/^(?:(?:shared|const|unsafe)\s+|\$)+/, '').replace(/<.*/, '').replace(/\?$/, '').trim();
    return base === 'Integer' || base === 'Byte' ? 'Int' : base;
}

function inferType(value = '') {
    const v = value.trim();
    if (/^["']/.test(v)) return 'String';
    if (/^-?\d+(\.\d+|f)$/.test(v)) return 'Float';
    if (/^-?\d+$/.test(v)) return 'Int';
    if (/^(true|false)$/.test(v)) return 'Bool';
    if (/^(\[|genlist\b)/.test(v)) return 'List';
    if (/^spawn\b/.test(v)) return 'Handler';
    // construction: Name(...), Name {...}, m.Name<T>(...)
    return v.match(/^((?:\w+\.)?[A-Z]\w*)\s*(?:<.*>)?\s*[({]/)?.[1];
}

const DEF = /^(\s*)(?:export\s+)?(?:declare\s+)?(?:local\s+)?(def|function|class|type|struct)\s+([A-Za-z_]\w*)/;
const VARIABLE = /^\s*(?:export\s+)?(?:declare\s+)?(?:(?:let|const|shared|unsafe)\s+)+(?:(\$?(?:\w+\.)?[A-Z]\w*(?:<.*>)?\??)\s+)?([A-Za-z_]\w*)\s*(?:=\s*(.*))?;?\s*$/;

// Every declaration in a file. `scope` is the [first, last] line it is visible in, undefined for globals
function parseSymbols(text) {
    const raw = text.split(/\r?\n/);
    const code = mask(raw.join('\n')).split('\n');
    const symbols = [];
    const blocks = []; // enclosing def/class symbols
    const indentOf = line => line.match(/^\s*/)[0].length;

    code.forEach((line, i) => {
        if (!line.trim()) return;
        while (blocks.length && i > blocks.at(-1).endLine) blocks.pop();
        const owner = blocks.at(-1);
        const add = (name, kind, extra = {}) => {
            const symbol = {
                name, kind, line: i,
                column: Math.max(0, raw[i].search(new RegExp(`\\b${name}\\b`))),
                detail: raw[i].trim().replace(/\s*(\/\/.*)?$/, '').replace(/:$/, ''),
                scope: owner && [owner.line, owner.endLine],
                container: owner,
                ...extra,
            };
            symbols.push(symbol);
            return symbol;
        };

        const imported = raw[i].match(/^\s*import\s+(["'])(.+?)\1\s+as\s+([A-Za-z_]\w*)/);
        if (imported && /^\s*import\b/.test(line)) { add(imported[3], 'import', { path: imported[2] }); return; }

        const def = line.match(DEF);
        if (def) {
            const [, indent, keyword, name] = def;
            const isFunction = keyword === 'def' || keyword === 'function';
            const kind = isFunction ? (owner?.kind === 'class' ? 'method' : 'function') : keyword === 'class' ? 'class' : 'type';
            let endLine = i;
            for (let j = i + 1; j < code.length; j++) {
                if (!code[j].trim()) continue;
                // a closing bracket of a wrapped header is not the end of the block
                if (indentOf(code[j]) <= indent.length && !/^\s*[)\]}]/.test(code[j])) break;
                endLine = j;
            }
            const symbol = add(name, kind, { endLine, exported: /^\s*export\b/.test(line) });
            if (isFunction) {
                // the header may wrap over several lines
                const header = code.slice(i, endLine + 1).join(' ');
                const open = header.indexOf('(');
                let close = open, depth = 0;
                for (; open >= 0 && close < header.length; close++) {
                    if (header[close] === '(') depth++;
                    else if (header[close] === ')' && --depth === 0) break;
                }
                symbol.params = open >= 0 && open < line.length ? splitArgs(header.slice(open + 1, close)) : [];
                symbol.returns = header.slice(open >= 0 ? close : 0).match(/^\)?[^:]*?->\s*([^:=]+)/)?.[1].trim();
                for (const param of symbol.params) {
                    const [, type, paramName] = param.match(/^(.*?)\s*\b(\w+)$/) ?? [];
                    if (paramName) add(paramName, 'parameter', { type: type || undefined, detail: param, scope: [i, endLine], container: symbol });
                }
                blocks.push(symbol);
            } else if (kind === 'class') {
                blocks.push(symbol);
            } else {
                const body = code.slice(i, code.length).join(' ').match(/^[^{]*\{([^}]*)\}/)?.[1];
                symbol.fields = splitArgs(body ?? '').map(f => f.match(/^(.*?)\s*\b(\w+)$/)).filter(Boolean)
                    .map(([, type, fieldName]) => ({ name: fieldName, type }));
            }
            return;
        }

        // `shared Int age exposes(get: getAge, ...)` declares the field and a method per pair, the list may wrap
        const [declaration, rest] = line.split(/\s+exposes\s*\(/);
        let exposes = rest;
        for (let j = i + 1; exposes !== undefined && !exposes.includes(')') && j < code.length; j++) exposes += ' ' + code[j];
        const variable = declaration.match(VARIABLE);
        if (variable) {
            const [, type, name] = variable;
            const value = variable[3] === undefined ? undefined : raw[i].slice(raw[i].indexOf('=') + 1).split(/\s+exposes\s*\(/)[0];
            add(name, owner?.kind === 'class' ? 'field' : 'variable', {
                type: type || inferType(value),
                exported: /^\s*export\b/.test(line),
            });
            const plain = type?.replace(/\?$/, '');
            const item = plain?.match(/^List<(.*)>$/)?.[1];
            const shapes = { get: [[], type], set: [[`${type} value`]], update: [[`Function<${type}, ${type}> fn`]], push: [[`${item} item`]], pushFront: [[`${item} item`]] };
            for (const [, op, method] of (owner?.kind === 'class' && type && exposes || '').matchAll(/(\w+)\s*:\s*(\w+)/g)) {
                const [params, returns] = shapes[op] ?? [[]];
                add(method, 'method', { params, returns, container: owner });
            }
        }
        for (const [, name] of line.matchAll(/\brepeat\s*\(\s*let\s+(\w+)/g)) add(name, 'variable', { type: 'Int' });
        // `if (let n = x):` and `while (let n = x):`, the type comes from the compiler
        for (const [, name] of line.matchAll(/\b(?:if|elif|while)\s*\(\s*let\s+(\w+)/g)) add(name, 'variable');
        // shortcut: a lambda's parameters are visible on its own line only, widen the scope if lambdas span lines
        for (const [, list] of line.matchAll(/\b(?:lambda|lam)\s*\(([^)]*)\)/g)) {
            for (const param of splitArgs(list)) {
                const [, type, paramName] = param.trim().match(/^(.*?)\s*\b(\w+)$/) ?? [];
                if (paramName) add(paramName, 'parameter', { type: type || undefined, detail: param.trim(), scope: [i, i] });
            }
        }
        for (const [, name] of line.matchAll(/\bcatch\s*\(\s*(\w+)/g)) add(name, 'variable', { type: 'String' });
    });

    // `export name` on its own exports an earlier declaration
    for (const [, name] of code.join('\n').matchAll(/^export[ \t]+(\w+)[ \t]*;?[ \t]*$/gm)) {
        for (const s of symbols) if (s.name === name && !s.container) s.exported = true;
    }
    return symbols;
}

// Declarations visible on a line, innermost and latest first
function visible(symbols, line) {
    const size = s => s.scope ? s.scope[1] - s.scope[0] : Infinity;
    const callable = s => ['function', 'class', 'type', 'import', 'method', 'field'].includes(s.kind);
    return symbols
        .filter(s => (!s.scope || (line >= s.scope[0] && line <= s.scope[1])) && (callable(s) || s.line <= line))
        .sort((a, b) => size(a) - size(b) || b.line - a.line);
}

// A chain of names a hover or completion can stand after: `a`, `status.job`, `list[0].name`, `make().x`, `x!.y`
const CHAIN = String.raw`[A-Za-z_]\w*(?:\([^()]*\)|\[[^\[\]]*\])*!?(?:\.[A-Za-z_]\w*(?:\([^()]*\)|\[[^\[\]]*\])*!?)*`;

// The first type argument: `List<Handler<Int>>` -> Handler<Int>
function firstArg(type) {
    const inner = type?.match(/<(.*)>/)?.[1];
    return inner && splitArgs(inner)[0].trim();
}

// The type of a member, with `T` and `item` filled in from the type it was found on (`TimeoutResponse<Int>`.res is Int)
function memberType(member, container) {
    const type = member.type ?? member.returns;
    return ['T', 'item', 'value'].includes(type) ? firstArg(container) ?? type : type;
}

// What a value of `type` has after a `.`
function typeMembers(type, symbols, scope, load) {
    let base = baseType(type);
    let pool = symbols;
    const [alias, inner] = base?.includes('.') ? base.split('.') : [];
    if (inner) {
        const module = scope.find(s => s.kind === 'import' && s.name === alias);
        pool = module ? load(module.path) : [];
        base = inner;
    }
    if (Object.hasOwn(METHODS, base)) return builtinMembers(METHODS[base]);
    const declared = pool.find(s => (s.kind === 'class' || s.kind === 'type') && s.name === base);
    if (declared?.kind === 'class') return pool.filter(s => s.container === declared && s.kind === 'method' && !s.name.startsWith('__') && s.name !== 'constructor');
    if (declared) return (declared.fields ?? []).map(f => ({ name: f.name, kind: 'field', type: f.type, detail: `${f.type} ${f.name}`, line: declared.line, column: 0 }));
    if (base === 'TimeoutResponse') return builtinMembers(table(['fail: Bool|True if it did not finish in time.', 'res: T|The result, valid when `fail` is false.']));
}

// What can follow `qualifier.`, where qualifier is a CHAIN; `load(path)` gives an imported file's symbols
function members(symbols, line, qualifier, load) {
    if (Object.hasOwn(THREAD, qualifier)) return builtinMembers(THREAD[qualifier]);
    const scope = visible(symbols, line);
    const segments = qualifier.match(/[A-Za-z_]\w*(?:\([^()]*\)|\[[^\[\]]*\])*!?/g) ?? [];
    // `[i]` takes the item type, a call the result: both already are the type below
    const indexed = (segment, type) => (segment.match(/\[/g) ?? []).reduce(t => firstArg(t), type);
    const name = segment => segment.match(/^\w+/)[0];

    let list, type;
    const root = scope.find(s => s.name === name(segments[0]));
    if (!root && Object.hasOwn(OBJECTS, name(segments[0]))) list = builtinMembers(OBJECTS[name(segments[0])]);
    else if (root?.kind === 'import') list = load(root.path).filter(s => s.exported && !s.container);
    else type = indexed(segments[0], root?.kind === 'function' ? root.returns : root?.type);

    for (const segment of segments.slice(1)) {
        const found = (list ?? typeMembers(type, symbols, scope, load) ?? []).find(m => m.name === name(segment) && !m.guess);
        if (!found) { type = undefined; list = undefined; break; }
        type = indexed(segment, memberType(found, type));
        list = undefined;
    }
    const result = list ?? typeMembers(type, symbols, scope, load);
    if (result) return result;

    // type unknown: offer every method rather than nothing
    const all = new Map();
    for (const group of Object.values(METHODS)) for (const m of builtinMembers(group)) all.set(m.name, m);
    return [...all.values()].map(m => ({ ...m, guess: true }));
}

function builtinMembers(group) {
    return Object.entries(group).map(([name, entry]) => ({
        name, kind: entry.signature.includes('(') ? 'method' : 'field', detail: entry.signature, doc: entry.doc, builtin: true,
        type: entry.signature.match(/(?:->|^\w+:)\s*([^|]+?)\s*$/)?.[1],
    }));
}

// The declaration or builtin a (possibly qualified) name refers to
function lookup(symbols, line, qualifier, name, load) {
    if (qualifier) {
        const found = members(symbols, line, qualifier, load).find(m => m.name === name && !m.guess);
        const module = visible(symbols, line).find(s => s.name === qualifier && s.kind === 'import');
        return found && module ? { ...found, file: module.path } : found;
    }
    const own = visible(symbols, line).find(s => s.name === name);
    if (own) return own;
    if (Object.hasOwn(FUNCTIONS, name)) return { name, kind: 'function', detail: FUNCTIONS[name].signature, doc: FUNCTIONS[name].doc, builtin: true };
}

// The call the cursor is inside: its name, qualifier and argument index
function callAt(prefix) {
    const code = mask(prefix);
    let depth = 0, commas = 0;
    for (let i = code.length - 1; i >= 0; i--) {
        const c = code[i];
        if (')]}'.includes(c)) depth++;
        else if ('([{'.includes(c)) {
            if (depth > 0) { depth--; continue; }
            if (c !== '(') { commas = 0; continue; }
            const call = code.slice(0, i).match(new RegExp(String.raw`(?:(${CHAIN})\.)?(\w+)\s*(?:<[^()]*>)?\s*$`));
            return call && { qualifier: call[1], name: call[2], argument: commas };
        } else if (c === ',' && depth === 0) commas++;
    }
}

function parameters(signature) {
    const open = signature.indexOf('(');
    let depth = 0;
    for (let i = open; open >= 0 && i < signature.length; i++) {
        if (signature[i] === '(') depth++;
        else if (signature[i] === ')' && --depth === 0) return splitArgs(signature.slice(open + 1, i));
    }
    return [];
}

// The `//` lines directly above a declaration
function docComment(text, line) {
    const lines = text.split(/\r?\n/), found = [];
    for (let i = line - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) found.unshift(lines[i].replace(/^\s*\/\/ ?/, ''));
    return found.join('\n');
}

// The compiler's grammar dumps are unreadable in a hover
const shortMessage = message => message.replace(/Expecting:? one of these possible Token sequences:.*but found:/, 'unexpected');

module.exports = { CHAIN, FUNCTIONS, OBJECTS, KEYWORDS, TYPES, mask, inText, parseSymbols, visible, members, lookup, callAt, parameters, docComment, shortMessage };
