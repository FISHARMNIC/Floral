// The spawn tree panel: what calls and spawns what, from `bud --graph`, each function with its source in a box.
// `page` needs nothing from VS Code, so test.js can check it
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const lang = require('./language');

const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// theme files are JSON with comments and trailing commas
function parseJsonc(text) {
    const keep = (_, string) => string ?? '';
    return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, keep).replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, keep));
}

// the token rules of a theme file, those of the file it includes first
function themeRules(file) {
    const theme = parseJsonc(fs.readFileSync(file, 'utf8'));
    const included = theme.include ? themeRules(path.resolve(path.dirname(file), theme.include)) : [];
    const fg = theme.colors?.['editor.foreground'];
    return [...included, ...(fg ? [{ settings: { foreground: fg } }] : []), ...(Array.isArray(theme.tokenColors) ? theme.tokenColors : [])];
}

let engine; // VS Code's own tokenizer, its wasm loads once

// Colours source as the editor does: the Floral grammar with the active theme. Gives a function from source to
// lines of [text, colour], colour undefined for plain text.
// shortcut: no editor.tokenColorCustomizations, and no .tmTheme (plist) themes: those show uncoloured
async function highlighter(vscode) {
    const name = vscode.workspace.getConfiguration('workbench').get('colorTheme');
    let file;
    for (const extension of vscode.extensions.all) {
        const theme = extension.packageJSON?.contributes?.themes?.find(t => t.id === name || t.label === name);
        if (theme) file = path.join(extension.extensionPath, theme.path);
    }
    if (!file) return;
    engine ??= (async () => {
        const root = ['node_modules.asar', 'node_modules'].map(d => path.join(vscode.env.appRoot, d)).find(d => fs.existsSync(path.join(d, 'vscode-textmate')));
        const tm = require(path.join(root, 'vscode-textmate')), onig = require(path.join(root, 'vscode-oniguruma'));
        const unpacked = fs.existsSync(`${root}.unpacked`) ? `${root}.unpacked` : root;
        const wasm = fs.readFileSync(path.join(unpacked, 'vscode-oniguruma', 'release', 'onig.wasm'));
        await onig.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
        return { tm, onig };
    })();
    const { tm, onig } = await engine;
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'syntaxes', 'daisy.tmLanguage.json'), 'utf8'));
    const registry = new tm.Registry({
        onigLib: Promise.resolve({ createOnigScanner: p => new onig.OnigScanner(p), createOnigString: t => new onig.OnigString(t) }),
        loadGrammar: async scope => scope === raw.scopeName ? raw : null,
    });
    registry.setTheme({ settings: themeRules(file) });
    const grammar = await registry.loadGrammar(raw.scopeName);
    const colors = registry.getColorMap();
    return source => {
        let state = tm.INITIAL;
        return source.split('\n').map(line => {
            const { tokens, ruleStack } = grammar.tokenizeLine2(line, state);
            state = ruleStack;
            const parts = [];
            for (let i = 0; i < tokens.length; i += 2) {
                const color = (tokens[i + 1] >>> 15) & 511; // 1 is the theme's plain text
                parts.push([line.slice(tokens[i], tokens[i + 2] ?? line.length), color > 1 ? colors[color] : undefined]);
            }
            return parts;
        });
    };
}

// name, args and source of the function whose `def` is on `line` (1-based)
function functionSource(text, line, name = '') {
    const lines = text.split(/\r?\n/);
    // one `exposes` puts several methods on a line, so the name picks
    const here = lang.parseSymbols(text).filter(s => s.line === line - 1 && ['function', 'method', 'class'].includes(s.kind));
    const symbol = here.find(s => s.name === name.split('.').pop()) ?? here[0];
    const first = line - 1;
    let last = symbol?.endLine ?? first;
    const indent = (lines[first] ?? '').match(/^\s*/)[0];
    if (lines[last + 1]?.trimEnd() === `${indent}end`) last++;
    const body = lines.slice(first, last + 1).map(l => l.startsWith(indent) ? l.slice(indent.length) : l);
    return { args: symbol?.params ? `(${symbol.params.join(', ')})` : '', source: body.join('\n').trimEnd() };
}

