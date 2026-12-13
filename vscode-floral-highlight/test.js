// node test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lang = require('./language');

const source = `import "lib" as m
// counts things
class Counter:
    shared total = 0
    def add(Int n):
        total = total + n
    def __log:
        print("x")

type Point = {Int x, Int y}

def work(shared Int n, List<String> names) -> List<String>:
    let local = "def fake: // not a comment \${n}"
    /* def hidden: */
    repeat(let i = 0, 4):
        print(i)
    return names

let c = Counter()
let p = Point {x: 1, y: 2}
let h = spawn work(0, [])
let r = m.Thing()
`;
const symbols = lang.parseSymbols(source);
const moduleSymbols = lang.parseSymbols('export def hello(Int a):\n    print(a)\nclass Thing:\n    def go:\n        print(1)\nexport Thing\ndef secret:\n    print(1)\n');
const load = () => moduleSymbols;
const names = (qualifier, line = 22) => lang.members(symbols, line, qualifier, load).map(s => s.name);

assert(!symbols.some(s => s.name === 'fake' || s.name === 'hidden'));

// T?: valueOr after `x.`, the value's own methods after `x!.`
const opt = lang.parseSymbols('def f(Int? n, String? s):\n    print(n)\n');
assert.deepStrictEqual(lang.members(opt, 1, 'n', load).map(m => m.name), ['valueOr']);
assert.strictEqual(lang.members(opt, 1, 's', load)[0].type, 'String');
assert(lang.members(opt, 1, 's!', load).some(m => m.name === 'split'));

// Name{: the struct's fields not given yet, also for an imported one and across lines; none after `field:`
const structSrc = 'import "lib" as m\ntype W = {Int x, Int y, String name}\nlet a = W{\nlet b = W{x: 1, \nlet c = W{x: 1, y: \nlet d = W{\n    x: f(1, 2),\n    \nlet e = m.V{';
const structLines = structSrc.split('\n');
const structSyms = lang.parseSymbols(structSrc);
const fieldsAt = (line, sym = structSyms, ld = load) => lang.structCompletions(sym, structLines, line, structLines[line].length, ld)?.map(f => f.name);
assert.deepStrictEqual(fieldsAt(2), ['x', 'y', 'name']);
assert.deepStrictEqual(fieldsAt(3), ['y', 'name']);
assert.strictEqual(fieldsAt(4), undefined);
assert.deepStrictEqual(fieldsAt(7), ['y', 'name']);
assert.deepStrictEqual(fieldsAt(8, structSyms, () => lang.parseSymbols('export type V = {Int k}\n')), ['k']);

// exposes(: the operations the field's type allows, from the compiler's table
const ops = (src, line) => { const lines = src.split('\n'); return lang.exposeCompletions(lines, line, lines[line].length)?.map(c => c.name); };
assert.deepStrictEqual(ops('    shared List<Int> xs exposes(', 0), ['get', 'set', 'update', 'length', 'push', 'pushFront']);
assert.deepStrictEqual(ops('    shared Int n exposes(get: g, ', 0), ['set', 'update']);
assert.deepStrictEqual(ops('    const String s = "a" exposes(', 0), ['get', 'length']);
assert.deepStrictEqual(ops('    shared List<Int> xs exposes(\n        get: g,\n        ', 2), ['set', 'update', 'length', 'push', 'pushFront']);
assert.strictEqual(ops('    shared Int n exposes(get: ', 0), undefined); // the method name goes here
const exposedDog = lang.parseSymbols('class D:\n    shared List<String> xs exposes(push: add, length: count)\n');
assert.deepStrictEqual(exposedDog.find(s => s.name === 'add').params, ['String item']);
assert.strictEqual(exposedDog.find(s => s.name === 'count').returns, 'Int');

// shared values: setIfChanged and compareSet, also on a shared field and parameter; not on plain ones
const sharedSrc = lang.parseSymbols('type T = {Int w}\nclass W:\n    shared T cache\n    let T plain\n    def f(shared Int n):\n        print(n)\nshared total = 0\n');
const sharedNames = (q, l) => lang.members(sharedSrc, l, q, load).map(m => m.name);
assert(sharedNames('cache', 5).includes('setIfChanged') && sharedNames('cache', 5).includes('w'));
assert(sharedNames('n', 5).includes('compareSet'));
assert(sharedNames('total', 7).includes('setIfChanged'));
assert(!sharedNames('plain', 5).includes('setIfChanged'));

