// Language knowledge with no VS Code dependency, so `node test.js` can check it.

// "signature|description"; the name is the text before `(` or `:`
const table = rows => Object.fromEntries(rows.map(row => {
    const [signature, doc] = row.split('|');
    return [signature.match(/^[\w.]+/)[0], { signature, doc }];
}));

// Mirrors src/compiler/Scope.ts and DTypes.ts: update both together
const FUNCTIONS = table([
    'print(values...)|Prints its arguments separated by spaces.',
    'sleepMs(Int ms)|Pauses the current thread.',
    'waitUntil(Bool condition)|Blocks until the condition is true.',
    'timeoutMs(Handler<T> | Future<String> child, Int ms) -> TimeoutResponse<T>|Waits at most `ms`. Check `.fail` before reading `.res`.',
    'cancelWhen(Handler<T> child, Function<Bool> condition) -> TimeoutResponse<T>|Cancels the thread once `condition` is true, checked after each write to a shared variable. Returns when the thread ends by itself too.',
    'toInteger(String value) -> Int|Parses an integer.',
    'toFloat(String value) -> Float|Parses a float.',
    'toString(value) -> String|Formats a value as text.',
    'complex(Float real, Float imag) -> Complex|Makes a complex number.',
    'copy(T value) -> T|A deep copy of a list, struct, optional or class object (with its nested objects and shared fields).',
    'shareCopy(T value) -> shared T|A new shared value holding a deep copy. Later changes to `value` are not seen.',
    'genlist<T>(Int n) -> List<T>|A list of `n` zero values.',
    'send(String msg)|Sends a message to the parent thread.',
    'receive() -> Future<String>|Next message from the parent: `await` gives a `String?`.',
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

// Signatures come from the compiler: gen-methods.js writes methods.json when the extension is built.
// Only the descriptions live here, by method name.
const METHOD_DOCS = {
    String: {
        at: 'Character at `i`; negative counts from the end.', slice: 'Substring, end exclusive.',
        padStart: 'Pads the start to `length` chars; fill defaults to a space.', padEnd: 'Pads the end to `length` chars; fill defaults to a space.',
        includes: 'Whether `find` occurs.', indexOf: 'First match, -1 if none.', lastIndexOf: 'Last match, -1 if none.', trim: 'Without the spaces at both ends.',
        toUpperCase: 'ASCII letters only.', toLowerCase: 'ASCII letters only.', replace: 'Changes the first match.', replaceAll: 'Changes every match.', repeat: 'The string `count` times.',
    },
    List: {
        push: 'Appends to the end.', pop: 'Removes the last item.', pushFront: 'Inserts at the start.', popFront: 'Removes the first item.',
        tryPop: 'Removes the last item, or gives None when empty.', tryPopFront: 'Removes the first item, or gives None when empty.',
        includes: 'Whether an item equals the argument.', indexOf: 'First equal item, -1 if none.', lastIndexOf: 'Last equal item, -1 if none.',
        find: 'First item where `fn` is true, else None.', findIndex: 'Its position, -1 if none.', some: 'Whether `fn` is true for any item.', every: 'Whether `fn` is true for all items.',
        at: 'Item at `index`; negative counts from the end.', slice: 'New list, end exclusive.', reverse: 'In place.', insert: 'Puts `item` before `index`.',
        delete: 'Removes the item at `index`.', map: 'The callback needs an explicit return type.', filter: 'Keeps items where `fn` is true.',
        reduce: '`fn(acc, item)`.', parallelMap: 'Spawns `fn(item)` for every item and awaits them all: results in list order. Takes a function name.', sort: 'Stable, in place. Negative result puts `a` first.',
        next: 'On handlers: waits for any to finish and removes it. On channels: the next message of whichever has one, as a future of `T?`.',
    },
    Handler: {
        send: 'Sends a message to the thread.', receive: 'Next message from the thread: `await` gives a `String?`.', pending: 'Messages waiting.',
        done: 'Whether the thread has finished. An error if the handler has no thread.',
        onFinish: 'Runs `fn(status, result, error)` when the thread ends. status: 0 returned, 1 error, 2 cancelled.',
    },
    Signal: { wait: 'Blocks until `notify`.', notify: 'Wakes all waiting threads.' },
    Channel: {
        send: 'Queues a message for one receiver. An error after `close`.', close: 'No more messages: receivers get None once the queue is empty.',
        receive: 'The next message: `await` gives a `T?`, None when the channel is closed and empty.',
    },
};
const { exposes: EXPOSES, ...signatureGroups } = require('./methods.json');
const METHODS = Object.fromEntries(Object.entries(signatureGroups).map(([type, signatures]) =>
    [type, table(signatures.map(sig => `${sig}|${METHOD_DOCS[type]?.[sig.match(/^\w+/)[0]] ?? ''}`))]));

const THREAD = {
    'thread': table(['id: Int|This thread\'s id.', 'cancelled: Bool|Set when a `timeoutMs` gave up on this thread.', 'parent: object|Messaging with the spawning thread.', 'children: object|Threads spawned by this one.']),
    'thread.parent': table(['send(String msg)|Sends a message to the parent.', 'receive() -> Future<String>|', 'canReceive() -> Bool|', 'pending() -> Int|']),
    'thread.children': table(['pending() -> Int|Spawned threads still running.']),
};

const KEYWORDS = 'let const shared unsafe def function return if elif else while repeat break continue try catch spawn await void is lambda type class import export as declare end true false this exposes lock extends super'.split(' ');
const TYPES = 'Int Integer Float String Bool Byte Complex None List Handler Future Signal Channel Function TimeoutResponse Optional'.split(' ');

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
    if (/^void\s+[A-Za-z_]/.test(v)) return 'None';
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

        // path: "file" relative to this one, or <name> from the .bconfig's libs (modulePath in extension.js)
        const imported = raw[i].match(/^\s*import\s+(?:(["'])(.+?)\1|(<\w+>))\s+as\s+([A-Za-z_]\w*)/);
        if (imported && /^\s*import\b/.test(line)) { add(imported[4], 'import', { path: imported[2] ?? imported[3] }); return; }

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
                    const [, type, paramName] = param.split('=')[0].trim().match(/^(.*?)\s*\b(\w+)$/) ?? [];
                    if (paramName) add(paramName, 'parameter', { type: type || undefined, detail: param, scope: [i, endLine], container: symbol });
                }
                blocks.push(symbol);
            } else if (kind === 'class') {
                symbol.parent = line.match(/\bclass\s+\w+\s+extends\s+(\w+)/)?.[1];
                blocks.push(symbol);
            } else {
                const body = code.slice(i, code.length).join(' ').match(/^[^=]*=\s*\{([^}]*)\}/)?.[1];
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
                shared: /^\s*(?:export\s+)?(?:\w+\s+)*?shared\b/.test(declaration),
                exported: /^\s*export\b/.test(line),
            });
            for (const [, op, method] of (owner?.kind === 'class' && type && exposes || '').matchAll(/(\w+)\s*:\s*(\w+)/g)) {
                const signature = exposedSignature(op, type);
                if (!signature) continue;
                const [, params, returns] = signature.match(/^\((.*)\)(?:\s*->\s*(.+))?$/);
                add(method, 'method', { params: splitArgs(params), returns, doc: EXPOSES[op].doc, container: owner });
            }
        }
        for (const [, name] of line.matchAll(/\brepeat\s*\(\s*let\s+(\w+)/g)) add(name, 'variable', { type: 'Int' });
        for (const [, name] of line.matchAll(/\brepeat\s*\(\s*(\w+)\s+of\b/g)) add(name, 'variable');
        // `if (let n = x):` and `while (const n = x):`, the type comes from the compiler
        for (const [, name] of line.matchAll(/\b(?:if|elif|while)\s*\(\s*(?:let|const)\s+(\w+)/g)) add(name, 'variable');
        // shortcut: a lambda's parameters are visible on its own line only, widen the scope if lambdas span lines
        for (const [, list] of line.matchAll(/\b(?:lambda|lam)\s*\(([^)]*)\)/g)) {
            for (const param of splitArgs(list)) {
                const [, type, paramName] = param.trim().match(/^(.*?)\s*\b(\w+)$/) ?? [];
                if (paramName) add(paramName, 'parameter', { type: type || undefined, detail: param.trim(), scope: [i, i] });
            }
        }
        for (const [, name] of line.matchAll(/\bcatch\s*\(\s*(\w+)/g)) add(name, 'variable', { type: 'String' });
    });

    // `class Dog extends Animal`: Dog's body sees Animal's fields and methods, and so does `dog.`
    // (classes in file order, so a grandparent's are already copied into the parent)
    for (const cls of symbols.filter(s => s.kind === 'class' && s.parent)) {
        const parent = symbols.find(s => s.kind === 'class' && s.name === cls.parent && s.line < cls.line);
        const own = new Set(symbols.filter(s => s.container === cls).map(s => s.name));
        const inherited = symbols.filter(s => parent && s.container === parent && (s.kind === 'field' || s.kind === 'method') && s.name !== 'constructor' && !own.has(s.name));
        symbols.push(...inherited.map(s => ({ ...s, scope: [cls.line, cls.endLine], container: cls, inherited: true })));
    }

    // `export name` on its own exports an earlier declaration
    for (const [, name] of code.join('\n').matchAll(/^export[ \t]+(\w+)[ \t]*;?[ \t]*$/gm)) {
        for (const s of symbols) if (s.name === name && !s.container) s.exported = true;
    }
    return symbols;
}

// `(T value)` from the compiler's table, with the field's type filled in
function exposedSignature(op, type) {
    if (!Object.hasOwn(EXPOSES, op)) return;
    const item = type?.replace(/\?$/, '').match(/^List<(.*)>$/)?.[1] ?? 'T';
    return EXPOSES[op].signature.replace(/\bItem\b/g, item).replace(/\bT\b/g, type);
}

// Inside `exposes(`, where an operation name goes: the operations the field's type allows, as the compiler's table says
function exposeCompletions(lines, lineNo, character) {
    let start = lineNo, text = lines[lineNo].slice(0, character);
    while (!/\bexposes\s*\(/.test(text) && start > 0 && lineNo - start < 20) text = lines[--start] + '\n' + text;
    const at = text.search(/\bexposes\s*\(/);
    if (at < 0) return;
    const inside = text.slice(at).replace(/^exposes\s*\(/, '');
    if (inside.includes(')') || !/(?:^|,)\s*\w*$/.test(inside)) return;
    const declaration = text.slice(0, at);
    const variable = declaration.match(VARIABLE);
    const type = variable?.[1] || inferType(variable?.[3]);
    const base = baseType(type);
    const isConst = /^\s*(?:export\s+)?const\b/.test(declaration);
    const used = new Set([...inside.matchAll(/(\w+)\s*:/g)].map(m => m[1]));
    return Object.entries(EXPOSES)
        .filter(([op, e]) => !used.has(op) && (!isConst || e.read) && (!type || e.on.some(k => k === 'any' || k === base)))
        .map(([op, e]) => ({ name: op, kind: 'method', detail: `${op}: name  →  name${exposedSignature(op, type ?? 'T')}`, doc: e.doc }));
}

// Inside `Name{` or `m.Name<T>{`, where a field name goes: the struct's fields not given yet
function structCompletions(symbols, lines, lineNo, character, load) {
    const text = mask(lines.slice(Math.max(0, lineNo - 30), lineNo).concat(lines[lineNo].slice(0, character)).join('\n'));
    let depth = 0, open = -1;
    for (let i = text.length - 1; i >= 0 && open < 0; i--) {
        if (text[i] === '}') depth++;
        else if (text[i] === '{' && depth-- === 0) open = i;
    }
    const name = open >= 0 && text.slice(0, open).match(/((?:\w+\.)?[A-Z]\w*)\s*(?:<[^{}]*>)?\s*$/)?.[1];
    if (!name) return;
    const inside = text.slice(open + 1).replace(/\{[^{}]*\}/g, '{}'); // nested literals hide their fields
    const segments = inside.split(',');
    if (!/^\s*\w*$/.test(segments.at(-1)) || /\([^)]*$/.test(inside)) return; // after `field:`, or inside a call
    const used = new Set(segments.map(seg => seg.match(/^\s*(\w+)\s*:/)?.[1]));
    return typeMembers(name, symbols, visible(symbols, lineNo), load)?.filter(f => f.kind === 'field' && !used.has(f.name));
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
    // `x.` on a T? (`x!.` has already dropped the ?)
    const value = type?.replace(/^(?:(?:shared|const|unsafe)\s+|\$)+/, '').trim().match(/^(.*)\?$/)?.[1];
    if (value) return [{ name: 'valueOr', kind: 'method', detail: `valueOr(${value} fallback) -> ${value}`, doc: 'The value, or `fallback` when it is None.', builtin: true, type: value }];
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
    // `!` unwraps a T?
    const indexed = (segment, type) => (segment.match(/\[/g) ?? []).reduce(t => firstArg(t), segment.endsWith('!') ? type?.replace(/\?$/, '') : type);
    const name = segment => segment.match(/^\w+/)[0];

    let list, type;
    const root = scope.find(s => s.name === name(segments[0]));
    // `super.` inside `class Dog extends Animal`: Animal's methods
    const child = !root && name(segments[0]) === 'super' && symbols.find(s => s.kind === 'class' && s.parent && line >= s.line && line <= s.endLine);
    if (child) type = child.parent;
    else if (!root && Object.hasOwn(OBJECTS, name(segments[0]))) list = builtinMembers(OBJECTS[name(segments[0])]);
    else if (root?.kind === 'import') list = load(root.path).filter(s => s.exported && !s.container);
    else type = indexed(segments[0], root?.kind === 'function' ? root.returns : root?.type);

    for (const segment of segments.slice(1)) {
        const found = (list ?? typeMembers(type, symbols, scope, load) ?? []).find(m => m.name === name(segment) && !m.guess);
        if (!found) { type = undefined; list = undefined; break; }
        type = indexed(segment, memberType(found, type));
        list = undefined;
    }
    const result = list ?? typeMembers(type, symbols, scope, load);
    // `x.` on a shared variable, field or parameter: its one-step writes, then the value's own methods
    const plain = type?.replace(/^(?:(?:shared|const|unsafe)\s+|\$)+/, '').trim();
    const shared = segments.length === 1 && (root?.shared || /^shared\s/.test(root?.type ?? '')) && plain && [
        { name: 'setIfChanged', kind: 'method', detail: `setIfChanged(${plain} new) -> Bool`, doc: 'Sets the value and returns true only if it differs from `new`, in one step.', builtin: true, type: 'Bool' },
        { name: 'compareSet', kind: 'method', detail: `compareSet(${plain} expected, ${plain} new) -> Bool`, doc: 'Sets `new` and returns true only if the value equals `expected`, in one step.', builtin: true, type: 'Bool' },
    ];
    if (shared) return [...shared, ...(result ?? [])];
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
            return call && { qualifier: call[1], name: call[2], argument: commas, open: i };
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

module.exports = { structCompletions, exposeCompletions, CHAIN, FUNCTIONS, OBJECTS, KEYWORDS, TYPES, mask, inText, parseSymbols, visible, members, lookup, callAt, parameters, docComment, shortMessage };