// the lines (0-based) of functions and classes, the rest is top level code
function definitionLines(text) {
    const lines = text.split(/\r?\n/);
    const inside = new Set();
    for (const s of lang.parseSymbols(text)) {
        if (s.kind !== 'function' && s.kind !== 'method' && s.kind !== 'class') continue;
        const indent = lines[s.line].match(/^\s*/)[0];
        const last = lines[s.endLine + 1]?.trimEnd() === `${indent}end` ? s.endLine + 1 : s.endLine;
        for (let i = s.line; i <= last; i++) inside.add(i);
        // the comment written above it goes with it
        for (let i = s.line - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) inside.add(i);
    }
    return inside;
}

// the top level code: the file without its functions and classes
function mainSource(text) {
    const lines = text.split(/\r?\n/);
    const inside = definitionLines(text);
    return lines.filter((_, i) => !inside.has(i)).join('\n').replace(/\n\s*\n(\s*\n)+/g, '\n\n').trim();
}

// the classes a file declares: each is a root of its own, under `class:Name`
const classes = text => lang.parseSymbols(text).filter(s => s.kind === 'class').map(s => ({ name: s.name, line: s.line + 1 }));

// whether the file does anything at its top level: comments, imports and types are not code
const hasTopLevel = text => mainSource(text).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    .split('\n').some(line => line.trim() && !/^\s*(export\s+)?(import|type)\b/.test(line));

// The tree from the top level code: a box per function a box reaches, in the order they are first reached.
// A function is expanded once, later boxes only point to it, so recursion ends too. Without `from`, the function or
// class to root it at, the roots are the top level code and then each class of the file with its methods
function trees(graph, read, from = '') {
    const outgoing = new Map();
    for (const edge of graph.edges) {
        const from = edge.from ?? '';
        if (!outgoing.has(from)) outgoing.set(from, []);
        outgoing.get(from).push(edge);
    }
    let shown, above; // per root; above: the functions that lead here
    // what a send or receive talks over: a Channel by its name, else the link between a spawned function (`thread`)
    // and its parent, the same for both directions and both ends. The main thread's own `send` reaches nobody
    const pipes = new Map(); // pipe -> the boxes on it
    const message = (edge, thread, key) => {
        const pipe = edge.channel ? `channel ${edge.channel}` : edge.handle || thread || undefined;
        const result = { key, sites: [edge], children: [], name: edge.channel ? `${edge.channel}.${edge.kind}` : edge.kind, message: edge.kind };
        if (pipe) (pipes.get(pipe) ?? pipes.set(pipe, []).get(pipe)).push(result);
        return result;
    };
    const node = (id, sites, key, name, thread) => {
        if (id?.startsWith('class:')) return ofClass(id.slice(6), key);
        const fn = id ? graph.functions[id] : undefined;
        const result = { id, key, sites, children: [], spawned: sites.some(s => s.kind === 'spawn') };
        if (id === '') Object.assign(result, { name: 'main', args: '', file: graph.file, line: 1, source: mainSource(read(graph.file)) });
        else if (!fn) return Object.assign(result, { name: name ?? 'function value', unknown: true });
        else Object.assign(result, { name: fn.name, file: fn.file, line: fn.line, ...functionSource(read(fn.file), fn.line, fn.name) });
        // a repeat has its source but not its calls again
        const jump = (outgoing.get(id)?.length ?? 0) > 0;
        if (above.has(id)) return Object.assign(result, { note: 'recursive', jump });
        if (shown.has(id)) return Object.assign(result, { repeat: true, jump });
        shown.add(id);
        above.add(id);
        // a box per call, also when the same function is called again
        // top level code of an imported file runs from main too, keep the main file's in line order first
        [...outgoing.get(id) ?? []].sort((a, b) => (a.file !== graph.file) - (b.file !== graph.file) || a.line - b.line)
            .forEach((edge, i) => {
                const at = `${key}/${edge.to ?? `?${edge.name ?? edge.kind}`}@${i}`;
                result.children.push(edge.kind === 'send' || edge.kind === 'receive' ? message(edge, thread, at)
                    : node(edge.to, [edge], at, edge.name, edge.kind === 'spawn' ? edge.to : thread));
            });
        above.delete(id);
        return result;
    };
    const ofClass = (name, key) => {
        const found = classes(read(graph.file)).find(c => c.name === name);
        const methods = Object.keys(graph.functions)
            .filter(id => graph.functions[id].file === graph.file && graph.functions[id].name.startsWith(`${name}.`))
            .sort((a, b) => graph.functions[a].line - graph.functions[b].line);
        return {
            id: `class:${name}`, key, name, isClass: true, args: '', file: graph.file, line: found?.line ?? 1, sites: [], spawned: false,
            source: found && functionSource(read(graph.file), found.line, name).source,
            children: methods.map(id => node(id, [], `${key}/${id}`, undefined, '')),
        };
    };
    const roots = (from ? [from] : ['', ...classes(read(graph.file)).map(c => `class:${c.name}`)]).map(id => {
        shown = new Set();
        above = new Set();
        return node(id, [], id || 'main', undefined, id);
    }).filter(root => root.id !== '' || root.children.length || hasTopLevel(read(graph.file)));
    // everything said between the same two gets one colour, like matching brackets: which send a receive gets is only
    // known when the program runs
    [...pipes.values()].forEach((boxes, i) => boxes.forEach(b => { b.pair = i % 3 + 1; b.pipe = i; })); // colours repeat, `pipe` does not
    return roots;
}

