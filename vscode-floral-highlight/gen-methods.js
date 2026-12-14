// Writes methods.json: the built-in method signatures, read from the compiler (../dist), so the editor never drifts from it.
// Run by rebuild-extension.sh after `npm run build` in the repo root. Descriptions stay in language.js.
const fs = require('fs');
const path = require('path');
const dist = path.join(__dirname, '..', 'dist');
require(path.join(dist, 'compiler', 'walker.js')); // load order: DTypes and Scope import each other
const { DTypes } = require(path.join(dist, 'compiler', 'DTypes.js'));
const { StringifyType } = require(path.join(dist, 'generator', 'generator.js'));

const T = DTypes.typeParamRef({ name: 'T', pack: false });
const groups = {
    Int: DTypes.getPseudomethods(DTypes.resolve('Int')),
    Float: DTypes.getPseudomethods(DTypes.resolve('Float')),
    Bool: DTypes.getPseudomethods(DTypes.resolve('Bool')),
    String: DTypes.getPseudomethods(DTypes.resolve('String')),
    List: DTypes.getPseudomethods(DTypes.resolveGeneric('List', T)),
    Handler: DTypes.resolveGeneric('Handler', T).type.methods,
    Signal: DTypes.resolveGeneric('Signal', T).type.methods,
    Channel: DTypes.resolveGeneric('Channel', T).type.methods,
    Complex: DTypes.resolve('Complex').type.methods,
};
// results the compiler only works out from the call's arguments
const RETURNS = { 'List.map': 'List', 'List.parallelMap': 'List', 'List.filter': 'List', 'List.reduce': 'value', 'List.next': 'Handler | Future<T?>', 'Channel.receive': 'Future<T?>' };
const HIDDEN = ['await']; // used by the `await` keyword, not called by name

const name = type => StringifyType(type).replace(/\bInteger\b/g, 'Int').replace(/Daisy::/g, '');

function signature(group, f) {
    const params = f.isPseudomethod ? f.params.slice(1) : f.params;
    const required = DTypes.minParams(f) - (f.isPseudomethod ? 1 : 0);
    const args = params.map((p, i) => {
        const type = name(p.type);
        return (type.includes('any') ? p.name : `${type} ${p.name}`) + (i >= required ? '?' : '');
    });
    const self = DTypes.resolveGeneric('List', T);
    let returns = RETURNS[`${group}.${f.name}`] ?? name(f.inferReturnTypeFromSelf?.(self) ?? f.returnType);
    if (returns === 'any') returns = 'value';
    return `${f.name}(${args.join(', ')})` + (returns === 'None' ? '' : ` -> ${returns}`);
}

const out = Object.fromEntries(Object.entries(groups).map(([group, methods]) => [group,
    Object.values(methods).filter(f => !f.name.startsWith('_') && !HIDDEN.includes(f.name)).map(f => signature(group, f))]));
// the operations `exposes(...)` takes, with the types each fits and its signature (T: the field's type, Item: a list's item)
out.exposes = require(path.join(dist, 'parser', 'cstPrinter.js')).EXPOSE_OPS;
fs.writeFileSync(path.join(__dirname, 'methods.json'), JSON.stringify(out, null, 2) + '\n');