// inherited fields and methods: after `dog.`, and by name inside the child class
const family = lang.parseSymbols('class Animal:\n    shared Int steps = 0\n    def constructor(Int n):\n        print(n)\n    def walk:\n        print(1)\n    def sound -> String:\n        return "."\nclass Dog extends Animal:\n    def sound -> String:\n        return "w"\n    def fetch:\n        walk()\nclass Puppy extends Dog:\n    def yip:\n        print(2)\nlet p = Puppy(1)\n');
assert.deepStrictEqual(lang.members(family, 16, 'p', load).map(s => s.name).sort(), ['fetch', 'sound', 'walk', 'yip']);
assert.deepStrictEqual(lang.members(family, 12, 'super', load).map(s => s.name).sort(), ['sound', 'walk']);
const inDog = lang.visible(family, 12).map(s => s.name);
assert(inDog.includes('steps') && inDog.includes('walk'));
assert.strictEqual(lang.visible(family, 12).find(s => s.name === 'sound').line, 9);
assert.deepStrictEqual(names('c'), ['add']);
assert.deepStrictEqual(names('p'), ['x', 'y']);
assert(names('h').includes('done'));
assert(names('names', 13).includes('push'));
assert(names('local', 13).includes('split'));
assert(names('math').includes('sqrt'));
assert(names('thread.parent').includes('send'));
assert.deepStrictEqual(names('m'), ['hello', 'Thing']);
assert.deepStrictEqual(names('r'), ['go']);
assert(!lang.visible(symbols, 22).some(s => s.name === 'local'));

const work = lang.lookup(symbols, 20, undefined, 'work', load);
assert.deepStrictEqual(work.params, ['shared Int n', 'List<String> names']);
assert.strictEqual(work.returns, 'List<String>');
assert.strictEqual(lang.docComment(source, 2), 'counts things');
assert.strictEqual(lang.lookup(symbols, 22, 'm', 'hello', load).file, 'lib');

assert.deepStrictEqual(lang.callAt('work(a, [1, 2], f(x'), { qualifier: undefined, name: 'f', argument: 0, open: 17 });
assert.deepStrictEqual(lang.callAt('math.pow(f(1, 2), '), { qualifier: 'math', name: 'pow', argument: 1, open: 8 });
assert.deepStrictEqual(lang.parameters('f(Function<Int,Int> g, Int n) -> Int'), ['Function<Int,Int> g', 'Int n']);
assert(lang.inText('let a = "x') && lang.inText('// x') && lang.inText('/* x'));
assert(!lang.inText('let a = "x ${y') && !lang.inText('let a = "x" '));

// every example parses, and every JSON file is valid
const examples = path.join(__dirname, '..', 'examples');
for (const f of fs.readdirSync(examples).filter(f => f.endsWith('.bud'))) lang.parseSymbols(fs.readFileSync(path.join(examples, f), 'utf8'));
// `bud --check` reports types as the source writes them (`a.Item`), so `x.` after such a variable finds its members
const checked = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, '..', 'dist', 'cli.js'), path.join(__dirname, '..', 'tests', 'namespace_types.bud'), '--check'], { encoding: 'utf8' }));
const checkedTypes = checked.filter(d => d.severity === 'type').map(d => d.type);
assert(checkedTypes.includes('a.Item') && !checkedTypes.some(t => t.includes('::')), checkedTypes.join(', '));

// a constructor call is colored as a type, not a function
const grammar = JSON.parse(fs.readFileSync(path.join(__dirname, 'syntaxes/daisy.tmLanguage.json'), 'utf8'));
const typeRule = new RegExp(grammar.repository.types.patterns.at(-1).match, 'g');
assert.deepStrictEqual('let v = widget.Widget() + Box<Int>(1) + MAX_W + run()'.match(typeRule), ['Widget', 'Box', 'Int']);