const tree = (graph, read, from) => trees(graph, read, from)[0];

// the function whose def a click on `word` on `line` of `file` hit: calls are left alone
function functionAt(graph, file, line, word) {
    return Object.keys(graph.functions).find(id => {
        const fn = graph.functions[id];
        return fn.file === file && fn.line === line && (fn.name === word || fn.name.endsWith(`.${word}`));
    });
}

const JUMP = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 14V8a3 3 0 0 0-3-3H3"/><path d="M6.5 1.5 3 5l3.5 3.5"/></svg>';

function box(node, root, code) {
    const at = (file, line) => `data-file="${escape(file)}" data-line="${Number(line)}"`;
    const elsewhere = file => file === root ? '' : `${path.basename(file)}:`;
    const kinds = { call: 'call', spawn: 'spawn', passed: 'passed', send: 'send', receive: 'receive' };
    const sites = node.sites.map(s => `<button class="site ${kinds[s.kind]}" ${at(s.file, s.line)} title="${kinds[s.kind]} at ${escape(elsewhere(s.file))}${Number(s.line)}, click to go there">${Number(s.line)}</button>`).join('');
    const name = node.message
        ? `<span class="name">${escape(node.name)}</span>`
        : node.unknown
        ? `<span class="name">${node.name === 'function value' ? node.name : escape(node.name)}</span><span class="note">unknown function</span>`
        : `<button class="name" data-focus="${escape(node.id)}" title="Show only what ${escape(node.name)} reaches">${escape(node.name)}</button><span class="args" title="${escape(node.args)}">${escape(node.args)}</span>`;
    const note = node.note ? `<span class="note">${node.note}</span>` : '';
    // a box reached from no call (a class, its methods, a function clicked into) has the line that declares it. main has none
    const lines = sites || (node.id ? `<button class="site" ${at(node.file, node.line)} title="Go to this line">${Number(node.line)}</button>` : '');
    const from = lines ? `<span class="sites">${lines}</span><span class="colon">:</span>` : '';
    const head = `${from}${node.isClass ? '<span class="kind">class</span>' : ''}${name}${note}`;
    const inside = node.source
        ? `<details data-key="${escape(node.key)}"><summary class="head">${head}</summary><pre>${code(node.source)}</pre></details>`
        : `<div class="head leaf">${head}</div>`;
    const jump = `<li><div class="box jump"><button class="head" data-jump="fn ${escape(node.id)}" title="Show what ${escape(node.name)} calls" aria-label="Show what ${escape(node.name)} calls">${JUMP}</button></div></li>`;
    const under = node.jump ? jump : node.children.map(c => box(c, root, code)).join('');
    const children = under ? `<ul${node.jump ? ' class="jumps"' : ''}>${under}</ul>` : '';
    const id = node.message || node.unknown || node.note || node.repeat ? node.key : `fn ${node.id}`;
    return `<li><div class="box${node.spawned ? ' spawned' : ''}${node.pair ? ` pair${node.pair}` : ''}"${node.pair ? ` data-pipe="${node.pipe}"` : ''} data-name="${escape(id)}">${inside}</div>${children}</li>`;
}

