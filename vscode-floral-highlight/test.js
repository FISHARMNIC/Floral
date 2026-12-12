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
console.log('extension tests passed');