for (const f of ['package.json', 'language-configuration.json', 'syntaxes/daisy.tmLanguage.json', 'snippets/floral.json']) {
    JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
}
// import <name> keeps the brackets, so the extension resolves it through the .bconfig's libs
assert.deepStrictEqual(lang.parseSymbols('import <sdl> as sdl\n').filter(s => s.kind === 'import').map(s => [s.name, s.path]), [['sdl', '<sdl>']]);
// the spawn tree: recursion and a second caller end the expansion, unknown calls are leaves, source is escaped
const spawnTree = require('./spawntree');
const treeDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'floral-tree-'));
const treeFile = path.join(treeDir, 'main.bud');
fs.writeFileSync(path.join(treeDir, 'lib.bud'), 'export def helper(Int n) -> Int:\n    return n\nend\n');
fs.writeFileSync(treeFile, `import "lib.bud" as lib
class Box:
    let Int n = 0
    def bump(): n = n + 1
end
def fib(Int n) -> Int:
    if (n < 2): return n
    return fib(n - 1) + fib(n - 2)
end
def work(Int n) -> Int:
    print("<b>")
    return fib(n) + lib.helper(n)
end
def run(Function<Int, Int> f): print(f(3))
const b = Box()
let c = Box()
c.bump()
const h = spawn work(
    3
)
run(fib)
print(await [1].parallelMap(work))
`);
const graph = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, '..', 'dist', 'cli.js'), treeFile, '--graph'], { encoding: 'utf8' }));
const read = f => fs.readFileSync(f, 'utf8');
const show = (n, depth = 0) => [`${'  '.repeat(depth)}${n.spawned ? 'spawn ' : ''}${n.name}${n.args ?? ''}${n.note ? ` [${n.note}]` : ''}${n.unknown ? ' [unknown]' : ''}`, ...n.children.flatMap(c => show(c, depth + 1))];
assert.deepStrictEqual(show(spawnTree.tree(graph, read)), [
    'main',
    '  Box.bump()',
    '  spawn work(Int n)',
    '    fib(Int n)',
    '      fib(Int n) [recursive]',
    '      fib(Int n) [recursive]', // two calls on one line, two boxes
    '    helper(Int n)',
    '  fib(Int n)',
    '  run(Function<Int, Int> f)',
    '    f [unknown]',
    '  spawn work(Int n)', // the same function from another line has a box of its own, without its calls again
]);
const html = spawnTree.page(graph, read, undefined, 'N');
assert(html.includes('print(&quot;&lt;b&gt;&quot;)') && !html.includes('<b>') && html.includes("default-src 'none'"));
// a highlighter's colours become classes, the text is still escaped
// clicked into: only what that function reaches, with a crumb back
const workId = Object.keys(graph.functions).find(id => graph.functions[id].name === 'work');
assert.strictEqual(spawnTree.tree(graph, read, workId).name, 'work');
const focused = spawnTree.page(graph, read, undefined, 'N', undefined, [workId]);
assert(focused.includes('data-crumb="0">main</button>') && !focused.includes('>main</button><span class="args"'));
// every function box can be opened, a repeat included
assert(!html.includes('shown above') && html.split('<details').length - 1 === html.split('data-focus=').length - 1);
// a click in the code: only the name in a def, calls and passed functions are left alone
const lineOf = start => read(treeFile).split('\n').findIndex(l => l.startsWith(start)) + 1;
const idOf = name => Object.keys(graph.functions).find(id => graph.functions[id].name === name);
const at = (start, word) => spawnTree.functionAt(graph, treeFile, lineOf(start), word);
assert.strictEqual(at('def fib', 'fib'), idOf('fib'));
assert.strictEqual(at('    def bump', 'bump'), idOf('Box.bump'));
assert.strictEqual(at('def fib', 'Int'), undefined);
assert.strictEqual(at('const h', 'work'), undefined);
assert.strictEqual(at('run(fib)', 'fib'), undefined);
const painted = spawnTree.page(graph, read, undefined, 'N', s => s.split('\n').map(l => [[l, '#ff0000']]));
assert(painted.includes('.c0 { color: #ff0000; }') && painted.includes('<span class="c0">') && !painted.includes('<b>'));
assert.strictEqual(spawnTree.functionSource(read(treeFile), 6).source.split('\n').at(-1), 'end');
assert(!spawnTree.mainSource(read(treeFile)).includes('def '));
// a click on these goes back to the whole tree, inside a function or class it stays
const defined = spawnTree.definitionLines(read(treeFile));
assert(!defined.has(lineOf('const h') - 1) && defined.has(lineOf('def fib')) && defined.has(lineOf('class Box')));
// the diagnostics of --check do not change
assert(Array.isArray(checked));
// send and receive: a box each, everything between a parent and a child in one colour
const messages = path.join(treeDir, 'messages.bud');
fs.writeFileSync(messages, `def child:
    send("up")
    print(await thread.parent.receive())
end
def alone: send("nobody listens")
let t = spawn child()
print(await t.receive())
t.send("down")
spawn alone()
let Channel<String> words
print(await words.receive(), await words.receive())
`);
const talk = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, '..', 'dist', 'cli.js'), messages, '--graph'], { encoding: 'utf8' }));
const pairs = n => [...(n.message ? [`${n.sites[0].line} ${n.name} ${n.pair ?? '-'}`] : []), ...n.children.flatMap(pairs)];
assert.deepStrictEqual(pairs(spawnTree.tree(talk, read)), ['2 send 1', '3 receive 1', '7 receive 1', '8 send 1', '5 send 2', '11 words.receive 3', '11 words.receive 3']);
assert(spawnTree.page(talk, read, undefined, 'N').includes('class="box pair1" data-pipe="0"'));
// `exposes` methods and the toString that printing runs are Floral functions too
const fields = path.join(treeDir, 'fields.bud');
fs.writeFileSync(fields, `class Cell:
    shared Int value exposes(get: getValue, set: setValue)
    def toString() -> String: return "cell"
end
shared c = Cell()
c.setValue(c.getValue() + 1)
print(c)
`);
const exposed = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, '..', 'dist', 'cli.js'), fields, '--graph'], { encoding: 'utf8' }));
assert.deepStrictEqual(spawnTree.tree(exposed, read).children.map(c => `${c.sites[0].line} ${c.name}${c.args}`).sort(),
    ['6 Cell.getValue()', '6 Cell.setValue(Int value)', '7 Cell.toString()']);