// two waves over the 18px of a stub, 2px thick (the CSP allows no image for it)
const wave = dy => Array.from({ length: 19 }, (_, x) => `${x}px ${(4 + 2.5 * Math.sin(x * Math.PI / 4.5) + dy).toFixed(1)}px`);
const WAVE = `polygon(${[...wave(-1.2), ...wave(1.2).reverse()].join(', ')})`;

const STYLE = `
html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
body { display: flex; flex-direction: column; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
.canvas { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: none; padding: 6px 12px 12px; }
.bar { flex: none; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 12px; }
.bar button { border: 0; border-radius: 2px; padding: 4px 11px; cursor: pointer; font: inherit; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
.bar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
.bar .level { min-width: 4.5em; text-align: right; color: var(--vscode-descriptionForeground); }
.error { color: var(--vscode-errorForeground); }
ul { display: flex; flex-direction: column; list-style: none; margin: 0; padding: 0; }
li { position: relative; display: flex; align-items: flex-start; padding: 2px 0; }
.tree { width: max-content; margin: 0 auto; }
.tree > ul > li + li { margin-top: 10px; }
.kind { color: var(--vscode-descriptionForeground); }
/* the lines: right from a box, down along its children, right to each child. --mid is the middle of a header */
body { --line: color-mix(in srgb, var(--vscode-foreground) 50%, transparent); --mid: 13px; }
li > ul { position: relative; margin: -2px 0 -2px 10px; }
li > ul::before { content: ''; position: absolute; top: var(--mid); left: -10px; width: 10px; border-top: 2px solid var(--line); }
ul ul > li { padding-left: 18px; }
ul ul > li::before { content: ''; position: absolute; top: var(--mid); left: 0; width: 18px; border-top: 2px solid var(--line); }
/* the jump box is no call: a colon close by leads to it, not a line */
li > ul.jumps { margin-left: 0; }
li > ul.jumps::before { display: none; }
ul ul.jumps > li { padding-left: 12px; }
ul ul.jumps > li::before { content: ':'; top: 2px; width: 12px; border: 0; line-height: 20px; text-align: center; font-size: 12px; color: var(--vscode-descriptionForeground); }
/* the line into a spawned function squiggles */
ul ul > li:has(> .box.spawned)::before { top: calc(var(--mid) - 3px); height: 8px; border: 0; background: var(--line); clip-path: ${WAVE}; }
ul ul > li::after { content: ''; position: absolute; top: 0; bottom: 0; left: 0; border-left: 2px solid var(--line); }
ul ul > li:first-child::after { top: var(--mid); }
ul ul > li:last-child::after { bottom: auto; height: var(--mid); }
ul ul > li:only-child::after { display: none; }
.box { width: max-content; flex: none; box-sizing: border-box; border: 1px solid var(--vscode-editorGroup-border, #8884); border-radius: 4px; background: var(--vscode-editorWidget-background); }
/* the colours VS Code gives matching brackets */
.box.pair1 { --pair: var(--vscode-editorBracketHighlight-foreground1, #ffd700); }
.box.pair2 { --pair: var(--vscode-editorBracketHighlight-foreground2, #da70d6); }
.box.pair3 { --pair: var(--vscode-editorBracketHighlight-foreground3, #179fff); }
.box[data-pipe] { border-color: var(--pair); }
/* hovering one lights all that talk to each other. A shadow takes no room, nothing moves */
.box.lit { background: color-mix(in srgb, var(--pair) 30%, var(--vscode-editorWidget-background)); box-shadow: 0 0 0 1px var(--pair), 0 0 6px var(--pair); }
.jump button { border: 0; background: none; cursor: pointer; color: var(--vscode-descriptionForeground); }
.jump button:hover { color: var(--vscode-textLink-foreground); }
.jump .head::before { display: none; }
/* the box jumped to, for an instant. Not focusBorder: some themes make that near invisible */
.box.found { background: color-mix(in srgb, var(--vscode-textLink-foreground) 40%, var(--vscode-editorWidget-background)); border-color: var(--vscode-textLink-foreground); box-shadow: 0 0 0 2px var(--vscode-textLink-foreground), 0 0 14px 2px var(--vscode-textLink-foreground); transform: scale(1.07); }
.head { display: flex; align-items: center; gap: 6px; height: 20px; padding: 0 7px; font-size: 12px; white-space: nowrap; font-family: var(--vscode-editor-font-family, monospace); }
summary.head { cursor: pointer; }
.head::before { content: ''; flex: none; width: 7px; height: 8px; } /* the chevron, drawn: a font's ▶ sits where the font likes */
.leaf::before { height: 7px; border-radius: 50%; background: var(--vscode-descriptionForeground); } /* nothing to open */
summary.head::before { background: var(--vscode-descriptionForeground); clip-path: polygon(0 0, 100% 50%, 0 100%); transition: transform .15s; }
details[open] > summary.head::before { transform: rotate(90deg); }
button.name, .site { border: 0; padding: 0; background: none; cursor: pointer; font-family: inherit; }
button.name { font-size: inherit; font-weight: 600; color: var(--vscode-textLink-foreground); }
.name { font-weight: 600; }
button.name:hover { text-decoration: underline; }
.name + .args { margin-left: -6px; max-width: 30em; overflow: hidden; text-overflow: ellipsis; }
/* closed: just the chevron, the line it is reached from and the name */
details:not([open]) > summary :is(.args, .note) { display: none; }
.note { font-style: italic; }
.args, .note, .sites, .colon { color: var(--vscode-descriptionForeground); }
.site { color: inherit; font-size: inherit; }
.site:hover { color: var(--vscode-textLink-foreground); }
pre { margin: 0; max-width: 42em; padding: 5px 7px 6px; border-top: 1px solid var(--vscode-editorGroup-border, #8884); white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; line-height: 1.45; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); border-radius: 0 0 4px 4px; }
.crumbs { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.bar .crumbs button { padding: 2px 6px; background: none; color: var(--vscode-textLink-foreground); }
button, .box { transition: background-color .15s, border-color .15s, box-shadow .15s, color .15s, transform .1s; }
button:active { transform: scale(.94); }
.box:not([data-pipe]):hover { border-color: var(--vscode-focusBorder, var(--vscode-textLink-foreground)); }
.canvas { animation: appear .25s; }
@keyframes appear { from { opacity: 0; } }
.bar { view-transition-name: bar; }
::view-transition-group(*) { animation-duration: .22s; }
::view-transition-group(bar) { z-index: 1; }
@media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
button:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
`;

