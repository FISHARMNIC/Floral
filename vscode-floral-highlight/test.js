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

assert.deepStrictEqual(lang.callAt('work(a, [1, 2], f(x'), { qualifier: undefined, name: 'f', argument: 0 });
assert.deepStrictEqual(lang.callAt('math.pow(f(1, 2), '), { qualifier: 'math', name: 'pow', argument: 1 });
assert.deepStrictEqual(lang.parameters('f(Function<Int,Int> g, Int n) -> Int'), ['Function<Int,Int> g', 'Int n']);
assert(lang.inText('let a = "x') && lang.inText('// x') && lang.inText('/* x'));
assert(!lang.inText('let a = "x ${y') && !lang.inText('let a = "x" '));

// every example parses, and every JSON file is valid
const examples = path.join(__dirname, '..', 'examples');
for (const f of fs.readdirSync(examples).filter(f => f.endsWith('.bud'))) lang.parseSymbols(fs.readFileSync(path.join(examples, f), 'utf8'));
for (const f of ['package.json', 'language-configuration.json', 'syntaxes/daisy.tmLanguage.json', 'snippets/floral.json']) {
    JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
}
console.log('extension tests passed');