// a class is a root of its own, with its methods
assert.deepStrictEqual(spawnTree.trees(exposed, read).map(r => [r.name, r.children.length]), [['main', 3], ['Cell', 3]]);
assert(spawnTree.page(exposed, read, undefined, 'N', undefined, ['class:Cell']).includes('data-crumb="0">main</button>'));
// a repeat that has calls gets a box that jumps to the one showing them
assert(spawnTree.page(graph, read, undefined, 'N').includes('data-jump="fn ') && !spawnTree.page(exposed, read, undefined, 'N').includes('data-jump='));
// no top level code, no main
const library = path.join(treeDir, 'library.bud');
fs.writeFileSync(library, `import "lib.bud" as lib
// only a class
class Cell:
    def one() -> Int: return lib.helper(1)
end
`);
const quiet = JSON.parse(require('child_process').execFileSync('node', [path.join(__dirname, '..', 'dist', 'cli.js'), library, '--graph'], { encoding: 'utf8' }));
assert.deepStrictEqual(spawnTree.trees(quiet, read).map(r => r.name), ['Cell']);
// the panel: locked in its own group, follows another file, stays for an import of the shown one
(async () => {
    const commands = {}, run = [], handlers = {};
    const on = name => handler => { handlers[name] = handler; };
    const editor = file => ({ viewColumn: 1, document: { languageId: 'floral', uri: { scheme: 'file', fsPath: file } } });
    const panel = { webview: { onDidReceiveMessage() {} }, onDidDispose() {}, reveal() {} };
    const vscode = {
        ViewColumn: { One: 1, Beside: -2 },
        commands: { registerCommand: (name, f) => { commands[name] = f; }, executeCommand: async name => { run.push(name); } },
        extensions: { all: [] },
        workspace: { getConfiguration: () => ({ get: () => undefined }), onDidSaveTextDocument: on('save'), onDidChangeTextDocument: on('type') },
        window: {
            activeTextEditor: editor('/a/main.bud'), createWebviewPanel: () => panel, showTextDocument: async () => {},
            onDidChangeActiveColorTheme: on('theme'), onDidChangeTextEditorSelection: on('select'), onDidChangeActiveTextEditor: on('editor'),
        },
    };
    spawnTree.register({ subscriptions: [] }, vscode, () => 'no-such-compiler', () => '');
    await commands['floral.spawnTree']();
    assert.deepStrictEqual(run, ['workbench.action.lockEditorGroup']);
    assert.strictEqual(panel.title, 'Spawn Tree: main.bud');
    handlers.editor(undefined); // the panel itself took the focus
    handlers.editor(editor('/a/other.bud'));
    assert.strictEqual(panel.title, 'Spawn Tree: other.bud');
})().catch(e => { console.error(e); process.exit(1); });
fs.rmSync(treeDir, { recursive: true });
console.log('extension tests passed');