// which boxes are open (none at first), the zoom and the scroll position survive the page being rebuilt. Without a zoom of the
// reader's own the tree's height is fitted into the panel
const SCRIPT = `
const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { getState() {}, setState() {}, postMessage() {} };
const saved = api.getState() || {};
const state = saved.file === document.body.dataset.file ? saved : {}; // another file starts closed and fitted
const opened = new Set(state.open || []);
const all = () => document.querySelectorAll('details');
const names = new Map(); // box -> its view transition name
const restore = () => {
    all().forEach(d => { d.open = opened.has(d.dataset.key); });
    const seen = {}; // a method can be in main's tree and its class's, names must not repeat
    document.querySelectorAll('.box').forEach(b => {
        const name = b.dataset.name + '#' + (seen[b.dataset.name] = (seen[b.dataset.name] || 0) + 1);
        if (!names.has(name)) names.set(name, 'b' + names.size);
        b.style.viewTransitionName = names.get(name);
    });
};
restore();
const still = matchMedia('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('vscode-reduce-motion');
// every change of layout goes through here to be animated
const move = change => { if (still || !document.startViewTransition) change(); else document.startViewTransition(change); };
const canvas = document.querySelector('.canvas');
let tree = document.querySelector('.tree');
let zoom = state.zoom; // undefined: fit
let scale = 1;
const save = () => api.setState({ file: document.body.dataset.file, open: [...opened], zoom, scroll: canvas.scrollTop, x: canvas.scrollLeft });
const apply = value => {
    scale = value;
    if (tree) tree.style.zoom = scale;
    document.querySelector('.level').textContent = Math.round(scale * 100) + '%';
};
const fit = () => {
    zoom = undefined;
    if (!tree) return;
    apply(1);
    const room = () => canvas.clientHeight - 20; // its padding, and rounding; less once a scrollbar shows
    apply(Math.max(0.8, Math.min(1, room() / tree.offsetHeight))); // no smaller than 80%, a taller tree scrolls
    // text does not shrink exactly in step, so measure what came out
    apply(Math.max(0.8, scale * Math.min(1, room() / tree.getBoundingClientRect().height)));
    canvas.scrollTo(0, 0);
    save();
};
// the point at x, y in the canvas stays where it is
const zoomTo = (value, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) => {
    const before = scale, left = canvas.scrollLeft, top = canvas.scrollTop;
    zoom = Math.min(3, Math.max(0.1, value));
    apply(zoom);
    canvas.scrollTo((left + x) * scale / before - x, (top + y) * scale / before - y);
    save();
};
if (zoom === undefined) fit();
else { apply(zoom); canvas.scrollTo(state.x, state.scroll); }
document.addEventListener('toggle', e => { e.target.open ? opened.add(e.target.dataset.key) : opened.delete(e.target.dataset.key); save(); }, true);
canvas.addEventListener('scroll', save);
addEventListener('resize', () => { if (zoom === undefined) fit(); });
// pinching arrives as a wheel with ctrlKey
addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const at = canvas.getBoundingClientRect();
    zoomTo(scale * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.005), e.clientX - at.left, e.clientY - at.top);
}, { passive: false });
addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey) return; // VS Code's own zoom
    if (e.key === '+' || e.key === '=') move(() => zoomTo(scale * 1.2));
    else if (e.key === '-') move(() => zoomTo(scale / 1.2));
    else if (e.key === '0') move(fit);
    else if (e.key === 'Escape') api.postMessage({ crumb: document.querySelectorAll('[data-crumb]').length - 1 });
});
document.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) {
        const summary = e.target.closest('summary');
        if (!summary) return;
        e.preventDefault(); // toggled here instead, inside the animation
        move(() => { summary.parentElement.open = !summary.parentElement.open; });
    } else if (button.dataset.jump !== undefined) {
        // the box with the calls is under the same root: centre it as far as the scroll allows
        const target = button.closest('.tree > ul > li').querySelector('.box[data-name="' + CSS.escape(button.dataset.jump) + '"]');
        const at = target.querySelector('.head').getBoundingClientRect(), view = canvas.getBoundingClientRect();
        canvas.scrollBy({ left: at.left + at.width / 2 - view.left - canvas.clientWidth / 2, top: at.top + at.height / 2 - view.top - canvas.clientHeight / 2, behavior: still ? 'auto' : 'smooth' });
        target.classList.add('found');
        clearTimeout(target.found); // a second click starts the instant over
        target.found = setTimeout(() => target.classList.remove('found'), 800);
    } else if (button.dataset.all) {
        move(() => {
            all().forEach(d => { d.open = button.dataset.all === 'open'; });
            if (zoom === undefined) fit();
        });
    } else if (button.dataset.zoom === 'fit') move(fit);
    else if (button.dataset.zoom) move(() => zoomTo(button.dataset.zoom === 'in' ? scale * 1.2 : scale / 1.2));
    else if (button.dataset.focus !== undefined) api.postMessage({ focus: button.dataset.focus });
    else if (button.dataset.crumb !== undefined) api.postMessage({ crumb: Number(button.dataset.crumb) });
    else if (button.dataset.file) api.postMessage({ file: button.dataset.file, line: Number(button.dataset.line) });
});
// the pointer, or the keyboard, on a send or receive
const light = e => {
    const pipe = e.target.closest?.('.box[data-pipe]')?.dataset.pipe;
    document.querySelectorAll('.box[data-pipe]').forEach(b => b.classList.toggle('lit', b.dataset.pipe === pipe));
};
document.addEventListener('mouseover', light);
document.addEventListener('focusin', light);
// another root: take the tree, the crumbs and the colours out of the page sent, and fit them
addEventListener('message', e => {
    const next = new DOMParser().parseFromString(e.data.page, 'text/html');
    move(() => {
        // its style element has another nonce, which the CSP refuses: only the text goes into ours
        document.querySelector('#floral').textContent = next.querySelector('#floral').textContent;
        for (const part of ['.tree', '.crumbs']) document.querySelector(part).replaceWith(next.querySelector(part));
        tree = document.querySelector('.tree');
        restore();
        fit();
    });
});
`;

// graph: the last one that compiled, undefined before the first. error: why the current file gives none.
// trail: the functions clicked into, the last one is at the root
function page(graph, read, error, nonce = crypto.randomBytes(16).toString('base64'), highlight, trail = []) {
    const colors = new Map(); // colour -> class, the CSP allows no style attributes
    const paint = ([text, color]) => {
        if (!/^#[0-9a-f]{3,8}$/i.test(color ?? '')) return escape(text);
        if (!colors.has(color)) colors.set(color, `c${colors.size}`);
        return `<span class="${colors.get(color)}">${escape(text)}</span>`;
    };
    const code = source => highlight ? highlight(source).map(line => line.map(paint).join('')).join('\n') : escape(source);
    const failed = error ? `<span class="error">${escape(error)}</span>` : '';
    const draw = from => {
        const roots = trees(graph, read, from).map(root => box(root, graph.file, code)).join('');
        return `<div class="tree">${roots ? `<ul>${roots}</ul>` : '<span class="note">No top level code or classes in this file.</span>'}</div>`;
    };
    const known = id => graph?.functions[id] ?? (graph && classes(read(graph.file)).find(c => `class:${c.name}` === id));
    const clicked = trail.filter(known);
    const body = graph ? draw(clicked.at(-1)) : '';
    const crumbs = clicked.length ? ['', ...clicked].map((id, i) => {
        const name = escape(id ? known(id).name : hasTopLevel(read(graph.file)) ? 'main' : 'all'); // back to every root
        return i < clicked.length ? `<button data-crumb="${i}">${name}</button><span>›</span>` : `<span>${name}</span>`;
    }).join('') : '';
    const theme = [...colors].map(([color, name]) => `.${name} { color: ${color}; }`).join('\n');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Spawn Tree</title><style id="floral" nonce="${nonce}">${STYLE}${theme}</style></head>
<body data-file="${escape(graph?.file ?? '')}"><div class="bar"><button data-all="open">Expand all</button><button data-all="close">Collapse all</button><button data-zoom="out" title="Zoom out (-)" aria-label="Zoom out">−</button><button data-zoom="in" title="Zoom in (+)" aria-label="Zoom in">+</button><button data-zoom="fit" title="Fit the height (0)">Fit</button><span class="level"></span><span class="crumbs">${crumbs}</span>${failed}</div>
<div class="canvas">${body}</div>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

// a child that never started has no pid, and kill() on it signals our own process group (the extension host's)
const stop = child => { if (child?.pid) child.kill(); };

function register(context, vscode, compiler, readFile) {
    let panel, root, graph, running, timer, last, highlight, failure;
    let trail = [];

    const loadTheme = async () => {
        highlight = await highlighter(vscode).catch(e => { console.warn('floral: no highlighting in the spawn tree:', e); return undefined; });
    };

    const draw = nonce => page(graph, readFile, failure, nonce, highlight, trail);

    const show = error => {
        failure = error;
        // the nonce is new every time, so compare without it
        const html = draw('N');
        if (html === last) return;
        last = html;
        panel.webview.html = draw();
    };

    // another root: sent to the page, which animates to it, rather than replacing the page
    const reroot = next => {
        if (JSON.stringify(next) === JSON.stringify(trail)) return;
        trail = next;
        last = draw('N');
        panel.webview.postMessage({ page: draw() });
    };

    // a clicked name or crumb in the panel
    const focus = message => {
        if (typeof message.focus === 'string' && (graph?.functions[message.focus] || message.focus.startsWith('class:')) && message.focus !== trail.at(-1)) reroot([...trail, message.focus]);
        else if (Number.isInteger(message.crumb) && message.crumb >= 0) reroot(trail.slice(0, message.crumb));
    };

    // a def clicked in the code
    const clicked = ({ textEditor: { document }, selections: [at], kind }) => {
        if (!panel || !graph || kind !== vscode.TextEditorSelectionChangeKind.Mouse || !at.isEmpty || document.languageId !== 'floral') return;
        const range = document.getWordRangeAtPosition(at.active, /[A-Za-z_]\w*/);
        const id = range && functionAt(graph, document.uri.fsPath, at.active.line + 1, document.getText(range));
        const word = range && document.getText(range), here = at.active.line + 1;
        if (id) reroot([id]);
        else if (document.uri.fsPath === root && classes(document.getText()).some(c => c.line === here && c.name === word)) reroot([`class:${word}`]);
        else if (document.uri.fsPath === root && !definitionLines(document.getText()).has(at.active.line)) reroot([]);
    };

    const refresh = () => {
        if (!panel) return;
        stop(running);
        const child = execFile(compiler(), [root, '--graph', '--stdin'], { cwd: path.dirname(root), timeout: 15000, maxBuffer: 16 << 20 }, (failure, stdout, stderr) => {
            if (running !== child || !panel) return; // superseded or closed
            let found;
            try { found = JSON.parse(stdout.trim().split('\n').pop()); } catch { }
            if (!found?.functions) return show(`Could not run \`${compiler()} --graph\`: ${(stderr || failure?.message || stdout).trim().slice(0, 300)}`);
            const error = found.error && `${path.basename(found.error.file)}:${found.error.line}: ${found.error.message}`;
            // the compiler stops at an error, so keep the last whole tree while there is one
            if (!error || !graph) graph = found;
            show(error);
        });
        running = child;
        child.stdin.on('error', () => {}); // the compiler may exit before reading
        child.stdin.end(readFile(root));
    };

    const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 500); };

    // the file of the tree, or one it imports
    const inTree = file => file === root || !!graph && (Object.values(graph.functions).some(f => f.file === file) || graph.edges.some(e => e.file === file));

    const follow = file => {
        if (root !== file) { root = file; graph = undefined; last = undefined; trail = []; }
        panel.title = `Spawn Tree: ${path.basename(root)}`;
    };

    // another .bud file on the left: its tree. An import of the shown one stays, so jumping into it keeps the tree
    const switched = editor => {
        const document = editor?.document;
        if (!panel || document?.languageId !== 'floral' || document.uri.scheme !== 'file' || inTree(document.uri.fsPath)) return;
        follow(document.uri.fsPath);
        refresh();
    };

    const goTo = async ({ file, line }) => {
        if (!inTree(file) || !Number.isInteger(line)) return; // only files the tree names
        const open = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === file);
        const editor = await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: open?.viewColumn ?? vscode.ViewColumn.One });
        const position = new vscode.Position(Math.max(line - 1, 0), editor.document.lineAt(Math.max(line - 1, 0)).firstNonWhitespaceCharacterIndex);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('floral.spawnTree', async () => {
            const document = vscode.window.activeTextEditor?.document;
            if (!document || document.languageId !== 'floral' || document.uri.scheme !== 'file') {
                vscode.window.showErrorMessage('Open a saved Floral file first.');
                return;
            }
            const column = vscode.window.activeTextEditor.viewColumn;
            if (panel) panel.reveal();
            else {
                panel = vscode.window.createWebviewPanel('floralSpawnTree', 'Spawn Tree', vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
                panel.webview.onDidReceiveMessage(message => message.file === undefined ? focus(message) : goTo(message));
                panel.onDidDispose(() => { panel = undefined; last = undefined; trail = []; stop(running); clearTimeout(timer); });
                // pinned: a locked group takes no files, they keep opening on the left. The panel is the active one here
                await vscode.commands.executeCommand('workbench.action.lockEditorGroup');
                await vscode.window.showTextDocument(document, { viewColumn: column });
            }
            follow(document.uri.fsPath);
            await loadTheme();
            refresh();
        }),
        vscode.window.onDidChangeTextEditorSelection(clicked),
        vscode.window.onDidChangeActiveTextEditor(switched),
        vscode.window.onDidChangeActiveColorTheme(async () => { if (panel) { await loadTheme(); refresh(); } }),
        vscode.workspace.onDidSaveTextDocument(d => { if (panel && d.languageId === 'floral') later(); }),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (panel && e.document.languageId === 'floral' && vscode.workspace.getConfiguration('floral', e.document.uri).get('check') === 'onType') later();
        }));
}

module.exports = { register, highlighter, page, tree, trees, functionAt, functionSource, definitionLines, mainSource };
