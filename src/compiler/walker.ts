import { cppName, sourceName, KEYWORD_SUFFIX } from '../parser/cppNames';
import { EXPOSE_OPS } from '../parser/cstPrinter';
import * as ast from "../parser/ast";
import * as path from "path";
import { DTypes } from "./DTypes";
import { Scope, ScopeType, CHILDREN_PENDING, PARENT_METHODS } from "./Scope";
import { DSError, DSWarn } from "./DSError";
import { Generator, CheckArgumentTypes, CompareTypes, StringifyType, Unwrap, Detach, DetachArgs, CallArgs, Plain, isNested, requireShared, isLocalValue, Isolate, Widen, rejectFuture } from "../generator/generator";
import { session, GraphEdge } from "./context";
import { activeSourceCode, setActiveSourceCode, ProcessedLine } from "../parser/indent";

export function TypeString(type: DTypes.Type, str: string, isGlobal = false): DTypes.TypedValue {
    return { name: str, type, isGlobal };
}

export function RemoveType(value: DTypes.TypedValue | DTypes.TypedValue[]): string | string[] {
    if (Array.isArray(value)) {
        return value.map(v => v.name);
    }
    return value.name;
}

const NONE: DTypes.Type = { kind: "primitive", type: DTypes.Primitive.None };
const noneValue = (): DTypes.TypedValue => TypeString(NONE, "");

export type ExportedItem =
    | { kind: 'function'; name: string; func: DTypes.Function }
    // cname: set for C++ identifiers, which are not inside the module's namespace
    | { kind: 'variable'; name: string; varType: DTypes.Type; cname?: string };

// The `local class` a value of this type holds, directly or inside lists, structs, optionals and generic
// arguments. Such a value must stay on its thread. A non-local class cannot hold one (see visitField)
function localClassIn(type: DTypes.Type, seen = new Set<DTypes.Type | string>()): string | undefined {
    // a generic struct builds its field types anew on each read, so a recursive one is recognized by name
    const key = DTypes.isStruct(type) || type.kind === "class" ? `${type.kind}:${type.type.name}` : type;
    if (seen.has(key)) return;
    seen.add(key);
    if (DTypes.isFunction(type)) return type.type.local ? "a lambda using a local object" : undefined;
    if (type.kind === "class" && type.type.local) return `local class '${sourceName(type.type.name.replace(/<.*/, ""))}'`;
    const inner = [...(type.typeArgs ?? []), ...(DTypes.isList(type) ? [type.type.itemType] : []), ...(DTypes.isStruct(type) ? Object.values(type.type.properties) : [])];
    for (const t of inner) {
        const found = localClassIn(t, seen);
        if (found) return found;
    }
}

// A function made by a call on or with a local object may use that object, so it keeps the local mark
function markLocalResult(result: DTypes.TypedValue, func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
    if (!DTypes.isFunction(result.type) || !(func.local || args.some(a => a && localClassIn(a.type)))) return result;
    return { ...result, type: { ...result.type, type: { ...result.type.type, local: true } } };
}

function rejectSharedLocal(type: DTypes.Type) {
    const local = type.wrapType === "shared" && localClassIn(type);
    if (local) throw new DSError(`A shared value cannot hold ${local}, its objects stay on one thread`);
}

// The type of a declaration without a value: `let Int x`, `shared List<Int> y`
function typeWithoutValue(kind: ast.Declaration['kind'], varType: DTypes.Type): DTypes.Type {
    if (DTypes.isChannel(varType)) kind = 'let';
    switch (kind) {
        case 'const': return { ...varType, const: true };
        case 'unsafe': return asUnsafe(varType);
        case 'shared':
            if (varType.const) throw new DSError(`'shared const' makes no sense: a constant cannot change, so there is nothing to share. Use 'const'`);
            if (varType.wrapType === "shared") throw new DSError(`'${StringifyType(varType)}' is already a shared type, remove the 'shared' qualifier`);
            rejectSharedLocal({ ...varType, wrapType: "shared" });
            return { ...varType, wrapType: "shared" };
        default: return varType;
    }
}

// whether `type` reaches a const object: itself, or one inside a list, T? or struct
function constObject(type: DTypes.Type, inConst = false, seen = new Set<string>()): boolean {
    if (holdsObject(type) && type.const) return true;
    if (DTypes.isUserClass(type)) return inConst && !type.sharedObject;
    const within = inConst || !!type.const;
    if (DTypes.isList(type)) return constObject(type.type.itemType, within, seen);
    if (DTypes.isOptional(type)) return constObject(type.typeArgs![0], within, seen);
    if (!DTypes.isStruct(type) || seen.has(StringifyType(type))) return false;
    seen.add(StringifyType(type));
    return Object.values(type.type.properties).some(t => constObject(t, within, seen));
}

// a const object stays const wherever it goes: copying the reference would lose that.
// A `const` place (`const List<Bag>`) may hold it
function rejectConst(expected: DTypes.Type | undefined, value: DTypes.Type, what: string) {
    if (expected && !expected.const && !DTypes.isAny(expected) && constObject(value)) {
        throw new DSError(`${what} would lose 'const': a const object${value.globalView ? " (a global read inside a function)" : ""} cannot be used where it could be changed`);
    }
}

// what a method of a const object returns may be the object itself or a part of it, so it is const too
// shortcut: a new object from a factory method is const as well, track what a method returns if that bites
function handedOut(receiver: DTypes.Type, result: DTypes.Type): DTypes.Type {
    if (!receiver.const || result.wrapType === "shared") return result;
    const inside = inherit(receiver, result);
    return constObject(inside) ? inside : result;
}

// a value picked or built from ones that hold const objects keeps them const
function keepConst(result: DTypes.TypedValue, from: DTypes.TypedValue[]): DTypes.TypedValue {
    if (!from.some(v => constObject(v.type))) return result;
    const t = result.type;
    return { ...result, type: DTypes.isList(t) ? { ...t, type: { ...t.type, itemType: { ...t.type.itemType, const: true } } } : { ...t, const: true } };
}

// the type of a new copy, which nothing about the original restricts
function mutable(t: DTypes.Type): DTypes.Type {
    const result = { ...t, const: false, globalView: false, unsafe: false };
    if (DTypes.isList(result)) return { ...result, wrapType: "local", type: { ...result.type, itemType: mutable(result.type.itemType) } };
    if (DTypes.isOptional(result)) return { ...result, typeArgs: [mutable(result.typeArgs![0])] };
    return result;
}

// the arguments of a Bud function or method: const only goes to const parameters
function rejectConstArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[], name: string) {
    args.forEach((a, i) => a && params[i] && rejectConst(params[i].type, a.type, `Argument ${i + 1} of '${sourceName(name)}'`));
}

// a function reads an unshared global object, list or struct as const, so it cannot keep the reference for later
function rejectStoredGlobal(value: DTypes.Type) {
    if (value.globalView && holdsObject(value)) throw new DSError(`A global object cannot be stored from inside a function, which reads it as const: declare it 'shared'`);
}

// a `-> T` function returning a shared object would let the caller use it as an unshared one
function losesShared(expected: DTypes.Type, actual: DTypes.Type): boolean {
    if (DTypes.isUserClass(actual)) return !!actual.sharedObject && DTypes.isUserClass(expected) && !expected.sharedObject;
    if (DTypes.isList(actual) && DTypes.isList(expected)) return losesShared(expected.type.itemType, actual.type.itemType);
    if (DTypes.isOptional(actual) && DTypes.isOptional(expected)) return losesShared(expected.typeArgs![0], actual.typeArgs![0]);
    return false;
}

// whether the object given as parameter `index` of `fn` gets changed
function changesParam(fn: DTypes.Function, index: number, seen: Set<unknown>): boolean {
    const found = fn.changed?.get(index);
    if (!found || seen.has(found)) return false;
    seen.add(found);
    return found.some(changes => changes(seen));
}

// whether `body` assigns `name` itself (`name = ...`), anywhere inside
function assigns(body: ast.Statement[], name: string): boolean {
    return containsNode(body, n => n.type === 'AssignmentExpr' && n.target?.type === 'Identifier' && n.target.name === name);
}

// a class object, or a T? holding one: copying it still reaches the same object (deepCopy keeps objects)
function holdsObject(type: DTypes.Type): boolean {
    return DTypes.isUserClass(type) || (DTypes.isOptional(type) && DTypes.isUserClass(type.typeArgs![0]));
}

// A list or struct variable holds a local handle
function asLocal(type: DTypes.Type): DTypes.Type {
    return (DTypes.isStruct(type) || DTypes.isList(type)) && !type.wrapType && !type.pureCppClass
        ? { ...type, wrapType: "local" }
        : type;
}

function asUnsafe(type: DTypes.Type): DTypes.Type {
    if (!isNested(type) || type.wrapType === "shared") throw new DSError(`'unsafe' is only for lists and structs, not '${StringifyType(type)}'`);
    return asLocal({ ...type, unsafe: true });
}

// The type of a declaration with a value. An explicit type wins over the value's type.
function typeWithValue(kind: ast.Declaration['kind'], varType: DTypes.Type | undefined, valueType: DTypes.Type): DTypes.Type {
    // a channel is already made for several threads: `shared` adds nothing
    if (kind === 'shared' && DTypes.isChannel(varType ?? valueType)) return varType ?? valueType;
    if (kind === 'const') {
        const constType: DTypes.Type = { ...(varType ?? valueType), const: true, unsafe: false, rebindable: false };
        if (constType.wrapType === "shared") throw new DSError(`Constant declarations do not need to be shared, as they cannot be modified`);
        return asLocal(constType);
    }
    if (kind === 'shared') {
        const object = varType ?? valueType;
        // the object stays a plain reference, its method calls lock it
        if (DTypes.isUserClass(object)) {
            const local = localClassIn(object);
            if (local) throw new DSError(`A shared value cannot hold ${local}, its objects stay on one thread`);
            return { ...object, const: false, sharedObject: true };
        }
        // `shared Dog? x`: the object in it is shared too
        const held = DTypes.isOptional(object) ? object.typeArgs![0] : undefined;
        if (held && DTypes.isUserClass(held)) return { ...DTypes.resolveGeneric("Optional", { ...held, sharedObject: true }), wrapType: "shared" };
        if (varType?.const) throw new DSError(`'shared const' makes no sense: a constant cannot change, so there is nothing to share. Use 'const'`);
        const base = varType ?? { ...valueType, const: false };
        if (base.wrapType === "shared") throw new DSError(varType
            ? `'${StringifyType(base)}' is already a shared type, remove the 'shared' qualifier`
            : `The value is already shared, so 'shared' adds nothing, and 'let' would copy it. To alias it, spell out the type: 'shared ${StringifyType({ ...base, wrapType: undefined })} name = ...'`);
        return { ...base, wrapType: "shared" };
    }
    // let / unsafe: an inferred shared value becomes a plain local value
    const keep = valueType.globalView || (holdsObject(valueType) && valueType.const);
    const inferred: DTypes.Type = varType ?? { ...valueType, const: keep, unsafe: false };
    const raw: DTypes.Type = !varType && inferred.wrapType === "shared" ? { ...inferred, wrapType: undefined } : inferred;
    const base = asLocal(raw);
    if (kind === 'unsafe') return asUnsafe(base);
    // `let w = constObject`: w may be given another object, which stays read only through it
    return holdsObject(base) ? { ...base, rebindable: !!base.const } : base;
}

// an existing value, not one made by the expression: `a`, `a.b`, `a[0]`, `a!`
function isPlace(e: ast.Expression): boolean {
    return ['Identifier', 'FieldAccess', 'IndexAccess'].includes(e.type) || (e.type === 'MethodCall' && e.method === 'get');
}

// the variable a place is in: `a` for `a.b[0]!`
function placeRoot(e: ast.Expression): ast.Expression {
    while (e.type === 'FieldAccess' || e.type === 'IndexAccess' || (e.type === 'MethodCall' && e.method === 'get')) e = e.object;
    return e;
}

// where a shared value was read, for the read-then-write warning
type Source = { name: string; line: number };

// a shared Int, Float, Bool or Byte is an atomic, not a locked value (see _LockFree in Shared.hpp)
function isLockFree(t: DTypes.Type): boolean {
    return DTypes.isPrimitive(t) && [DTypes.Primitive.Integer, DTypes.Primitive.Float, DTypes.Primitive.Bool, DTypes.Primitive.Byte].includes(t.type);
}

// a list or struct parameter without 'shared', 'const' or 'unsafe' is copied on every call
// C++ types (`cppType`) are passed by reference, so they are never copied
function isPlainParam(t: DTypes.Type): boolean {
    // a class object is never copied, so plain would let the function change the caller's object unannounced
    if (holdsObject(t)) {
        const object = (DTypes.isOptional(t) ? t.typeArgs![0] : t) as Extract<DTypes.Type, { kind: "class" }>;
        return !t.const && t.wrapType !== "shared" && !object.sharedObject && !object.type.local;
    }
    return (DTypes.isStruct(t) || DTypes.isList(t)) && !t.typeParam && t.wrapType !== "shared" && !t.const && !t.unsafe && !t.pureCppClass;
}

// what a function may do with a parameter
function access(t: DTypes.Type): string {
    const shared = t.wrapType === "shared" || t.sharedObject || (DTypes.isOptional(t) && !!t.typeArgs![0].sharedObject);
    return `${!!t.const} ${shared} ${!!t.unsafe}`;
}

// generated code for a value, as close to what was written as it can be made
function written(code: string): string {
    return code.replace(/__opt\d+\.get\("(\w+)"\)/g, '$1').replaceAll('.get()', '').replace(/\.get\(Daisy::String\("(\w+)"\)\)/g, '')
        .replace(/(Daisy::Threads::)?activeSlaveChannel(, )?|__DAISY_channel(, )?/g, '').replace(/->/g, '.');
}

function checkConstReceiver(object: DTypes.TypedValue, method: DTypes.Function) {
    if (method.mutates && object.type.const) {
        throw new DSError(`Cannot call '${method.name}' on const '${written(object.name)}', it modifies the value`);
    }
}

// Whether calling `name` on a `cls` may change the object, with every override it can dispatch to.
// `exact` is super.name(): only that one implementation
function changesObject(cls: DTypes.Class, name: string, exact = false, seen = new Set<unknown>(), plainOnly = false): boolean {
    cls = cls.generic ?? cls;
    let declaring: DTypes.Class | undefined = cls;
    while (declaring && !declaring.own?.has(name)) declaring = declaring.parent;
    const overrides = (c: DTypes.Class): DTypes.Class[] => (c.children ?? []).flatMap(k => [...(k.own?.has(name) ? [k] : []), ...overrides(k)]);
    return [...(declaring ? [declaring] : []), ...(exact ? [] : overrides(cls))].some(k => {
        const key = `${k.name}.${name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (!plainOnly && k.passes?.get(name)?.some(changes => changes(seen))) return true;
        return !!(plainOnly ? k.plain : k.direct)?.has(name) || !!k.calls?.get(name)?.some(([c, n, e]) => changesObject(c, n, e, seen, plainOnly));
    });
}

// whether `name` itself, or an override of it, writes a plain field
function writesPlain(cls: DTypes.Class, name: string): boolean {
    cls = cls.generic ?? cls;
    let declaring: DTypes.Class | undefined = cls;
    while (declaring && !declaring.own?.has(name)) declaring = declaring.parent;
    const below = (c: DTypes.Class): boolean => !!c.plain?.has(name) || (c.children ?? []).some(below);
    return !!declaring?.plain?.has(name) || below(cls);
}

// the class of an object in `type` that another thread must not get: neither const nor shared
// `anyConst`: also a const view of an object someone else may change. Local class objects are skipped then, they cannot leave anyway
function unsharedObject(type: DTypes.Type, seen = new Set<unknown>(), anyConst = false): string | undefined {
    // a global that only reads as const inside a function is not const
    if (!anyConst && type.const && !type.globalView) return;
    if (DTypes.isUserClass(type)) return type.sharedObject || (anyConst && type.kind === "class" && type.type.local) ? undefined : StringifyType(type);
    if (DTypes.isList(type)) return unsharedObject(type.type.itemType, seen, anyConst);
    if (DTypes.isOptional(type)) return unsharedObject(type.typeArgs![0], seen, anyConst);
    // by name: a generic struct builds a new object at every access of a recursive field
    if (DTypes.isStruct(type) && !seen.has(StringifyType(type))) {
        seen.add(StringifyType(type));
        for (const t of Object.values(type.type.properties)) {
            const found = unsharedObject(t, seen, anyConst);
            if (found) return found;
        }
    }
}

// whether a value of this type gives whoever holds it a way to an unshared object
function reachesObject(type: DTypes.Type): boolean {
    return !!heldObject(type) || (type.wrapType !== "shared" && !!unsharedObject(type, new Set(), true));
}

// Where the objects in a value come from: a plain field of the object (by name), or a parameter (by index)
// field names and parameter numbers, plus the locals read: in a loop a local can be assigned a field further down
type Origin = Set<string | number> & { locals?: Set<DTypes.Type> };

const reads = (o: Origin) => o.size > 0 || !!o.locals;

function addOrigin(to: Origin, from: Origin): Origin {
    from.forEach(x => to.add(x));
    from.locals?.forEach(l => (to.locals ??= new Set()).add(l));
    return to;
}

// the unshared object captured by a function value in `type`, looked for through lists, T? and structs
function heldObject(type: DTypes.Type, seen = new Set<unknown>()): string | undefined {
    if (DTypes.isFunction(type)) return type.type.holds;
    if (DTypes.isList(type)) return heldObject(type.type.itemType, seen);
    if (DTypes.isOptional(type)) return heldObject(type.typeArgs![0], seen);
    // by name: a generic struct builds a new object at every access of a recursive field
    if (DTypes.isStruct(type) && !seen.has(StringifyType(type))) {
        seen.add(StringifyType(type));
        for (const t of Object.values(type.type.properties)) {
            const found = heldObject(t, seen);
            if (found) return found;
        }
    }
}

// a capture mark travels into the place that stores the function, also one with a declared type
function carry(target: DTypes.Type, value: DTypes.Type) {
    if (DTypes.isFunction(target) && DTypes.isFunction(value) && value.type.holds) target.type.holds = value.type.holds;
    else if (DTypes.isList(target) && DTypes.isList(value)) carry(target.type.itemType, value.type.itemType);
    else if (DTypes.isOptional(target)) carry(target.typeArgs![0], DTypes.isOptional(value) ? value.typeArgs![0] : value);
}

// which objects in a type are marked shared: C++ cannot tell them apart, the checks can
function sharedShape(t: DTypes.Type): string {
    return t.sharedObject ? "s" : DTypes.isList(t) ? `[${sharedShape(t.type.itemType)}]` : DTypes.isOptional(t) ? sharedShape(t.typeArgs![0]) : "";
}

// top level names become C++ globals, next to the generated entry point
function checkNotMain(name: string) {
    if (name === "main") throw new DSError(`'main' is reserved for the program's entry point (top level code), choose another name`);
}

// A list, struct or optional reached through a const or unsafe value is that too
function inherit(parent: DTypes.Type, child: DTypes.Type): DTypes.Type {
    // objects reached through a global seen from a function are const too
    if (parent.globalView && DTypes.isUserClass(child)) return child.sharedObject ? child : { ...child, const: true, globalView: true };
    if (parent.const && DTypes.isUserClass(child)) return child.sharedObject ? child : { ...child, const: true };
    if (!(DTypes.isList(child) || DTypes.isStruct(child) || DTypes.isOptional(child))) return child;
    const { const: _const, unsafe, globalView } = parent;
    if (globalView) return { ...child, const: true, globalView };
    return _const || unsafe ? { ...child, ...(_const && { const: true }), ...(unsafe && { unsafe }) } : child;
}

// The type a parameter or inferred return type takes from a value
function valueType(type: DTypes.Type): DTypes.Type {
    const { wrapType, const: _const, unsafe, rebindable, ...rest } = type;
    const plain = rest as DTypes.Type;
    if (!DTypes.isFunction(plain)) return plain;
    // only the signature: a named function's C++ name must not follow the value around
    const params = plain.type.params.map((p, i) => ({ name: `arg${i}`, type: p.type }));
    return { kind: "function", type: { name: "Function", params, returnType: plain.type.returnType } };
}

// The type of an untyped parameter for one argument. Shared stays shared, const is copied like into a typed parameter
function argumentType(type: DTypes.Type, param: string, func: string): DTypes.Type {
    const result = valueType(type);
    const unusable = DTypes.isAny(result) || (DTypes.isClass(result) && result.type.globals) || result.typeParam || /\b(auto|void)\b(?!\()/.test(DTypes.toCpp(result));
    if (unusable) throw new DSError(`Cannot infer the type of parameter '${param}' of '${func}' from '${StringifyType(type)}', give the value a known type`);
    if (type.wrapType === "shared") return { ...result, wrapType: "shared" };
    // const unless shared: no copy, and changing it is an error
    const reference = (isNested(result) || holdsObject(result)) && !result.pureCppClass && !result.sharedObject;
    return reference ? { ...result, const: true } : result;
}

// clang would reject these too, but only a template instance can get here with types nobody wrote down
function checkOptionalOperands(left: DTypes.Type, op: string, right: DTypes.Type) {
    const optional = [left, right].find(t => DTypes.isOptional(t));
    if (optional) throw new DSError(`Operator '${op}' cannot be used on '${StringifyType(optional)}', check it with x? and read it with x!`);
}

function checkOperands(left: DTypes.Type, op: string, right: DTypes.Type) {
    if (op === '&&' || op === '||') return;
    const group = (t: DTypes.Type) => {
        if (DTypes.isInteger(t) || DTypes.isFloat(t) || StringifyType({ ...t, wrapType: undefined }) === "Byte") return "number";
        // cpp types, Complex and unknown values are left to clang
        if (DTypes.isPrimitive(t) || DTypes.isList(t) || DTypes.isUserClass(t) || (DTypes.isStruct(t) && !t.pureCppClass)) return StringifyType({ ...t, wrapType: undefined, const: false });
    };
    const a = group(left), b = group(right);
    if (!a || !b) return;
    const allowed = a === b && (op === '==' || op === '!=' || a === "number" || (a === "String" && ['+', '<', '>', '<=', '>='].includes(op)));
    if (!allowed) throw new DSError(`Operator '${op}' cannot be used with '${StringifyType(left)}' and '${StringifyType(right)}'`);
}

const LIBC_NAMES = new Set(("abs acos asin atan atan2 ceil cos cosh exp fabs floor fmod log log10 log2 pow round sin sinh sqrt tan tanh trunc "
    + "time clock rand srand exit abort system getenv remove rename signal raise read write open close pipe sleep index link select stat div y0 y1 j0 j1").split(" "));

// `"n = " + n` is the common slip, and clang's error for it is about a generated overload
function checkStringPlusNumber(left: DTypes.Type, op: string, right: DTypes.Type) {
    const isStr = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type === DTypes.Primitive.String;
    const isNum = (t: DTypes.Type) => DTypes.isInteger(t) || DTypes.isFloat(t);
    if (op === '+' && ((isStr(left) && isNum(right)) || (isNum(left) && isStr(right)))) {
        throw new DSError(`Operator '+' cannot be used with '${StringifyType(left)}' and '${StringifyType(right)}': write "\${x}" inside the string, or use toString()`);
    }
}

// clang's error for these names the generated operator==, so say it in Bud terms
function checkComparable(left: DTypes.Type, op: string) {
    if ((op === '==' || op === '!=') && !DTypes.isFunction(left) && holdsFunction(left)) throw new DSError(`'${StringifyType(left)}' holds a function, which cannot be compared, so '${op}' cannot be used on it`);
}

// whether an AST node under `root` matches. Types in the tree can refer to themselves (a class's methods name
// the class), so each object is visited once
function containsNode(root: unknown, match: (node: any) => boolean, seen = new Set<object>()): boolean {
    if (!root || typeof root !== 'object' || seen.has(root)) return false;
    seen.add(root);
    if (match(root)) return true;
    return Object.values(root).some(v => containsNode(v, match, seen));
}

// the nearest class every one of `types` is or extends, if they are all objects of one family
function sharedParent(types: DTypes.Type[]): DTypes.Type | undefined {
    if (!types.every(t => DTypes.isUserClass(t))) return undefined;
    for (let c: DTypes.Class | undefined = (types[0] as any).type; c; c = c.parent) {
        const candidate: DTypes.Type = { kind: "class", type: c };
        if (types.every(t => CompareTypes(t, candidate))) return candidate;
    }
}

// == on a struct or list compares every field and item, and functions have no ==
function holdsFunction(t: DTypes.Type, seen = new Set<string>()): boolean {
    if (DTypes.isFunction(t)) return true;
    if (DTypes.isList(t)) return holdsFunction(t.type.itemType, seen);
    if (DTypes.isOptional(t)) return holdsFunction(t.typeArgs![0], seen);
    if (!DTypes.isStruct(t) || seen.has(t.type.name)) return false;
    seen.add(t.type.name);
    return Object.values(t.type.properties).some(p => holdsFunction(p, seen));
}

// A function with untyped parameters: its body is checked and emitted once per combination of argument types
type Template = {
    node: ast.FunctionDef;
    params: DTypes.TypedValue[];
    scope: Scope; // the globals visible where it is defined
    file: string;
    lines: ProcessedLine[];
    instances: Map<string, DTypes.Function>;
    open: DTypes.Function[]; // instances being compiled
};

// bounds a function that calls itself with an ever deeper type, `f([x])`
const MAX_INSTANCES = 64;

// numbers convert between each other in C++, everything else must match the item type
// a shared list or struct stored in another one would be copied, so later changes to the shared value are not seen there
function rejectSharedCopied(type: DTypes.Type, where: string) {
    if (type.wrapType === "shared" && isNested(type)) throw new DSError(`A shared ${StringifyType({ ...type, wrapType: undefined })} cannot be ${where}: it would be copied and not see later changes. Share the container instead, or write copy(x) if a copy is meant`);
}

// list methods whose callback may take the item's index
const INDEXED_CALLBACKS = ["map", "filter", "forEach", "find", "findIndex", "some", "every"];

function checkItem(item: DTypes.Type, value: DTypes.Type, method: string) {
    if (DTypes.isAny(value) || value.pureCppClass) return;
    const isNumber = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type !== DTypes.Primitive.String;
    if ((isNumber(item) && isNumber(value)) || CompareTypes(value, item)) return;
    throw new DSError(`'${method}' expects the list's item type '${StringifyType(item)}', got '${StringifyType(value)}'${DTypes.isOptional(value) ? ", unwrap it first with `if (let v = x):` or x!" : ""}`);
}

function alwaysReturns(body: ast.Statement[]): boolean {
    return body.some((s: any) => {
        if (s.type === 'ReturnStatement') return true;
        if (s.type === 'IfStatement') return !!s.elseBranch && [s.thenBranch, s.elseBranch, ...s.elifBranches.map((e: any) => e.body)].every(alwaysReturns);
        if (s.type === 'TryStatement') return alwaysReturns(s.body) && alwaysReturns(s.handler);
        if (s.type === 'WhileStatement') return s.condition.type === 'BooleanLiteral' && s.condition.value && !containsNode(s.body, n => n.type === 'BreakStatement');
        // `cpp("return ...")` returns in a way only C++ sees
        return s.type === 'ExpressionStatement' && s.expression.type === 'FunctionCall' && s.expression.name === 'cpp';
    });
}

// A value function that can reach its end: warn, and fail loudly there instead of returning garbage
function fallThrough(func: DTypes.Function, node: ast.FunctionDef): string {
    if (DTypes.toCpp(func.returnType) === "void" || alwaysReturns(node.body)) return "";
    session.lineNumberStack.setActive(node.line!);
    DSWarn(`'${node.name}' returns '${StringifyType(func.returnType)}' but can reach its end without a 'return'`);
    return `throw std::runtime_error(${JSON.stringify(`'${node.name}' ended without returning a value`)});\n`;
}

export class Walker {
    private scope: Scope = new Scope();
    globalCode = '';
    executableCode = '';
    includeCode = '';
    // one C++ namespace per imported module, dependencies first
    moduleCode = '';
    // the module's C++ namespace, empty for the main file
    namespace = '';
    localIncludes: { src: string; basename: string }[] = [];
    // compiler flags from cppFlags(), and programs from cppFlagsFrom() whose output is more flags (run by build.ts, only when building)
    cppFlags: string[] = [];
    // C++ of the program's own may start threads, so it locks from the start, see _goConcurrent
    usesCpp = false;
    cppFlagCommands: string[][] = [];
    exports: ExportedItem[] = [];
    sourceFile?: string;

    private narrowedNames = new Set<string>(); // C++ names of values read as a narrower type
    private forOfs = 0; // names the hidden variables of each `repeat(e of list)`

    visit(node: ast.Node | ast.Program): DTypes.TypedValue {
        if (!node) return noneValue();
        if ("line" in node && node.line) {
            session.lineNumberStack.setActive(node.line);
        }
        const outer = this.callNode;
        if (/Call$|^SpawnExpr$/.test(node.type)) this.callNode = node as ast.Expression;
        try { return this.visitNode(node); }
        finally { this.callNode = outer; }
    }

    private visitNode(node: ast.Node | ast.Program): DTypes.TypedValue {

        switch (node.type) {
            case 'Program': return this.visitProgram(node);
            case 'FunctionDef': return this.visitFunctionDef(node);
            case 'Declaration': return this.checkedStep(() => this.visitDeclaration(node));
            case 'ReturnStatement': return this.visitReturnStatement(node);
            case 'TypeDef': return this.visitTypeDef(node);
            case 'ClassDef': return this.visitClassDef(node);
            case 'WhileStatement': return this.visitWhileStatement(node);
            case 'LockStatement': return this.visitLockStatement(node);
            case 'RepeatStatement': return this.visitRepeatStatement(node);
            case 'ForOfStatement': return this.visitForOfStatement(node);
            case 'IfStatement': return this.visitIfStatement(node);
            case 'TryStatement': return this.visitTryStatement(node);
            case 'BreakStatement': return TypeString(NONE, "break;\n");
            case 'ContinueStatement': return TypeString(NONE, "continue;\n");
            case 'ExpressionStatement': return this.checkedStep(() => Generator.Statements.expressionStatement(this.visitStatement(node.expression)));
            case 'Identifier': return this.visitIdentifier(node);
            case 'IntegerLiteral': return Generator.Expressions.integerLiteral(node.value);
            case 'StringLiteral': return Generator.Expressions.stringLiteral(node.value);
            case 'FloatLiteral': return Generator.Expressions.floatLiteral(node.value);
            case 'BooleanLiteral': return { name: node.value.toString(), type: DTypes.resolve("Bool") };
            case 'MethodCall': return this.visitMethodCall(node);
            case 'OptionalCall': return this.visitOptionalCall(node);
            case 'FunctionCall': return this.visitFunctionCall(node);
            case 'ExprCall': return this.visitExprCall(node);
            case 'FieldAccess': return this.visitFieldAccess(node);
            case 'LambdaExpr': return this.visitLambdaExpr(node);
            case 'BinaryOp': return this.visitBinaryOp(node);
            case 'SpawnExpr': return this.visitSpawnExpr(node);
            case 'AwaitExpr': return isThreadField(node.expression, 'children')
                ? TypeString(NONE, "Daisy::Threads::awaitChildren()")
                : Generator.Expressions.await_(this.visit(node.expression));
            case 'TernaryExpr': return this.visitTernaryExpr(node);
            case 'NotExpr': {
                const expr = this.visit(node.expression);
                if (DTypes.isOptional(expr.type)) throw new DSError(`Operator '!' cannot be used on '${StringifyType(expr.type)}', check that it is empty with !x?`);
                return TypeString(DTypes.resolve("Bool"), `!${Unwrap(expr)}`);
            }
            case 'VoidExpr': return TypeString(NONE, `(void)(${Unwrap(this.visit(node.expression))})`);
            case 'NegExpr': {
                const expr = Plain(this.visit(node.expression));
                return TypeString(expr.type, `-(${Unwrap(expr)})`); // `- -x` must not become `--x`
            }
            case 'NoneExpr': return noneValue();
            case 'IsExpr': return this.visitIsExpr(node);
            case 'AssignmentExpr': return this.visitAssignmentExpr(node);
            case 'NamedArg': throw new DSError(`'${sourceName(node.name)}:' names an argument, and only goes in a call`);
            case 'ListLiteral': return this.visitListLiteral(node);
            case 'GenList': return this.visitGenList(node);
            case 'IndexAccess': return this.visitIndexAccess(node);
            case 'StructLiteral': return this.visitStructLiteral(node);
            case 'InterpolatedString': return this.visitInterpolatedString(node);
            case 'GroupExpr': {
                const expr = this.visit(node.expression);
                return { ...expr, name: `(${expr.name})` };
            }
            case 'TypeRef': return { name: '', type: DTypes.resolve(node.name) };
            case 'ImportStatement': return this.visitImportStatement(node);
            case 'ExportDeclaration': return this.visitExportDeclaration(node);
            case 'DeclareStatement': return this.visitDeclareStatement(node);
        }
    }

    // an expression as its own statement. A spawn there throws its handle away, so it reports its own error
    private visitStatement(node: ast.Expression): DTypes.TypedValue {
        const value = this.visit(node);
        const spawned = node.type === 'VoidExpr' ? node.expression : node;
        if (spawned.type !== 'SpawnExpr') return value;
        if (spawned.expression.type === 'Identifier') throw new DSError(`'spawn ${sourceName(spawned.expression.name)}' only makes a function that spawns it, write 'spawn ${sourceName(spawned.expression.name)}()' to start it`);
        const where = JSON.stringify(`${path.basename(session.inputFileStack.getActive())}:${session.lineNumberStack.getActive()}`);
        return { ...value, name: value.name.replace("Daisy::Threads::spawn(", () => `Daisy::Threads::spawnUnheld(${where}, `) };
    }

    visitProgram(node: ast.Program): DTypes.TypedValue {
        this.globalCode = '';
        this.executableCode = '';
        this.includeCode = '';
        this.moduleCode = '';
        this.scope = new Scope();
        // the type registry is shared: a module's types are namespaced, so only the main file clears it
        if (!this.namespace) DTypes.reset();
        for (const stmt of node.statements) {
            const mark = this.globalCode.length;
            const result = this.visit(stmt);
            // template instances requested by this statement must be declared before it
            if (session.instances.length) {
                // shortcut: so an instance cannot take a class that is still being declared, forward declare it if needed
                const instances = session.instances.splice(0).map(x => inNamespace(x.code, x.namespace, this.namespace)).join("");
                this.globalCode = this.globalCode.slice(0, mark) + instances + this.globalCode.slice(mark);
            }
            if (result.isGlobal) {
                this.globalCode += result.name;
            } else {
                this.executableCode += result.name;
            }
        }
        for (const w of this.topLevelSteps) {
            if (this.writtenInFunctions.has(w.cname)) this.atLine(w.line, () => DSWarn(w.message));
        }
        for (const c of this.endChecks) {
            const failure = c.failure();
            if (failure) this.atLine(c.line, () => { throw new DSError(failure); });
        }
        return noneValue();
    }

    private atLine(line: number, fn: () => void) {
        session.lineNumberStack.enter(line);
        try { fn(); } finally { session.lineNumberStack.exit(); }
    }

    visitFunctionDef(node: ast.FunctionDef): DTypes.TypedValue {
        checkNotMain(node.name);
        if (this.scope.inGlobalScope() && this.importedNames.has(node.name)) throw new DSError(`'${node.name}' is imported from another module, rename one of them`);
        if (node.params.some(p => !p.type)) return this.declareTemplate(node);
        if (!this.scope.inGlobalScope()) throw new DSError(`'def ${node.name}' cannot be nested inside a function or block, move it to the top level or use a lambda`);
        // a top level function is a C++ global, where a libc function of the same name makes every mention ambiguous
        const name = !this.namespace && LIBC_NAMES.has(node.name) ? node.name + KEYWORD_SUFFIX : node.name;
        const funcinfo: DTypes.Function = { def: this.graphFunction(node), name, params: this.functionParams(node), returnType: node.returnType, escaping: new Set(), changed: new Map(), leaks: new Set(), stores: new Set() };
        const prior = this.userFunction(node.name);
        if (prior) {
            if (prior.instantiate) throw new DSError(`'${node.name}' has untyped parameters, so it cannot be overloaded`);
            const others = prior.overloads ?? [prior];
            rejectSameParams(funcinfo, others, node.name);
            funcinfo.cpp = `${name}_Daisy${++session.renamed}`;
            funcinfo.overloads = [...others, funcinfo];
        }
        return TypeString(node.returnType, this.functionCode(funcinfo, node, Generator.Functions.create(funcinfo)), true);
    }

    // a `def` already made under this name, not a builtin, a C++ function or a class
    private userFunction(name: string): DTypes.Function | undefined {
        const found = this.scope.function_findType(name);
        return found && DTypes.isFunction(found) && found.type.def && !found.type.cname ? found.type : undefined;
    }

    private declareTemplate(node: ast.FunctionDef): DTypes.TypedValue {
        if (!this.scope.inGlobalScope()) throw new DSError(`'${node.name}' has untyped parameters, so it must be declared at the top level`);
        if (this.userFunction(node.name)) throw new DSError(`'${node.name}' is already declared, a function with untyped parameters cannot overload it`);
        const func: DTypes.Function = { def: this.graphFunction(node), name: node.name, params: this.functionParams(node, true), returnType: node.returnType, escaping: new Set(), changed: new Map(), leaks: new Set(), stores: new Set() };
        this.scope.function_mark(node.name, func);
        const template: Template = {
            node, params: func.params, scope: this.scope.snapshot(),
            file: session.inputFileStack.getActive(), lines: activeSourceCode,
            instances: new Map(), open: [],
        };
        func.instantiate = args => this.instantiate(template, args);
        return noneValue();
    }

    private instantiate(template: Template, args: DTypes.TypedValue[]): DTypes.Function {
        const { node, instances, open } = template;
        const params = template.params.map((p, i) => node.params[i].type ? p : { name: p.name, type: argumentType(args[i].type, p.name, node.name) });
        const key = params.map(p => DTypes.toCpp(p.type) + sharedShape(p.type)).join(", ");
        const signature = `${node.name}(${params.map(p => StringifyType(p.type)).join(", ")})`;

        const found = instances.get(key);
        if (found) {
            if (open.includes(found)) {
                if (found !== open.at(-1)) throw new DSError(`Mutual recursion between instances of '${node.name}' is not supported`);
                if (found.inferReturn === "pending") throw new DSError(`'${signature}' calls itself before its return type is known, declare it with '-> Type' or return a non-recursive value first`);
            }
            return found;
        }
        if (instances.size >= MAX_INSTANCES) throw new DSError(`'${node.name}' has more than ${MAX_INSTANCES} instances, is it calling itself with a new type every time?`);

        const cname = `${node.name}_Daisy${++session.renamed}`;
        const instance: DTypes.Function = {
            name: this.namespace ? `${this.namespace}::${cname}` : cname,
            def: `${template.file}:${node.line}`, displayName: signature, params, returnType: node.returnType, escaping: new Set(), changed: new Map(), leaks: new Set(), stores: new Set(),
            inferReturn: node.inferReturn ? "pending" : undefined,
        };
        instances.set(key, instance);
        open.push(instance);

        const callLine = session.lineNumberStack.getActive();
        const caller = { scope: this.scope, currentClass: this.currentClass, checking: this.checking, lines: activeSourceCode, graph: this.graphCaller, callNode: this.callNode };
        this.callNode = undefined;
        this.graphCaller = `${template.file}:${node.line}`;
        this.scope = template.scope.snapshot();
        this.currentClass = undefined;
        this.checking = true;
        setActiveSourceCode(template.lines);
        session.inputFileStack.enter(template.file);
        session.lineNumberStack.enter(node.line!);

        let failure: unknown;
        let failureLine = 0;
        try {
            this.scope.enter(ScopeType.Function, instance);
            params.forEach(p => this.scope.variable_mark(p));
            const body = node.body.map(stmt => this.visit(stmt).name).join("");
            const code = Generator.Functions.create({ ...instance, name: cname }) + body + fallThrough(instance, node) + Generator.Functions.end();
            session.instances.push({ namespace: this.namespace, code });
        } catch (err) {
            failure = err;
            failureLine = session.lineNumberStack.getActive();
        }

        session.inputFileStack.exit();
        session.lineNumberStack.exit();
        setActiveSourceCode(caller.lines);
        this.scope = caller.scope;
        this.currentClass = caller.currentClass;
        this.checking = caller.checking;
        this.graphCaller = caller.graph;
        this.callNode = caller.callNode;
        open.pop();

        if (failure instanceof DSError && !open.length) {
            throw new DSError(`Cannot call '${signature}' on line ${callLine}: ${failure.raw} (in '${node.name}', line ${failureLine})`);
        }
        if (failure) throw failure;
        return instance;
    }

    // set while a template instance is compiled
    private checking = false;
    // names the C++ holders of `if (let n = x):`
    private optionalCount = 0;

    // Read-then-write across statements of a shared value (see checkedStep). Per function body:
    // every variable read, in order; the shared values each local's value came from; the shared values read
    // by the conditions of the enclosing if/while; and the values held by an enclosing `lock(x):`
    private reads: { cname: string; shared?: Source }[] = [];
    private writes: { cname: string; name: string; lockFree: boolean }[] = [];
    private taint = new Map<string, Map<string, Source>>();
    private guards: Map<string, Source>[] = [];
    private locked = new Set<string>();
    private lockCount = 0;
    private warnedSteps = new Set<string>();
    // shared values written inside a function or lambda. Top level code runs only on the main thread, so a global
    // no function writes has one writer: its read-then-write steps cannot race, and their warnings are dropped at the end
    // shortcut: an importing module writing an exported shared global is not seen
    private writtenInFunctions = new Set<string>();
    private topLevelSteps: { cname: string; line: number; message: string }[] = [];

    private inFunction(): boolean {
        return !!(this.scope.findParentScope(ScopeType.Function) || this.scope.findParentScope(ScopeType.Lambda));
    }

    // locals in the order they got a value, and per open loop the shared writes that use one from before the pass
    private taintLog: string[] = [];
    private loops: { start: number; uses: { local: string; cname: string; line: number; report: (read: Source) => void }[] }[] = [];

    private setTaint(cname: string, flow: Map<string, Source>) {
        this.taint.set(cname, flow);
        this.taintLog.push(cname);
    }

    // a loop body: what it reads from a shared value into a local can be written back in the next pass
    private looping<T>(body: () => T): T {
        const loop: Walker['loops'][number] = { start: this.taintLog.length, uses: [] };
        this.loops.push(loop);
        try { return body(); }
        finally {
            this.loops.pop();
            const changed = new Set(this.taintLog.slice(loop.start));
            for (const use of loop.uses) {
                const read = changed.has(use.local) ? this.taint.get(use.local)?.get(use.cname) : undefined;
                if (read && !this.warnedSteps.has(`${use.cname}:${use.line}`)) {
                    this.warnedSteps.add(`${use.cname}:${use.line}`);
                    this.atLine(use.line, () => use.report(read));
                }
            }
        }
    }

    private flowState() {
        return { reads: this.reads, writes: this.writes, taint: this.taint, guards: this.guards, locked: this.locked, loops: this.loops };
    }
    private setFlowState(state: ReturnType<Walker['flowState']>) {
        ({ reads: this.reads, writes: this.writes, taint: this.taint, guards: this.guards, locked: this.locked, loops: this.loops } = state);
    }
    private freshFlow(keepLocks = false) {
        this.setFlowState({ reads: [], writes: [], taint: new Map(), guards: [], locked: keepLocks ? this.locked : new Set(), loops: [] });
    }

    private noteRead(cname: string, name: string, type: DTypes.Type) {
        this.reads.push({ cname, shared: type.wrapType === "shared" ? { name, line: session.lineNumberStack.getActive() } : undefined });
    }

    // the shared values the reads since `start` came from: through locals, and with `direct` also read themselves
    private flow(start: number, direct: boolean): Map<string, Source> {
        const out = new Map<string, Source>();
        for (const r of this.reads.slice(start)) {
            const from = r.shared ? (direct ? [[r.cname, r.shared] as const] : []) : this.taint.get(r.cname) ?? [];
            for (const [k, v] of from) if (!out.has(k)) out.set(k, v);
        }
        return out;
    }

    // A statement that changes a shared value using what an earlier statement read from it, through a local or
    // an if/while condition: another thread can change the value in between. A read in the statement itself is fine,
    // `x = f(x)` is one locked update.
    // shortcut: follows locals and conditions only, not values passed through functions or fields
    private checkedStep(visit: () => DTypes.TypedValue): DTypes.TypedValue {
        const reads = this.reads.length, writes = this.writes.length, assigned = this.taintLog.length;
        const result = visit();
        const sources = this.flow(reads, false);
        for (const g of this.guards) for (const [k, v] of g) if (!sources.has(k)) sources.set(k, v);
        const used = this.reads.slice(reads).filter(r => !r.shared).map(r => r.cname);
        for (const w of this.writes.slice(writes)) {
            const read = sources.get(w.cname);
            const line = session.lineNumberStack.getActive();
            if (this.locked.has(w.cname)) continue;
            const inFunction = this.inFunction();
            const fix = w.lockFree ? "" : `, or put both in 'lock(${w.name}):'`;
            const report = (read: Source) => {
                const where = read.line < line ? "" : " in an earlier pass of the loop";
                const message = `'${w.name}' is read on line ${read.line}${where} and changed here in a separate step: another thread can change it in between. Write it as one statement${fix}`;
                if (inFunction) DSWarn(message);
                else this.topLevelSteps.push({ cname: w.cname, line, message });
            };
            if (!read) {
                // a local with no value from this pass yet may hold what a later line read in the pass before
                for (const loop of this.loops) {
                    const given = new Set(this.taintLog.slice(loop.start, assigned));
                    for (const local of used) if (!given.has(local)) loop.uses.push({ local, cname: w.cname, line, report });
                }
            }
            else if (!this.warnedSteps.has(`${w.cname}:${line}`)) {
                this.warnedSteps.add(`${w.cname}:${line}`);
                report(read);
            }
        }
        return result;
    }

    // `lock(x):` holds x's lock until the block ends, also through return, break and errors
    // shortcut: no lock ordering check, two threads taking two locks in opposite orders deadlock
    visitLockStatement(node: ast.LockStatement): DTypes.TypedValue {
        const target = node.target.type === 'GroupExpr' ? node.target.expression : node.target;
        const value = this.visit(target);
        // a shared object: its own lock, the one each method call takes, held across several of them
        const object = DTypes.isUserClass(value.type) && !!value.type.sharedObject;
        if (target.type !== 'Identifier' || (value.type.wrapType !== "shared" && !object)) {
            throw new DSError(`'lock(...)' needs a shared variable, field or object, got '${StringifyType(value.type)}'`);
        }
        if (!object && isLockFree(value.type)) {
            throw new DSError(`'${target.name}' is a shared ${StringifyType({ ...value.type, wrapType: undefined })}, which has no lock: write the update as one statement, like '${target.name} = ${target.name} + 1'`);
        }
        const outer = this.locked;
        if (!object) this.locked = new Set([...outer, value.name]);
        this.scope.enter(ScopeType.If);
        const body = node.body.map(stmt => this.visit(stmt).name).join("");
        this.scope.exit();
        this.locked = outer;
        const take = object ? `Daisy::_ObjectGuard __lock${this.lockCount++}(${value.name}->_daisyLock);` : `auto __lock${this.lockCount++} = ${value.name}->lock();`;
        return TypeString(NONE, `{\n${take}\n${body}}\n`);
    }

    // runs body with the shared values a condition read (a flow, see flow()) counted as read
    private guarded<T>(read: Map<string, Source>, body: () => T): T {
        this.guards.push(read);
        try { return body(); }
        finally { this.guards.pop(); }
    }

    // the types of unsafe parameters: they are the caller's variable, so they cannot be reassigned
    private unsafeParams = new WeakSet<DTypes.Type>();

    private lastReturned?: DTypes.Type;
    // set while the callbacks of a list method are visited, see visitMethodCall
    private items?: { view?: boolean, root?: "field" | number, from: Origin, last: boolean };

    // rules about what a method changes, checked at the end: every method and subclass is known by then
    private endChecks: { line: number, failure: () => string | false }[] = [];

    // Only a shared object's methods, under its lock, may touch what its plain fields hold. So those objects
    // must not get out of the object's reach: returned, kept by a global or a caller, or given to a thread
    private marks = new WeakMap<DTypes.Type, Origin>(); // locals and lambda parameters
    private lambdaOrigins = new WeakMap<ast.Node, Origin>();
    private publicCalls = new WeakSet<ast.Node>(); // their result is no field of the object called

    // `every`: all that the expression touches, as a lambda keeps, not only what its value can be
    private origins(node: unknown, found: Origin = new Set(), every = false): Origin {
        if (Array.isArray(node)) node.forEach(n => this.origins(n, found, every));
        // `kind`: a DTypes.Type on the node, which may refer to itself
        if (!node || typeof node !== "object" || Array.isArray(node) || "kind" in node) return found;
        const e = node as ast.Expression;
        const self = (o: ast.Expression) => o.type === 'Identifier' && o.name === cppName("this") && !this.scope.variable_exists(o.name);
        const add = (from?: Origin) => from && addOrigin(found, from);
        switch (e.type) {
            case 'Identifier': {
                if (!this.scope.variable_exists(e.name)) break;
                const type = this.scope.variable_find(e.name, e.self);
                if (!this.scope.variable_isField(e.name, e.self) && reachesObject(type)) (found.locals ??= new Set()).add(type);
                if (this.marks.has(type)) add(this.marks.get(type));
                else if (this.scope.variable_isField(e.name, e.self)) this.fieldOrigin(e.name, type, found);
                else if (!e.self && reachesObject(type)) {
                    const index = this.scope.findParentScope(ScopeType.Function)?.info?.params.findIndex((p: DTypes.TypedValue) => p.name === e.name) ?? -1;
                    if (index >= 0) found.add(index);
                }
                break;
            }
            case 'FieldAccess':
                if (self(e.object)) this.fieldOrigin(e.field, this.scope.variable_find(e.field, true), found);
                else this.origins(e.object, found, every);
                break;
            case 'IndexAccess': this.origins(e.object, found, every); break;
            case 'TernaryExpr': this.origins(e.then, found, every); this.origins(e.otherwise, found, every); break;
            case 'LambdaExpr': add(this.lambdaOrigins.get(e)); break;
            case 'SpawnExpr': break;
            case 'FunctionCall':
                if (e.name === "copy") break;
                this.origins(e.args, found, every);
                // only a private method can return one of the fields
                if (e.name.startsWith("__") && this.isOwnMethod(e.name)) this.privateOrigin(e.name, found);
                break;
            case 'MethodCall':
                this.origins(e.args, found, every);
                if (this.publicCalls.has(e) && !every) break;
                if (e.method.startsWith("__") && self(e.object)) this.privateOrigin(e.method, found);
                else this.origins(e.object, found, every);
                break;
            default: Object.values(e).forEach(v => this.origins(v, found, every));
        }
        return found;
    }

    private fieldOrigin(name: string, type: DTypes.Type, found: Origin) {
        // a const field's object never changes, a local class never leaves its thread
        if (this.currentClass && !this.currentClass.local && !type.const && type.wrapType !== "shared" && (unsharedObject(type) || heldObject(type))) found.add(name);
    }

    private privateOrigin(method: string, found: Origin) {
        if (this.currentClass && !this.currentClass.local) found.add(`${method}()`);
    }

    // why a value of `type` from `found` must not get out. A parameter is marked, and its callers are checked
    private leakFailure(found: Origin, type: DTypes.Type, how: string, fn: DTypes.Function | undefined): string | false {
        if (!found.size || !reachesObject(type)) return false;
        for (const from of found) {
            if (typeof from === "number") fn?.leaks?.add(from);
            else return `'${sourceName(from)}' holds an object that only this object's methods may use: ${how} would let another thread use it without the lock. Declare the field 'shared'`;
        }
        return false;
    }

    private leaves(node: unknown, type: DTypes.Type, how: string, found = this.origins(node)) {
        const fn: DTypes.Function | undefined = this.scope.findParentScope(ScopeType.Function)?.info;
        const failure = this.leakFailure(found, type, how, fn);
        if (failure) throw new DSError(failure);
        // again at the end, when every assignment to those locals is known
        if (found.locals) this.atEnd(() => this.leakFailure(this.fieldsIn(found.locals!), type, how, fn));
    }

    // the fields that reach any of `locals`, through other locals too
    private fieldsIn(locals: Set<DTypes.Type>): Origin {
        const fields: Origin = new Set();
        const all = new Set(locals);
        for (const local of all) { // a Set also visits what is added while looping
            const mark = this.marks.get(local);
            mark?.forEach(x => typeof x === "string" && fields.add(x));
            mark?.locals?.forEach(l => all.add(l));
        }
        return fields;
    }

    // a value from `found` is stored in `target`: fine in the object's own fields, a local then carries it
    private into(target: ast.Expression, found: Origin, type: DTypes.Type) {
        if (!reads(found) || !reachesObject(type)) return;
        const fn: DTypes.Function | undefined = this.scope.findParentScope(ScopeType.Function)?.info;
        const root = placeRoot(target);
        const self = root.type === 'Identifier' && root.name === cppName("this") && !this.scope.variable_exists(root.name);
        let name = root.type === 'Identifier' ? root.name : undefined;
        if (self) name = target.type === 'FieldAccess' ? target.field : undefined;
        if (name && this.scope.variable_exists(name)) {
            const held = this.scope.variable_find(name, self || (root as ast.Identifier).self);
            const plain = held.wrapType !== "shared" && !(DTypes.isUserClass(held) && held.sharedObject);
            if (plain && (self || this.scope.variable_isField(name, (root as ast.Identifier).self))) {
                found.forEach(from => typeof from === "number" && fn?.stores?.add(from));
                return;
            }
            const param = !!fn?.params.some(p => p.name === name);
            const global = !!this.scope.findParentScope(ScopeType.Function) && this.scope.variable_resolvesFromGlobal(name);
            if (plain && !param && !global) {
                this.marks.set(held, addOrigin(addOrigin(new Set(), this.marks.get(held) ?? new Set()), found));
                return;
            }
        }
        this.leaves(undefined, type, "storing it there", found);
    }

    // a function value going to another thread: spawned, a spawn argument, or stored in a shared value
    private escapes(value: DTypes.TypedValue) {
        const held = heldObject(value.type);
        if (held) throw new DSError(`This function captured '${sourceName(held)}', which is neither 'const' nor 'shared', so it cannot go to another thread`);
        this.leaves(value.source, value.type, "giving it to a thread or a shared value");
        const own = this.ownParam(value);
        if (own) own.fn.escaping?.add(own.index);
    }

    // the parameter of the function being compiled that `value` is, if it can hold a function
    private ownParam(value: DTypes.TypedValue): { fn: DTypes.Function, index: number } | undefined {
        if (!holdsFunction(value.type)) return;
        const fn = this.scope.findParentScope(ScopeType.Function)?.info;
        const index = fn ? fn.params.findIndex(p => p.name === value.name) : -1;
        if (index >= 0) return { fn: fn!, index };
    }

    // `items.forEach(f)`: a `def` is checked like a call of it, what any other function value does is unknown.
    // A lambda written in place is checked as it is compiled
    private itemsPassed(node: ast.MethodCall, list: DTypes.TypedValue, args: DTypes.TypedValue[]) {
        if (!DTypes.isList(list.type)) return;
        const item = list.type.type.itemType;
        node.args.forEach((n, i) => {
            if (n.type === 'LambdaExpr' || !args[i] || !DTypes.isFunction(args[i].type)) return;
            const found = this.origins(node.object);
            const name = n.type === 'Identifier' && !this.scope.variable_exists(n.name) ? n.name : undefined;
            const def = name ? this.scope.function_findType(name) : undefined;
            const how = "passing it to a function value";
            if (!name || !def || !DTypes.isFunction(def)) return this.leaves(undefined, item, how, found);
            const fn = this.scope.findParentScope(ScopeType.Function)?.info;
            this.atEnd(() => !!def.type.leaks?.size && this.leakFailure(found, item, `passing it to '${sourceName(name)}', which keeps or shares it,`, fn));
        });
    }

    // function arguments of a call: the callee may send them on to another thread
    private passed(func: DTypes.Function, args: DTypes.TypedValue[]) {
        args.forEach((arg, i) => {
            if (!arg) return;
            const held = heldObject(arg.type);
            const own = this.ownParam(arg);
            const found = this.origins(arg.source);
            if (reads(found) && reachesObject(arg.type)) {
                const fn = this.scope.findParentScope(ScopeType.Function)?.info;
                // the callee of a function value is unknown
                if (func.isValue) this.leaves(undefined, arg.type, "passing it to a function value", found);
                else this.atEnd(() => !!func.leaks?.has(i) && this.leakFailure(found, arg.type, `passing it to '${sourceName(func.name)}', which keeps or shares it,`, fn));
            }
            if (!held && !own) return;
            this.atEnd(() => {
                if (!func.escaping?.has(i)) return false;
                if (held) return `Argument ${i + 1} of '${sourceName(func.name)}' is a function that captured '${sourceName(held)}', which is neither 'const' nor 'shared', and '${sourceName(func.name)}' sends it to another thread`;
                own!.fn.escaping?.add(own!.index);
                return false;
            });
        });
    }

    // the function being compiled, undefined at the top level. A lambda's calls count as its function's
    private graphCaller?: string;
    // the call being checked. Its line is where it starts: by the time it is resolved, the active line is its last argument's
    private callNode?: ast.Expression;
    // tells apart two calls that are otherwise the same, like two on one line
    private callIds = new WeakMap<ast.Expression, number>();
    private callCount = 0;

    private graphFunction(node: ast.FunctionDef, owner?: string): string {
        const file = session.inputFileStack.getActive(), line = node.line!;
        // the methods one `exposes` makes are all on the field's line
        const id = node.exposed ? `${file}:${line}:${node.name}` : `${file}:${line}`;
        session.functions.set(id, { file, line, name: owner ? `${sourceName(owner)}.${sourceName(node.name)}` : sourceName(node.name) });
        return id;
    }

    private graphEdge(kind: GraphEdge['kind'], to: string | undefined, name?: string, peer?: { handle?: string; channel?: string }) {
        const edge = { from: this.graphCaller, to, name: name && sourceName(name), ...peer, kind, file: session.inputFileStack.getActive(), line: this.callNode?.line ?? session.lineNumberStack.getActive() };
        const call = this.callNode;
        if (call && !this.callIds.has(call)) this.callIds.set(call, ++this.callCount);
        session.edges.set(JSON.stringify([edge, call && this.callIds.get(call)]), edge); // template instances repeat them
    }

    // turning an object into text runs its toString, though the source calls nothing
    private graphPrinted(type: DTypes.Type): void {
        if (DTypes.isList(type)) return this.graphPrinted(type.type.itemType);
        if (type.kind !== 'class' || !DTypes.isUserClass(type)) return;
        const methods = type.type.methods ?? {};
        const own = Object.hasOwn(methods, "toString") ? methods["toString"] as DTypes.Function : undefined;
        if (own?.def && !own.params.length) this.graphEdge('call', own.def);
    }

    private atEnd(failure: () => string | false) {
        this.endChecks.push({ line: session.lineNumberStack.getActive(), failure });
    }

    // the field or parameter of the function being compiled that `node` reaches an object through
    private rootOf(node?: ast.Expression): "field" | number | undefined {
        if (!node) return;
        const root = placeRoot(node);
        // what a method returns may be one of its object's fields
        // shortcut: also when it builds a new object, look at its return statements if that gets in the way
        if (root.type === 'MethodCall') return this.rootOf(root.object);
        if (root.type === 'FunctionCall') return this.isOwnMethod(root.name) ? "field" : undefined;
        if (root.type !== 'Identifier') return;
        if (root.name === cppName("this") && !this.scope.variable_exists(root.name)) return "field";
        if (!this.scope.variable_exists(root.name)) return;
        const marked = this.scope.variable_find(root.name, root.self).root;
        if (marked !== undefined) return marked;
        if (this.scope.variable_isField(root.name, root.self)) return "field";
        const index = root.self ? -1 : this.scope.findParentScope(ScopeType.Function)?.info?.params.findIndex((p: DTypes.TypedValue) => p.name === root.name) ?? -1;
        return index >= 0 ? index : undefined;
    }

    private isOwnMethod(name: string): boolean {
        let cls: DTypes.Class | undefined = this.currentClass;
        while (cls && !cls.own?.has(name)) cls = cls.parent;
        return !!cls;
    }

    // something reached through `root` is changed if `changes` says so at the end
    private changedBy(root: "field" | number | undefined, changes: (seen: Set<unknown>) => boolean) {
        if (root === "field") {
            const method = this.currentMethod();
            if (!method) return;
            const passes = (this.currentClass!.passes ??= new Map());
            passes.set(method, [...(passes.get(method) ?? []), changes]);
        } else if (root !== undefined) {
            const fn: DTypes.Function | undefined = this.scope.findParentScope(ScopeType.Function)?.info;
            fn?.changed?.set(root, [...(fn.changed.get(root) ?? []), changes]);
        }
    }

    // the objects a call is given: a const one must not be changed, and changing a field or parameter counts
    private objectArgs(func: DTypes.Function, args: DTypes.TypedValue[]) {
        args.forEach((arg, i) => {
            if (!arg || !holdsObject(arg.type) || arg.type.sharedObject) return;
            const changes = (seen: Set<unknown>) => changesParam(func, i, seen);
            if (!arg.type.const) this.changedBy(this.rootOf(arg.source as ast.Expression | undefined), changes);
        });
    }

    // the global `name` refers to, when a function or lambda reaches it
    private reachedGlobal(name: string): DTypes.Type | undefined {
        const deferred = this.scope.findParentScope(ScopeType.Function) || this.scope.findParentScope(ScopeType.Lambda);
        if (!deferred || !this.scope.variable_exists(name) || !this.scope.variable_resolvesFromGlobal(name)) return;
        return this.scope.variable_find(name);
    }

    // the method being compiled, if its body can change the object (the constructor's cannot be called)
    private currentMethod(): string | undefined {
        const name = this.currentClass && this.scope.findParentScope(ScopeType.Function)?.info?.name;
        return name === "constructor" ? undefined : name;
    }

    private isField(e: ast.Expression): boolean {
        const root = placeRoot(e);
        return root.type === 'Identifier' && this.scope.variable_exists(root.name) && this.scope.variable_isField(root.name, root.self);
    }

    // a write to a field, shared ones too
    private markChange(target: ast.Expression) {
        const method = this.currentMethod();
        if (!method || !this.isField(target)) return;
        (this.currentClass!.direct ??= new Set()).add(method);
        const root = placeRoot(target) as ast.Identifier;
        if (this.scope.variable_find(root.name, root.self).wrapType !== "shared") (this.currentClass!.plain ??= new Set()).add(method);
    }

    // the method being compiled calls `name` on this object or on one of its fields
    private markCall(cls: DTypes.Class, name: string, exact = false) {
        const method = this.currentMethod();
        if (!method) return;
        const calls = (this.currentClass!.calls ??= new Map());
        calls.set(method, [...(calls.get(method) ?? []), [cls.generic ?? cls, name, exact]]);
    }

    // `object.name(...)` on a class object, written as `node`
    private objectMethod(node: ast.Expression, object: DTypes.TypedValue, name: string): DTypes.Function {
        const method = this.classMethod(object, name);
        const cls = (object.type as Extract<DTypes.Type, { kind: "class" }>).type;
        if (this.isField(node)) this.markCall(cls, name);
        else this.changedBy(this.rootOf(node), seen => changesObject(cls, name, false, seen));
        const shown = written(object.name);
        if (object.type.const) this.atEnd(() => changesObject(cls, name) && (object.type.globalView
            ? `'${name}' changes '${shown}', a global object: a function or lambda can only do that to a shared one, declare it with 'shared'`
            : `Cannot call '${name}' on const '${shown}', it modifies the object. Declare it with 'let' to allow that`));
        const root = placeRoot(node);
        if (!object.type.const && !object.type.sharedObject && root.type === 'Identifier' && !root.self) {
            const type = this.reachedGlobal(root.name);
            if (type && !type.const && !type.unsafe) this.atEnd(() => changesObject(cls, name) && `'${name}' changes '${shown}', a global object: a function or lambda can only do that to a shared one, declare it 'shared ${root.name} = ...'`);
        }
        return method;
    }

    private warnFieldWrite(target: ast.Expression) {
        const written = target;
        target = placeRoot(target);
        this.markChange(target);
        if (written !== target) this.changedBy(this.rootOf(target), () => true);
        if (target.type === 'Identifier' && this.scope.variable_exists(target.name) && this.scope.findParentScope(ScopeType.Function)?.info?.name !== "constructor") {
            const type = this.scope.variable_find(target.name, target.self);
            if (type.wrapType === "shared") {
                const cname = this.scope.variable_cname(target.name, target.self);
                this.writes.push({ cname, name: target.name, lockFree: isLockFree(type) });
                if (this.inFunction()) this.writtenInFunctions.add(cname);
            }
        }
        // `let r = p` then `r.push()` writes p
        for (let name = target.type === 'Identifier' && !target.self ? target.name : undefined, hops = 0; name && hops < 20; name = this.aliases.get(name), hops++) {
            const type = this.reachedGlobal(name);
            if (type && (!type.const || type.rebindable) && !type.unsafe && type.wrapType !== "shared" && !type.sharedObject) {
                throw new DSError(`A function or lambda cannot change the global '${name}', declare it 'shared'`);
            }
        }
        // a write through `let r = p` changes p too
        for (let name = target.type === 'Identifier' && !target.self ? target.name : undefined; name && !this.writtenNames?.has(name); name = this.aliases.get(name)) {
            this.writtenNames?.add(name);
        }
    }


    private functionParams(node: ast.FunctionDef, template = false): DTypes.TypedValue[] {
        session.lineNumberStack.enter(node.line!);
        try { return this.paramTypes(node, template); }
        finally { session.lineNumberStack.exit(); }
    }

    private paramTypes(node: ast.FunctionDef, template: boolean): DTypes.TypedValue[] {
        return node.params.map((x, arg): DTypes.TypedValue => {
            if (!x.type) {
                if (!template) throw new DSError(`Untyped parameters are not supported in class methods yet, give '${x.name}' a type`);
                return { name: x.name, type: { kind: "any" } };
            }
            const t = x.type;
            rejectSharedLocal(t);
            if (t.unsafe) this.unsafeParams.add(t);
            // shortcut: a template body is only walked per instance, so its typed parameters keep the general warning
            if (template && isPlainParam(t)) {
                DSWarn(holdsObject(t) ? `parameter '${x.name}' is a class object, mark it 'const' to only read it or 'shared' to change it`
                    : `parameter '${x.name}' is local, meaning mutations won't be visible across spawn/call boundaries, and passing it can be slow for a large list or struct. Consider using 'shared' or 'const', or use 'unsafe' to ignore this.`);
            }
            // what a call does with the argument, as argHints says for a call (spawn copies a const one)
            const kind = t.wrapType === "shared" || t.unsafe || holdsObject(t) ? "ref" : isNested(t) ? (t.const ? "ref" : "copy") : undefined;
            if (kind) this.hint(kind, { def: node.name, arg, param: x.name });
            return { name: x.name, type: x.type, ...(x.default && { defaultValue: this.defaultValue(x.name, x.type, x.default) }) };
        });
    }

    // a C++ function per default, so names mean what they mean here and every call makes a new value
    private defaultValue(param: string, type: DTypes.Type, expr: ast.Expression): string {
        if (type.wrapType === "shared" || type.unsafe) throw new DSError(`Parameter '${param}' is the caller's variable (shared or unsafe), it cannot have a default value`);
        this.scope.enter(ScopeType.Function, { name: `default of ${param}`, params: [], returnType: type });
        const visited = this.visitExpected(expr, type);
        this.scope.exit();
        const value = Widen(visited, type);
        if (!CompareTypes(value.type, type)) throw new DSError(`The default of '${param}' is a '${StringifyType(visited.type)}', but the parameter is a '${StringifyType(type)}'`);
        rejectConst(type, visited.type, `The default of '${param}'`);
        requireShared(type, value.type, `The default of '${param}'`);
        const name = `__default_Daisy${++session.renamed}`;
        this.globalCode += `export inline auto ${name}() { return ${Plain(Detach(value)).name}; }\n`;
        return `${this.namespace ? `${this.namespace}::` : ""}${name}()`;
    }

    // names written in the function being walked (see warnFieldWrite), to tell which plain parameters it changes
    private writtenNames?: Set<string>;
    // `let r = p` and `r = p[0]` in that function: r refers to p's data, so writing r writes p
    // shortcut: by name, a shadowing declaration in an inner block is not told apart
    private aliases = new Map<string, string>();

    // Inside a thread `let b = x` and `b = x` refer to x's list or struct. They copy where a reference would get
    // around a keyword or reach another thread: const values (the generator copies shared ones),
    // and plain fields of a class that is not local, read or written
    private assigned(source: ast.Expression, value: DTypes.TypedValue, name?: string, target?: ast.Expression): DTypes.TypedValue {
        if (!isNested(value.type)) return value;
        // a new local name for a global stays a read only view of it, everywhere else it is copied
        if (value.type.globalView && name && !target) return value;
        if (value.type.const) return Isolate(value);
        if (!isPlace(source)) return value;
        if (this.inObjectField(source) || (target && this.inObjectField(target))) return Isolate(value);
        const root = placeRoot(source);
        if (name && root.type === 'Identifier' && !root.self) this.aliases.set(name, root.name);
        return value;
    }

    // inside a plain field of an object other threads can reach
    private inObjectField(place: ast.Expression): boolean {
        const root = placeRoot(place);
        if (root.type !== 'Identifier' || !this.currentClass || this.currentClass.local) return false;
        if (!this.scope.variable_isField(root.name, root.self)) return false;
        return this.scope.variable_find(root.name, root.self).wrapType !== "shared";
    }

    // a plain list or struct parameter is a full copy on every call
    private rejectPlainParams(funcinfo: DTypes.Function, node: ast.FunctionDef) {
        session.lineNumberStack.enter(node.line!);
        for (const p of funcinfo.params) {
            if (!isPlainParam(p.type)) continue;
            if (holdsObject(p.type)) throw new DSError(`parameter '${p.name}' is a class object, mark it 'const' to only read it or 'shared' to change it`);
            throw new DSError(this.writtenNames!.has(p.name)
                ? `parameter '${p.name}' is a copy, so the caller will not see its changes. Use 'shared' to change the caller's value, or make it 'const' and copy it with 'let ${p.name}Copy = copy(${p.name})'`
                : `parameter '${p.name}' is never changed, mark it 'const' to avoid copying it on every call`);
        }
        session.lineNumberStack.exit();
    }

    private functionCode(funcinfo: DTypes.Function, node: ast.FunctionDef, header: string): string {
        const caller = this.graphCaller;
        this.graphCaller = funcinfo.def;
        this.scope.function_mark(node.name, funcinfo, true);

        const outerWrites = this.writtenNames, outerAliases = this.aliases, outerFlow = this.flowState();
        this.writtenNames = new Set();
        this.aliases = new Map();
        this.freshFlow();
        let code = header;
        for (const stmt of node.body) {
            code += this.visit(stmt).name;
        }
        code += fallThrough(funcinfo, node) + Generator.Functions.end();
        this.rejectPlainParams(funcinfo, node);
        this.writtenNames = outerWrites;
        this.aliases = outerAliases;
        this.setFlowState(outerFlow);

        this.scope.exit();
        this.graphCaller = caller;
        return code;
    }

    visitClassDef(node: ast.ClassDef): DTypes.TypedValue {
        if (!this.scope.inGlobalScope()) throw new DSError(`Class '${node.name}' must be declared at the top level`);
        checkNotMain(node.name);
        const cls = (node.classType as Extract<DTypes.Type, { kind: "class" }>).type;
        DTypes.declare(cls.name, node.classType);

        const parent = cls.parent;
        cls.own = new Set(node.methods.map(m => m.name));
        if (parent) (parent.children ??= []).push(cls);
        // shared_from_this gives the root class, a child's own methods need it as itself
        const receiver = parent ? `std::static_pointer_cast<${cls.name}>(this->shared_from_this())` : "this->shared_from_this()";
        const signatures = node.methods.map((method): DTypes.Function => ({
            def: this.graphFunction(method, node.name), name: method.name, params: this.functionParams(method), returnType: method.returnType, receiver, escaping: new Set(), changed: new Map(), leaks: new Set(), stores: new Set(), ...(cls.local && { local: true })
        }));
        const ctors = signatures.filter(x => x.name === "constructor");
        ctors.forEach((c, i) => {
            if (DTypes.toCpp(c.returnType) !== "void") throw new DSError(`The constructor of '${node.name}' cannot declare a return type`);
            if (!i) return;
            rejectSameParams(c, ctors.slice(0, i), `${node.name}' constructor '`);
            c.cpp = `constructor_Daisy${++session.renamed}`;
        });
        const ownCtor: DTypes.Function | undefined = ctors.length > 1 ? { ...ctors[0], overloads: ctors } : ctors[0];
        // without its own constructor a child is built with its parent's
        // `methods.constructor` alone would find Object's
        const parentCtor = parent && Object.hasOwn(parent.methods, "constructor") ? parent.methods["constructor"] as DTypes.Function : undefined;
        const ctor = ownCtor ?? parentCtor;

        // `Name(...)` constructs an object, also from inside the class itself. Generic classes go through findFunction
        if (!cls.typeParams) this.scope.function_mark(node.name, constructorCall(ctor, node.name, cls.name, node.classType, c => c.params));
        this.currentClass = cls;
        this.constructorConsts = new Set();
        this.scope.enter(ScopeType.Class);
        const classScope = this.scope.findParentScope(ScopeType.Class)!;
        if (parent) {
            Object.assign(classScope.variables, parent.fieldScope!.variables);
            if (parent.fieldScope!.cnames) classScope.cnames = new Map(parent.fieldScope!.cnames);
            for (const [name, method] of Object.entries(parent.methods)) {
                if (name === "constructor") continue;
                cls.methods[name] = { ...method, receiver };
                this.scope.function_mark(name, cls.methods[name]);
            }
            // `super(...)` runs the parent's constructor
            if (parentCtor) {
                const asSuper = (c: DTypes.Function): DTypes.Function => ({ ...c, name: `${parent.name}::constructor`, cpp: c.cpp && `${parent.name}::${c.cpp}`, receiver: "this", displayName: "super", overloads: undefined });
                this.scope.function_mark("super", { ...asSuper(parentCtor), overloads: parentCtor.overloads?.map(asSuper) });
            }
        }

        let members = "";
        // fields come first: their initializers cannot call methods, the object does not exist yet
        for (const field of node.fields) {
            members += this.visitField(field);
            if (parent && Object.hasOwn(parent.methods, field.name)) throw new DSError(`'${field.name}' is already declared in class '${sourceName(parent.name)}'`);
        }

        const used = new Set<string>([node.name, ...Object.keys(classScope.variables)]);
        for (const sig of signatures) {
            if (used.has(sig.name) && !(sig.name === "constructor" && ctors.includes(sig))) throw new DSError(`'${sig.name}' is already declared in class '${node.name}'`);
            used.add(sig.name);
            const overridden = sig.name !== "constructor" && parent && Object.hasOwn(parent.methods, sig.name) ? parent.methods[sig.name] : undefined;
            if (overridden && StringifyType({ kind: "function", type: overridden }) !== StringifyType({ kind: "function", type: sig })) {
                throw new DSError(`'${sig.name}' in class '${node.name}' must take and return the same types as in '${sourceName(parent!.name)}'`);
            }
            // a call through the parent is checked against the parent's parameters only
            if (overridden && overridden.params.some((p, i) => access(p.type) !== access(sig.params[i].type))) {
                throw new DSError(`'${sig.name}' in class '${node.name}' must mark its parameters 'const', 'shared' or 'unsafe' as '${sourceName(parent!.name)}' does`);
            }
            cls.methods[sig.name] = sig.name === "constructor" ? ownCtor! : sig;
            this.scope.function_mark(sig.name, cls.methods[sig.name] as DTypes.Function);
        }
        const ctorBodies = node.methods.filter(m => m.name === "constructor").map(m => m.body);
        for (const name of this.constructorConsts) {
            if (!ctorBodies.length || !ctorBodies.every(body => containsNode(body, n => n.type === 'AssignmentExpr' && n.target?.type === 'Identifier' && n.target.name === name))) {
                throw new DSError(`const field '${name}' has no value, give it one or set it in the constructor`);
            }
        }
        if (parentCtor && !ctorBodies.every(body => containsNode(body, n => n.type === 'FunctionCall' && n.name === 'super'))) {
            throw new DSError(`The constructor of '${node.name}' must call super(...), the constructor of '${sourceName(parent!.name)}'`);
        }
        node.methods.forEach((method, i) => {
            members += this.functionCode(signatures[i], method, Generator.Functions.method(signatures[i], (!!parent || !!cls.hasChildren) && method.name !== "constructor"));
        });

        cls.fieldScope = { variables: { ...classScope.variables }, cnames: classScope.cnames };
        this.scope.exit();
        this.currentClass = undefined;
        // the C++ names of the fields, a parent's first
        cls.fields = [...(parent?.fields ?? []), ...node.fields.map(f => cls.fieldScope!.cnames?.get(f.name) ?? f.name)];
        const own = Object.hasOwn(cls.methods, "toString") ? cls.methods["toString"] as DTypes.Function : undefined;
        const toString = !!own && !own.params.length && DTypes.toCpp(own.returnType) !== "void";
        return TypeString(NONE, Generator.Types.createClass(node.name, members, cls.fields, toString, ctor, cls.typeParams, parent?.name), true);
    }

    // A field is declared like a local, but a C++ member needs its type spelled out
    private visitField(node: ast.Declaration): string {
        const setByConstructor = node.kind === 'const' && !node.value;
        if (setByConstructor) {
            if (node.varType?.wrapType === "shared") throw new DSError(`Constant declarations do not need to be shared, as they cannot be modified`);
            this.constructorConsts.add(node.name);
        }
        let code = this.visit(node).name;
        // Daisy keeps it const: the C++ member is assigned by the constructor, and by copy()
        code = code.replace(/^const /, "");
        // A `let` field races through any exposed write (an exposed get only through a method's write, which warns already)
        const writes = node.exposes?.some(e => !EXPOSE_OPS[e.op]?.read);
        const fieldLocal = !this.currentClass?.local && localClassIn(this.scope.variable_find(node.name));
        if (fieldLocal) throw new DSError(`Field '${node.name}' holds ${fieldLocal}, so class '${sourceName(this.currentClass!.name)}' must be local too`);
        if (node.exposes && node.kind === 'let' && writes && !this.currentClass?.local && node.varType?.wrapType !== 'shared') {
            DSWarn(`field '${node.name}' is not shared, so the methods it exposes can race with other threads, declare it shared`);
        }
        const cppType = DTypes.toCpp(this.scope.variable_find(node.name));
        if (cppType === "auto") throw new DSError(`Field '${node.name}' needs an explicit type`);
        return code.replace(/^auto /, `${cppType} `);
    }

    private callObjectMethod(method: DTypes.Function, name: string, args: DTypes.TypedValue[]): DTypes.TypedValue {
        if (method.def) this.graphEdge('call', method.def);
        args = orderArgs(args, method, name);
        this.objectArgs(method, args);
        const required = DTypes.minParams(method);
        if (args.length < required || args.length > method.params.length) {
            throw new DSError(`Method '${name}' expects ${required === method.params.length ? required : `${required}-${method.params.length}`} arguments, got ${args.length}`);
        }
        const given = method.params.map((_, i) => !!args[i]);
        args = fillOptional(args, method.params);
        CheckArgumentTypes(args, method.params, name);
        rejectConstArgs(args, method.params, name);
        this.passed(method, args);
        this.argHints(method, given, false);
        return markLocalResult(Generator.Functions.call(method, args), method, args);
    }

    // `x.compareSet(expected, new) -> Bool` and `x.setIfChanged(new) -> Bool` on a shared x: one step, lock-free on a shared number
    private compareSet(object: DTypes.TypedValue, method: string, args: DTypes.TypedValue[]): DTypes.TypedValue {
        if (object.type.wrapType !== "shared") throw new DSError(`'${method}' works on shared values only, '${StringifyType(object.type)}' is not shared`);
        if (object.locked) throw new DSError(`'${method}' is not needed inside 'lock(...)': compare and assign directly`);
        const wanted = method === "compareSet" ? 2 : 1;
        if (args.length !== wanted) throw new DSError(`'${method}' takes ${wanted === 2 ? "2 arguments (expected, new)" : "1 argument (new)"}, got ${args.length}`);
        const { wrapType, ...valueType } = object.type;
        checkComparable(valueType, "==");
        const values = args.map((a, i) => {
            const v = Widen(a, valueType);
            if (!CompareTypes(v.type, valueType)) throw new DSError(`Argument ${i + 1} of '${method}': expected ${StringifyType(valueType)}, got ${StringifyType(a.type)}`);
            return Unwrap(v);
        });
        return TypeString(DTypes.resolve("Bool"), `${object.name}->${method}(${values.join(", ")})`);
    }

    // private methods are callable on any object of the class being compiled, its parents or its children
    private inClassFamily(cls: DTypes.Class): boolean {
        const descends = (c: DTypes.Class | undefined, from: DTypes.Class) => { for (; c; c = c.parent) if (c.name === from.name) return true; return false; };
        const current = this.currentClass;
        return !!current && (descends(current, cls) || descends(cls, current));
    }

    // `return this`: the object's own handle, as the class (not its root parent)
    private selfValue(): DTypes.TypedValue {
        const cls = this.currentClass;
        if (!cls || !this.scope.findParentScope(ScopeType.Function)) throw new DSError(`'this' alone can only be used inside a method, as the object itself`);
        if (cls.typeParams) throw new DSError(`'this' alone cannot be used in a generic class yet, use this.name`);
        this.fieldUses++; // a lambda using it must capture the object
        const handle = cls.parent ? `std::static_pointer_cast<${cls.name}>(this->shared_from_this())` : "this->shared_from_this()";
        // given to a `shared` place the object is marked shared, which counts as changing it: never on a const one
        return { ...TypeString({ kind: "class", type: cls }, handle), share: () => this.changedBy("field", () => true) };
    }

    // a variable named super wins
    private isSuper(node: ast.Expression): boolean {
        return node.type === 'Identifier' && node.name === 'super' && !node.self && !this.scope.variable_exists('super');
    }

    // `super.m(...)`: the parent's m, also when this class overrides it.
    // Called on the object's shared_ptr, so `spawn super.m()` keeps the object alive
    private superMethod(name: string): DTypes.Function {
        const parent = this.currentClass?.parent;
        if (!parent) throw new DSError(`'super' can only be used in a class that extends another`);
        if (name === "constructor") throw new DSError(`Call the parent's constructor with super(...)`);
        if (!Object.hasOwn(parent.methods, name)) throw new DSError(`Class '${sourceName(parent.name)}' has no method '${name}'`);
        this.markCall(parent, name, true);
        return { ...parent.methods[name], name: `${parent.name}::${name}`, receiver: `std::static_pointer_cast<${this.currentClass!.name}>(this->shared_from_this())` };
    }

    // A method called from outside the class, on `object`
    private classMethod(object: DTypes.TypedValue, name: string): DTypes.Function {
        const cls = (object.type as Extract<DTypes.Type, { kind: "class" }>).type;
        const method = Object.hasOwn(cls.methods, name) ? cls.methods[name] : undefined;
        if (!method) throw new DSError(`Method '${name}' not found on class '${cls.name}'`);
        if (name.startsWith("__") && !this.inClassFamily(cls)) throw new DSError(`Method '${name}' of class '${cls.name}' is private`);
        if (name === "constructor") throw new DSError(`The constructor cannot be called directly, use ${cls.name}(...)`);
        return { ...DTypes.bindMethod(object.type, method), receiver: object.name };
    }

    // The function a `name(...)` call refers to, including `Name<...>(...)`
    private findFunction(node: ast.FunctionCall): DTypes.Function {
        if (!node.instance) {
            const func = this.scope.function_find(node.name);
            // only class methods have a receiver
            if (func.receiver && this.currentClass && node.name !== "super") this.markCall(this.currentClass, node.name);
            // a bare `send(...)` & co. needs a parent just like `thread.parent`
            if (func.cname?.startsWith("__DAISY_channel.")) this.requireParent(node.name);
            return func;
        }
        const instance = node.instance as Extract<DTypes.Type, { kind: "class" }>;
        if (DTypes.isChannel(instance)) return this.newChannel(node.name, instance);
        const generic = instance.type.generic!;
        const packArgs = instance.typeArgs!.slice(generic.typeParams!.length - 1);
        if (generic.packArity !== undefined && !packArgs.some(t => t.typeParam?.pack) && packArgs.length !== generic.packArity) {
            throw new DSError(`Class '${generic.name}' calls its variadic functions with ${generic.packArity} arguments, so '...${generic.typeParams!.at(-1)!.name}' needs ${generic.packArity} types, got ${packArgs.length}`);
        }
        const ctor = Object.values(generic.methods).find(m => m.name === "constructor");
        return constructorCall(ctor, node.name, instance.type.name, instance, c => DTypes.bindMethod(instance, c).params);
    }

    // what goes through a channel reaches another thread, like the argument of a spawn
    private newChannel(name: string, instance: Extract<DTypes.Type, { kind: "class" }>): DTypes.Function {
        const item = instance.typeArgs![0];
        const local = localClassIn(item);
        if (local) throw new DSError(`A channel cannot hold ${local}, its objects stay on one thread`);
        if (DTypes.isFunction(item)) throw new DSError(`A channel cannot carry functions`);
        const object = unsharedObject(item);
        if (object) throw new DSError(`A channel cannot carry a '${object}' object that is not shared: use Channel<shared ${object}> or Channel<const ${object}>`);
        return { name, cname: instance.type.name, params: [], returnType: instance };
    }

    // Calling a Function<R, ...Args> inside a generic class fixes how many types Args may have.
    // shortcut: the argument types are left to clang, check them per instantiation if its errors are too opaque
    private expandPack(func: DTypes.Function, given: number): DTypes.Function {
        if (!func.params.at(-1)?.type.typeParam?.pack) return func;
        const extra = given - (func.params.length - 1);
        const cls = this.currentClass!;
        if (extra < 0 || (cls.packArity !== undefined && cls.packArity !== extra)) {
            throw new DSError(`Variadic functions in class '${cls.name}' are called with differing numbers of arguments`);
        }
        cls.packArity = extra;
        const rest = Array.from({ length: extra }, (): DTypes.TypedValue => ({ name: "arg", type: { kind: "any" } }));
        return { ...func, params: [...func.params.slice(0, -1), ...rest] };
    }

    visitReturnStatement(node: ast.ReturnStatement): DTypes.TypedValue {
        let expr = node.expression ? this.visit(node.expression) : noneValue();
        this.lastReturned = expr.type;
        const returned = node.expression;
        const fn = this.scope.findParentScope(ScopeType.Function)?.info;
        if (fn?.inferReturn) {
            const type = valueType(expr.type);
            if (DTypes.isAny(type) || /\bauto\b/.test(DTypes.toCpp(type))) throw new DSError(`Cannot infer the return type of '${fn.displayName}', declare it with '-> Type'`);
            if (fn.inferReturn === "pending") {
                fn.returnType = type;
                fn.inferReturn = "done";
            } else if (StringifyType(type) !== StringifyType(fn.returnType)) {
                throw new DSError(`Returns of '${fn.displayName}' disagree: '${StringifyType(fn.returnType)}' and '${StringifyType(type)}'`);
            }
        }
        if (fn) expr = Widen(expr, fn.returnType);
        if (fn && !CompareTypes(expr.type, fn.returnType)) {
            throw new DSError(`Function '${fn.displayName ?? fn.name}' declares return type '${StringifyType(fn.returnType)}' but returns '${StringifyType(expr.type)}'`);
        }
        if (fn) carry(fn.returnType, expr.type);
        const method = this.currentMethod();
        if (fn && returned && method && !method.startsWith("__")) {
            if (returned.type === 'Identifier' && returned.name === cppName("this")) fn.givesSelf = true;
            const origin = this.origins(returned);
            const fields: Origin = new Set([...origin].filter(x => typeof x === "string"));
            fields.locals = origin.locals;
            this.leaves(undefined, expr.type, "returning it", fields);
        }
        const fnName = fn?.displayName ?? fn?.name;
        // `expr` may have been widened into a new T?, which drops the mark
        const original = returned && holdsObject(expr.type) ? this.lastReturned : undefined;
        if (fn && original?.const && holdsObject(original) && !fn.returnType.const) {
            throw new DSError(`'${fnName}' returns a const object${original.globalView ? " (a global read inside a function)" : ""}, declare it '-> const ${StringifyType(fn.returnType)}'`);
        }
        if (fn) rejectConst(fn.returnType, expr.type, `The return value of '${fnName}'`);
        if (fn && losesShared(fn.returnType, expr.type)) throw new DSError(`'${fnName}' returns a shared object, declare it '-> shared ${StringifyType(fn.returnType)}'`);
        if (fn) requireShared(fn.returnType, expr.type, `The return value of '${fn.displayName ?? fn.name}'`);
        if (fn?.returnType.wrapType === "shared" && expr.type.wrapType !== "shared" && returned?.type === 'Identifier' && this.scope.variable_isField(returned.name, returned.self)) {
            DSWarn(`'${fn.displayName ?? fn.name}' returns the field '${returned.name}', which is not shared, so the caller gets a new shared copy. Write 'return shareCopy(${returned.name})' if that is meant, or make the field 'shared'`);
        }
        return Generator.Statements.return_(fn?.returnType.const ? expr : Detach(expr), fn?.returnType.wrapType === "shared");
    }

    visitTypeDef(node: ast.TypeDef): DTypes.TypedValue {
        checkNotMain(node.name);
        if (node.alias) {
            // the parser saw only the name of a struct, its fields are known by now
            DTypes.declare(node.name, DTypes.isStruct(node.alias) && !node.alias.pureCppClass ? DTypes.resolve(node.alias.type.name) : node.alias);
            // a struct literal is written with the name, so C++ needs it too
            if (DTypes.isStruct(node.alias)) this.globalCode += `export using ${node.name.split('::').pop()} = ${node.alias.type.name};\n`;
            return noneValue();
        }
        const props: DTypes.MarkedTypes = {};
        node.fields.forEach(x => {
            const isHandler = DTypes.isClass(x.fieldType) && x.fieldType.type.name.includes("Daisy::Threads::Handler");
            if (x.fieldType.wrapType == 'shared' && !isHandler) {
                throw new DSError(`Sub-types cannot be shared, instead share the wrapper type`);
            }
            props[x.name] = x.fieldType;
        });

        // `declare type`: C++ defines it, and it is a plain value, copied on assignment like a number
        const newType: DTypes.Type = { kind: "struct", type: { name: node.name, properties: props }, ...(node.cppName && { pureCppClass: true }) };

        // a generic type is only ever named with arguments, which the parser resolves
        if (!node.typeParams) DTypes.declare(node.name, newType);
        this.globalCode += node.cppName ? Generator.Types.declareStruct(node.name, node.cppName) : Generator.Types.createStruct(newType.type, node.typeParams);

        return noneValue();
    }

    // a list literal takes its item type from the type it is stored in: `[]`, or `[1, 2]` for a List<Byte>
    private visitExpected(node: ast.Expression, expected?: DTypes.Type): DTypes.TypedValue {
        if (node.type !== 'ListLiteral' || !expected || !DTypes.isList(expected)) return this.visit(node);
        return node.elements.length === 0
            ? TypeString({ ...expected, wrapType: "local" }, `${DTypes.toCpp({ ...expected, wrapType: undefined })}()`)
            : this.visitListLiteral(node, expected);
    }

    visitStructLiteral(node: ast.StructLiteral): DTypes.TypedValue {
        const structType = node.instance ?? DTypes.resolve(node.structName);
        if (structType.kind != 'struct') {
            throw new DSError(`Type "${StringifyType(structType)}" is not a struct`);
        }

        const properties = structType.type.properties;

        const mapped = node.fields.map(x => {
            const name = x.name;
            const expected = properties[name];
            if (!expected) {
                throw new DSError(`Struct "${node.structName}" doesn't have a member called "${name}"`);
            }
            const visited = this.visitExpected(x.value, expected);
            this.itemHint(x.value, visited);
            const value = Widen(visited, expected);
            carry(expected, value.type);
            rejectStoredGlobal(visited.type);
            rejectConst(expected, visited.type, `Property "${name}" of struct "${node.structName}"`);
            if (!CompareTypes(expected, value.type)) {
                throw new DSError(`Property "${name}" of struct "${node.structName}" expects an "${StringifyType(expected)}" but was given a "${StringifyType(value.type)}"`);
            }

            requireShared(expected, value.type, `Property "${name}" of struct "${node.structName}"`);
            return { name, value: Plain(Detach(value)) };
        });

        const missing = Object.keys(properties).filter(k => !node.fields.some(f => f.name === k) && !DTypes.isOptional(properties[k]) && !StringifyType(properties[k]).startsWith("Signal<"));  // a Signal is made empty
        if (missing.length) throw new DSError(`Struct "${node.structName}" is missing ${missing.length > 1 ? 'fields' : 'field'} ${missing.map(m => `"${m}"`).join(", ")}, give ${missing.length > 1 ? 'them' : 'it'} a value or make the type optional (T?)`);

        return Generator.Types.instanceStruct(structType, mapped);
    }

    visitInterpolatedString(node: ast.InterpolatedString): DTypes.TypedValue {
        const builder = node.parts.map(x => typeof x == 'string' ? x : this.visit(x));
        builder.forEach(x => { if (typeof x != 'string') this.graphPrinted(x.type); });
        return Generator.Expressions.interpolateString(builder);
    }

    visitDeclaration(node: ast.Declaration): DTypes.TypedValue {
        const atTopLevel = this.scope.inGlobalScope();
        if (atTopLevel) checkNotMain(node.name);
        if (atTopLevel ? this.scope.variable_declaredGlobal(node.name) : this.scope.variable_exists_local(node.name)) {
            throw new DSError(`Variable '${node.name}' is already declared in this scope`);
        }

        if (!node.value) {
            if (!node.varType) throw new DSError(`'${node.name}' requires a type annotation when declared without a value`);
            const type = typeWithoutValue(node.kind, node.varType);
            if (DTypes.isUnion(type)) throw new DSError(`'${node.name}' needs a value, a union has no empty one`);
            if (DTypes.isUserClass(type) && !this.constructorConsts.has(node.name)) throw new DSError(`'${node.name}' needs a value: construct it with ${StringifyType(node.varType)}(...)`);
            const cppType = DTypes.toCpp(type);
            const cname = this.uniqueName(node.name, atTopLevel);
            this.scope.variable_mark({ name: node.name, type }, atTopLevel, cname);
            // `{}` would leave the handle of a shared value null
            const isHandle = type.wrapType === "shared" && (DTypes.isPrimitive(type) || DTypes.isList(type) || DTypes.isStruct(type) || DTypes.isOptional(type));
            const init = isHandle ? `Daisy::defaultShared<${cppType}>()` : "{}";
            if (atTopLevel) {
                this.globalCode += `export ${cppType} ${cname} = ${init};\n`;
                return TypeString(type, "");
            }
            return TypeString(type, `${cppType} ${cname} = ${init};\n`);
        }

        // `let List<Int> a = []` takes its item type from the declaration
        const readsFrom = this.reads.length;
        const source = this.visitExpected(node.value, node.varType);
        if (node.varType && DTypes.isFunction(node.varType) && !CompareTypes(source.type, node.varType)) {
            throw new DSError(`'${node.name}' is declared as '${StringifyType(node.varType)}' but was given '${StringifyType(source.type)}'`);
        }
        if (node.varType && DTypes.isFuture(source.type) && !CompareTypes(source.type, node.varType)) {
            throw new DSError(`'${node.name}' is declared as '${StringifyType(node.varType)}' but was given '${StringifyType(source.type)}'`);
        }
        const widened = node.varType ? Widen(source, node.varType) : source;
        // shortcut: print and toString take any one value, which std::function cannot hold
        if (DTypes.isFunction(widened.type) && widened.type.type.params.some(p => p.type.kind === 'any' && p.type.text)) {
            throw new DSError(`'${node.name}' cannot hold a builtin that takes any type, pass it straight to a method or write a lambda with typed parameters`);
        }
        if (node.kind === 'shared' && DTypes.isUnion(node.varType ?? widened.type)) throw new DSError(`A union cannot be shared yet, declare '${node.name}' with 'let' or 'const'`);
        session.types.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), name: node.name, type: StringifyType(node.varType ?? widened.type) });
        if (DTypes.isPrimitive(widened.type) && widened.type.type === DTypes.Primitive.None) {
            throw new DSError(node.value.type === 'NoneExpr'
                ? `'${node.name}' needs a type to hold None, like 'let Int? ${node.name} = None'`
                : `'${node.name}' is given a value that returns nothing`);
        }
        if (node.varType && (DTypes.isOptional(node.varType) || DTypes.isOptional(widened.type) || DTypes.isUnion(node.varType) || DTypes.isUnion(widened.type)) && !CompareTypes(widened.type, node.varType)) {
            throw new DSError(`'${node.name}' is declared as '${StringifyType(node.varType)}' but was given '${StringifyType(widened.type)}'`);
        }
        if (this.checking && node.varType && DTypes.isPrimitive(node.varType) && !CompareTypes(widened.type, node.varType)) {
            throw new DSError(`'${node.name}' is declared as '${StringifyType(node.varType)}' but was given '${StringifyType(widened.type)}'`);
        }
        // `let List<Int> a = global` names a type without const, so it gets a copy
        const declared = node.varType && !node.varType.const && widened.type.globalView ? Isolate(widened) : widened;
        let value = node.kind === 'const' ? widened : this.assigned(node.value, declared, node.name);
        // `shared b = shareCopy(x)`: the copy is already shared, its type is the one asked for
        const copied = node.kind === 'shared' && !node.varType && node.value.type === 'FunctionCall' && node.value.name === 'shareCopy';
        const type = { ...typeWithValue(node.kind, copied ? { ...value.type, wrapType: undefined } : node.varType, value.type) };
        rejectSharedLocal(type);
        carry(type, value.type);
        if (node.kind !== 'const') rejectConst(type, source.type, `'${node.name}'`);
        const origin = this.origins(node.value);
        if (reads(origin) && reachesObject(value.type)) this.marks.set(type, origin);
        if (holdsObject(type)) type.root = isPlace(node.value) || ['Identifier', 'FunctionCall', 'MethodCall'].includes(node.value.type) ? this.rootOf(node.value) : undefined;
        if (type.wrapType === "shared") {
            this.leaves(node.value, value.type, "giving it to a shared value");
            (value.elements ?? [value]).forEach(v => this.escapes(v));
        }
        if (node.varType && node.kind !== 'shared') requireShared(node.varType, widened.type, `'${node.name}'`);
        if (node.kind === 'shared' && holdsObject(type)) {
            if (!source.type.sharedObject) this.changedBy(this.rootOf(node.value), () => true);
            value = { ...value, name: `Daisy::shareObject(${value.name})` };
        }
        const cname = this.uniqueName(node.name, atTopLevel, value.name);
        this.scope.variable_mark({ name: node.name, type }, atTopLevel, cname);
        this.setTaint(cname, this.flow(readsFrom, true));
        this.assignHint(node.name, node.value, value, type, true, node.kind, node.loopItem);

        if (atTopLevel) {
            const result = Generator.Variables.declareGlobal(cname, value, type, type.const && isLiteral(node.value));
            if (result) {
                this.globalCode += result.forward;
                return TypeString(type, result.assign);
            }
        }

        return TypeString(type, Generator.Variables.create(cname, value, type).name);
    }

    // The C++ name of a new variable: `auto x = x + 1` in an inner scope would read itself instead of the outer x
    private uniqueName(name: string, atTopLevel: boolean, init = ""): string {
        // a top level name is a C++ global, so a libc function of the same name (log, time, ...) would clash
        if (atTopLevel && !this.namespace && LIBC_NAMES.has(name)) return `${name}_DaisyVar`;
        const clash = !atTopLevel && this.scope.variable_exists(name) && new RegExp(`\\b${name}\\b`).test(init);
        return clash ? `${name}_Daisy${++session.renamed}` : name;
    }

    visitWhileStatement(node: ast.WhileStatement): DTypes.TypedValue {
        if (node.binding) {
            // the optional is read again before every pass; `continue` comes back to that read
            const bound = this.looping(() => this.optionalBinding('while', node.condition, node.binding!, node.body, ScopeType.While, undefined, node.constant));
            return TypeString(NONE, Generator.Statements.loop("while (true)", `${bound.init};\nif (!${bound.holder}.hasValue()) break;\n${bound.body}`));
        }
        const readsFrom = this.reads.length;
        const condition = this.visit(node.condition);
        this.scope.enter(ScopeType.While);
        const body = this.guarded(this.flow(readsFrom, true), () => this.looping(() => node.body.map(stmt => this.visit(stmt).name).join("")));
        this.scope.exit();
        return Generator.Statements.while_(condition, body);
    }

    visitRepeatStatement(node: ast.RepeatStatement): DTypes.TypedValue {
        const times = this.visit(node.times);
        const start = Unwrap(this.visit(node.start));
        this.scope.enter(ScopeType.While);
        this.scope.variable_mark({ name: node.counter, type: DTypes.resolve("Integer") });
        const body = this.looping(() => node.body.map(stmt => this.visit(stmt).name).join(""));
        this.scope.exit();
        const c = node.counter;
        return TypeString(NONE, Generator.Statements.loop(`for (Daisy::Integer ${c} = ${start}; ${c} < ${Unwrap(times)}; ${c}++)`, body));
    }

    // `repeat(e of list)` is a counted repeat over the list that starts with `let e = list[i]`, checked as that
    private visitForOfStatement(node: ast.ForOfStatement): DTypes.TypedValue {
        const line = node.line;
        const id = this.forOfs++;
        const counter = `__at${id}`;
        this.scope.enter(ScopeType.If);
        // a variable or field is read on each pass, anything else is evaluated once
        let list = node.list, held = "";
        if (list.type !== 'Identifier' && list.type !== 'FieldAccess') {
            held = this.visit({ type: 'Declaration', kind: 'let', name: `__of${id}`, value: list, line }).name;
            list = { type: 'Identifier', name: `__of${id}`, line };
        }
        const type = this.visit(list).type;
        if (!DTypes.isList(type)) throw new DSError(`'repeat(${sourceName(node.item)} of ...)' needs a list, got '${StringifyType(type)}'`);
        const item: ast.Declaration = { type: 'Declaration', loopItem: true, kind: 'let', name: node.item, value: { type: 'IndexAccess', object: list, index: { type: 'Identifier', name: counter, line }, line }, line };
        const loop = this.visitRepeatStatement({
            type: 'RepeatStatement', line, counter, body: [item, ...node.body],
            start: { type: 'IntegerLiteral', value: '0', line },
            times: { type: 'MethodCall', object: list, method: 'length', args: [], line },
        });
        this.scope.exit();
        return held ? TypeString(NONE, `{\n${held}${loop.name}}\n`) : loop;
    }

    visitIfStatement(node: ast.IfStatement): DTypes.TypedValue {
        // each branch's condition and body; `let n = x` reads the optional once and names its value n in the body
        // the reads of every condition so far in the chain, not of earlier bodies: an elif or else body ran after them too
        const conditionsRead = new Map<string, Source>();
        // what earlier conditions of the chain ruled out: once one member is left, later branches read x as it
        const ruledOut = new Map<string, { test: NonNullable<ReturnType<Walker["unionTest"]>>; members: Set<DTypes.Type> }>();
        const narrowRest = (stmts: ast.Statement[]) => {
            for (const { test, members } of ruledOut.values()) {
                const left = test.union.typeArgs!.filter(m => !members.has(m));
                if (left.length === 1 && !assigns(stmts, test.name)) this.narrowUnion({ ...test, member: left[0] });
            }
        };
        const branch = (conditionNode: ast.Expression, stmts: ast.Statement[], binding?: string, constant?: boolean) => {
            if (!binding) {
                const readsFrom = this.reads.length;
                const condition = this.visit(conditionNode);
                for (const [k, v] of this.flow(readsFrom, true)) if (!conditionsRead.has(k)) conditionsRead.set(k, v);
                this.warnSharedCheck(conditionNode, stmts);
                const narrowed = this.narrowable(conditionNode, stmts);
                const test = this.unionTest(conditionNode);
                this.scope.enter(ScopeType.If);
                narrowRest(stmts);
                if (test && !assigns(stmts, test.name)) this.narrowUnion(test);
                if (narrowed) {
                    const cname = `${narrowed.cname}.get("${narrowed.name}")`;
                    this.narrowedNames.add(cname);
                    this.scope.variable_mark({ name: narrowed.name, type: narrowed.type }, false, cname);
                }
                const body = this.guarded(conditionsRead, () => stmts.map(stmt => this.visit(stmt).name).join(""));
                this.scope.exit();
                if (test) {
                    const entry = ruledOut.get(test.cname) ?? { test, members: new Set<DTypes.Type>() };
                    ruledOut.set(test.cname, { test: entry.test, members: entry.members.add(test.member) });
                }
                return { condition, body };
            }
            const bound = this.optionalBinding('if', conditionNode, binding, stmts, ScopeType.If, conditionsRead, constant);
            // C++17 `if (init; cond)`, also after `else`: the copy lives exactly as long as the branch
            return { condition: TypeString(DTypes.resolve("Bool"), `${bound.init}; ${bound.holder}.hasValue()`), body: bound.body };
        };

        const first = branch(node.condition, node.thenBranch, node.binding, node.constant);
        const elifBranches = node.elifBranches.map(b => branch(b.condition, b.body, b.binding, b.constant));
        let elseBody: string | undefined;
        if (node.elseBranch) {
            this.scope.enter(ScopeType.If);
            narrowRest(node.elseBranch);
            elseBody = this.guarded(conditionsRead, () => node.elseBranch!.map(stmt => this.visit(stmt).name).join(""));
            this.scope.exit();
        }
        return Generator.Statements.if_(first.condition, first.body, elifBranches, elseBody);
    }

    // `if (let n = x):` and `while (let n = x):`: x is read once (a locked copy when shared) into a C++ holder,
    // and n names the value inside it for the body
    private optionalBinding(keyword: string, source: ast.Expression, binding: string, stmts: ast.Statement[], scopeType: ScopeType, conditionsRead = new Map<string, Source>(), constant = false) {
        const kind = constant ? 'const' : 'let';
        const readsFrom = this.reads.length;
        const read = this.visit(source);
        const value = Plain(read);
        if (!DTypes.isOptional(value.type)) {
            throw new DSError(`'${keyword} (${kind} ${binding} = ...)' needs an optional value (T?), got '${StringifyType(value.type)}': use a plain condition`);
        }
        if (assigns(stmts, binding)) throw new DSError(`'${binding}' is set by '${keyword} (${kind} ${binding} = ...)' and cannot be reassigned in its block, declare a new variable`);
        const holder = `__opt${this.optionalCount++}`;
        const inner = inherit(value.type, value.type.typeArgs![0]);
        const type = { ...(constant ? typeWithValue('const', undefined, inner) : inner) };
        const origin = this.origins(source);
        if (reads(origin)) this.marks.set(type, origin);
        session.types.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), name: binding, type: StringifyType(type) });
        // like `let n = x` or `const n = x`: the same object or value, except a shared x, which is read as a copy
        if (isPlace(source) && (holdsObject(type) || isNested(type))) this.hint(holdsObject(type) || read.type.wrapType !== "shared" ? "ref" : "copy", { name: binding });
        this.scope.enter(scopeType);
        this.scope.variable_mark({ name: binding, type }, false, `${holder}.get("${binding}")`);
        const sourceRead = this.flow(readsFrom, true);
        this.taint.set(`${holder}.get("${binding}")`, sourceRead);
        for (const [k, v] of sourceRead) if (!conditionsRead.has(k)) conditionsRead.set(k, v);
        const body = this.guarded(conditionsRead, () => stmts.map(stmt => this.visit(stmt).name).join(""));
        this.scope.exit();
        return { holder, init: `auto ${holder} = ${value.name}`, body };
    }

    // `if (x?):` then `x!` on a shared x: another thread can empty x between the two
    private warnSharedCheck(condition: ast.Expression, body: ast.Statement[]) {
        if (condition.type === 'GroupExpr') condition = condition.expression;
        if (condition.type !== 'MethodCall' || condition.method !== 'hasValue' || condition.object.type !== 'Identifier') return;
        const name = condition.object.name;
        if (this.scope.function_findType(name) || !this.scope.variable_exists(name)) return;
        if (this.scope.variable_find(name).wrapType !== "shared") return;
        const reads = (n: any): boolean => n && typeof n === 'object' && (
            (n.type === 'MethodCall' && n.method === 'get' && n.object?.type === 'Identifier' && n.object.name === name)
            || Object.entries(n).some(([k, v]) => k !== 'classType' && k !== 'varType' && reads(v)));
        if (body.some(reads)) DSWarn(`'${name}' is shared, so another thread can empty it between '${name}?' and '${name}!': use 'if (let n = ${name}):' to read it once`);
    }

    // Copy hints for the editor (`bud --check`). Each rule mirrors what the generator emits:
    // CallArgs and Functions.spawn for arguments, Variables.create and Statements.assignment for `=`
    private hint(kind: 'copy' | 'ref', at: { call: string; arg: number; param: string } | { def: string; arg: number; param: string } | { name: string } | { item: string; column?: number }) {
        session.hints.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), kind, ...at });
    }

    // given[i]: argument i was written, not filled in for a left out Optional
    private argHints(func: DTypes.Function, given: boolean[], spawned: boolean) {
        const call = (func.displayName?.split("(")[0] ?? func.name).split("::").pop()!;
        func.params.forEach((p, arg) => {
            if (!given[arg]) return;
            const t = p.type;
            const kind = t.wrapType === "shared" || t.unsafe || holdsObject(t) ? "ref"
                : isNested(t) ? (t.const && !spawned ? "ref" : "copy") : undefined;
            if (kind) this.hint(kind, { call, arg, param: p.name });
        });
    }

    // `let b = a` and `b = a`, only when `a` names an existing value
    private assignHint(name: string, source: ast.Expression, value: DTypes.TypedValue, target: DTypes.Type, declared: boolean, kind?: ast.Declaration['kind'], loopItem?: boolean) {
        if (!isPlace(source)) return;
        // a loop's item is always marked, in front of its name
        const at = loopItem ? { item: name } : { name };
        if (holdsObject(target)) return this.hint("ref", at);
        if (!isNested(target) || DTypes.isUnion(target)) {
            if (loopItem) this.hint("copy", at);
            return;
        }
        const copied = kind === 'shared' || target.wrapType === "shared" || value.name.startsWith("Daisy::deepCopy(")
            || (!DTypes.isOptional(target) && !isLocalValue(value));
        this.hint(copied ? "copy" : "ref", at);
    }

    // An existing value stored into a list literal, struct literal or push: Plain(Detach(...)) in the generator,
    // IntoShared when the list is shared
    private itemHint(source: ast.Expression, value: DTypes.TypedValue, intoShared = false) {
        let root = source;
        while (root.type === 'FieldAccess' || root.type === 'IndexAccess' || (root.type === 'MethodCall' && root.method === 'get')) root = root.object;
        if (root.type !== 'Identifier' || (source.type === 'MethodCall' && source.method !== 'get')) return;
        const t = value.type;
        const kind = holdsObject(t) ? "ref" : !isNested(t) ? undefined : intoShared || t.const || t.wrapType === "shared" || value.locked ? "copy" : "ref";
        if (kind) this.hint(kind, { item: root.name, column: root.column });
    }

    // `if (x?):` lets the block read x as its value. Not for what another thread could empty
    // in between (shared values, fields, globals read inside a function), nor for an x the block assigns:
    // those use `if (let n = x):`, which reads x once
    private narrowable(condition: ast.Expression, body: ast.Statement[]): { name: string; cname: string; type: DTypes.Type } | undefined {
        if (condition.type === 'GroupExpr') condition = condition.expression;
        if (condition.type !== 'MethodCall' || condition.method !== 'hasValue' || condition.args.length || condition.object.type !== 'Identifier') return;
        const name = condition.object.name;
        if (condition.object.self || this.scope.function_findType(name)) return;
        const type = this.scope.variable_find(name);
        if (!DTypes.isOptional(type) || type.wrapType === "shared" || this.scope.variable_isField(name)) return;
        const deferred = this.scope.findParentScope(ScopeType.Function) || this.scope.findParentScope(ScopeType.Lambda);
        if (deferred && this.scope.variable_resolvesFromGlobal(name)) return;
        if (assigns(body, name)) return;
        return { name, cname: this.scope.variable_cname(name), type: inherit(type, type.typeArgs![0]) };
    }

    // `a?.m(x)`: nothing runs, args included, when `a` is None. The result is R?, never R??
    visitOptionalCall(node: ast.OptionalCall): DTypes.TypedValue {
        const value = Plain(this.visit(node.object));
        if (!DTypes.isOptional(value.type)) throw new DSError(`'?.' needs an optional value (T?), got '${StringifyType(value.type)}': call it with '.' or plainly`);
        const n = this.optionalCount++;
        const holder = `__opt${n}`, bound = `__some${n}`;
        this.scope.enter(ScopeType.If);
        const held = { ...inherit(value.type, value.type.typeArgs![0]) };
        const origin = this.origins(node.object);
        if (reads(origin)) this.marks.set(held, origin);
        this.scope.variable_mark({ name: bound, type: held }, false, bound);
        const target: ast.Expression = { type: 'Identifier', name: bound, line: node.line };
        const call = this.visit(node.method
            ? { type: 'MethodCall', object: target, method: node.method, args: node.args, line: node.line }
            : { type: 'ExprCall', callee: target, args: node.args, line: node.line });
        this.scope.exit();

        const open = `auto ${holder} = ${value.name}; if (${holder}.hasValue()) { auto& ${bound} = ${holder}.get("?."); `;
        if (DTypes.isPrimitive(call.type) && call.type.type === DTypes.Primitive.None) {
            return TypeString(call.type, `[&]() -> void { ${open}${call.name}; } }()`);
        }
        const result = DTypes.isOptional(call.type) ? call.type : DTypes.resolveGeneric("Optional", valueType(call.type));
        const cpp = DTypes.toCpp(result);
        const made = DTypes.isOptional(call.type) ? call.name : `${cpp}(${Plain(call).name})`;
        return TypeString(result, `[&]() -> ${cpp} { ${open}return ${made}; } return ${cpp}(); }()`);
    }

    visitTryStatement(node: ast.TryStatement): DTypes.TypedValue {
        this.scope.enter(ScopeType.If);
        const body = node.body.map(stmt => this.visit(stmt).name).join("");
        this.scope.exit();

        this.scope.enter(ScopeType.If);
        this.scope.variable_mark({ name: node.errorName, type: DTypes.resolve("String") });
        const handler = node.handler.map(stmt => this.visit(stmt).name).join("");
        this.scope.exit();

        // Thread cancellation must not be caught, it has to unwind the thread
        return TypeString(NONE, `try {\n${body}} catch (const Daisy::_CancelledException&) {\nthrow;\n} catch (const std::exception& __e) {\nDaisy::String ${node.errorName} = __e.what();\n${handler}}\n`);
    }

    visitIdentifier(node: ast.Identifier): DTypes.TypedValue {
        // a variable in scope wins over a function or builtin of the same name, like `shared T copy = last`
        const fnType = node.self || this.scope.variable_exists(node.name) ? undefined : this.scope.function_findType(node.name);
        if (fnType && DTypes.isFunction(fnType)) {
            if (fnType.type.params.some(p => p.type.unsafe)) throw new DSError(`'${node.name}' has unsafe parameters, so it cannot be used as a value, only called`);
            if (fnType.type.overloads) throw new DSError(`'${node.name}' is overloaded, so it cannot be used as a value, wrap it in a lambda with typed parameters`);
            if (fnType.type.instantiate) throw new DSError(`'${node.name}' has untyped parameters, so it cannot be used as a value, wrap it in a lambda with typed parameters`);
            if (fnType.type.receiver) throw new DSError(`Method '${node.name}' cannot be used as a value yet, only called`);
            if (fnType.type.def) this.graphEdge('passed', fnType.type.def);
            const { cname, params, lazy, returnType } = fnType.type;
            if (cname) {
                // a `cpp function` is already a C++ value, only a builtin is named by a C++ function
                if (!cname.startsWith("Daisy::")) return { name: cname, type: fnType };
                if (lazy || returnType.kind === 'any') throw new DSError(`'${node.name}' cannot be used as a value, only called`);
                // a C++ name may be a template, which is not a value. The fixed arity makes map() pass print the item without its index
                const args = params.map((_, i) => `__a${i}`);
                const call = `${cname}(${args.map(x => `std::forward<decltype(${x})>(${x})`).join(", ")})`;
                return { name: `[](${args.map(x => `auto&& ${x}`).join(", ")}) -> decltype(${call}) { return ${call}; }`, type: fnType };
            }
            // User-defined functions take SlaveChannel as their first arg (DAISY_FUNCTION).
            // Daisy::Threads::call() handles that internally, so wrap here to hide it.
            const target = fnType.type.name.endsWith(KEYWORD_SUFFIX) ? fnType.type.name : node.name;
            // the return type keeps it from accepting arguments the function does not take: map() tries (item, index) first
            const wrapper = `[&](auto&&... __a) -> decltype(${target}(Daisy::Threads::activeSlaveChannel, std::forward<decltype(__a)>(__a)...)) { return Daisy::Threads::call(${target}, std::forward<decltype(__a)>(__a)...); }`;
            return { name: wrapper, type: fnType };
        }
        if (node.self) {
            const type = this.scope.variable_find(node.name, true);
            this.fieldUses++;
            const name = this.scope.variable_cname(node.name, true);
            this.noteRead(name, node.name, type);
            return { name, type };
        }
        // `this` is still an ordinary name, as in `def f(Int this)`; alone and undeclared it is the object, inside a method
        if (node.name === cppName("this") && !this.scope.variable_exists(node.name)) return this.selfValue();
        const type = this.scope.variable_find(node.name);
        if (this.scope.variable_isField(node.name)) this.fieldUses++;
        const deferred = this.scope.findParentScope(ScopeType.Function) || this.scope.findParentScope(ScopeType.Lambda);
        const local = localClassIn(type);
        // any function may be spawned, so it cannot reach the main thread's local objects through a global
        if (local && this.scope.findParentScope(ScopeType.Function) && this.scope.variable_resolvesFromGlobal(node.name)) {
            throw new DSError(`'${node.name}' holds ${local}, so functions cannot use it as a global, pass it as an argument instead`);
        }
        const captured = this.scope.variable_isCopied(node.name) || (this.scope.findParentScope(ScopeType.Lambda) && this.scope.variable_resolvesFromGlobal(node.name));
        if (local && captured) this.localCaptures++;
        if (this.scope.variable_isCopied(node.name)) this.captured ??= unsharedObject(type) ?? heldObject(type);
        const unshared = deferred && !local && this.scope.variable_resolvesFromGlobal(node.name) && type.wrapType != "shared" && (!type.const || type.rebindable) && !type.unsafe && !type.sharedObject && !DTypes.isChannel(type);
        if (unshared) {
            DSWarn(`function or lambda accesses unshared global variable '${node.name}', consider using 'shared' or 'const' for thread safety`);
        }
        const cname = this.scope.variable_cname(node.name);
        this.noteRead(cname, node.name, type);
        // for the editor's hover: what the name is here, not what it was declared as
        if (this.narrowedNames.has(cname)) session.types.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), name: node.name, type: StringifyType(type), narrowed: true });
        const referenced = (isNested(type) || holdsObject(type)) && !type.pureCppClass;
        return { name: cname, type: unshared && referenced ? { ...type, const: true, globalView: true } : type };
    }

    private parentMethod(name: string): DTypes.Function {
        if (!Object.hasOwn(PARENT_METHODS, name)) throw new DSError(`'thread.parent' has no method '${name}', it has ${Object.keys(PARENT_METHODS).join(", ")}`);
        this.requireParent("thread.parent");
        return PARENT_METHODS[name];
    }

    private requireParent(what: string) {
        if (!this.scope.findParentScope(ScopeType.Function)) throw new DSError(`'${what}' can only be used inside a function, top level code has no parent thread`);
    }

    visitMethodCall(node: ast.MethodCall): DTypes.TypedValue {
        if (isThreadField(node.object, 'parent')) return this.callFunction(this.parentMethod(node.method), this.visitArgs(node.args));
        if (isThreadField(node.object, 'children')) return this.callFunction(childrenMethod(node.method), this.visitArgs(node.args));

        if (this.isSuper(node.object)) {
            return this.callObjectMethod(this.superMethod(node.method), node.method, this.visitArgs(node.args));
        }
        const object = this.visit(node.object);
        if ((node.method === "compareSet" || node.method === "setIfChanged") && !DTypes.isUserClass(object.type)) {
            this.markChange(node.object);
            return this.compareSet(object, node.method, this.visitArgs(node.args));
        }
        if (node.method === "parallelMap" && DTypes.isList(object.type)) return this.parallelMap(object, node.args);
        // these callbacks run before the call returns, so their lambda may capture by reference
        const immediate = DTypes.isList(object.type) && (INDEXED_CALLBACKS.includes(node.method) || node.method === "reduce" || node.method === "sort");
        // the callback's item parameters are the list's items: read only for a global, changes count for a field
        if (immediate) this.items = { view: object.type.globalView, root: this.rootOf(node.object), from: this.origins(node.object), last: node.method === "reduce" };
        let args = this.visitArgs(node.args, immediate);
        this.items = undefined;
        if (immediate) this.itemsPassed(node, object, args);

        // push & co. and includes & co. take items, which may themselves be functions: which argument is the item
        const stores = ["push", "pushFront", "insert"].includes(node.method);
        const searches = ["includes", "indexOf", "lastIndexOf"].includes(node.method);
        const itemArg = DTypes.isList(object.type) && (stores || searches) ? (node.method === "insert" ? 1 : 0) : undefined;
        if (DTypes.isList(object.type) && itemArg !== undefined && args[itemArg]) {
            if (stores) this.itemHint(node.args[itemArg], args[itemArg], object.type.wrapType === "shared" || !!object.locked);
            args[itemArg] = Widen(args[itemArg], object.type.type.itemType);
            if (DTypes.isFuture(args[itemArg].type)) CompareTypes(args[itemArg].type, object.type.type.itemType); // throws for a List<String>
        }

        if (DTypes.isUserClass(object.type)) {
            const called = this.objectMethod(node.object, object, node.method);
            const result = this.callObjectMethod(called, node.method, args);
            if (!node.method.startsWith("__") && !called.givesSelf) this.publicCalls.add(node);
            // shortcut: not seen for a method compiled after this call, like a later one of this class
            called.stores?.forEach(i => node.args[i] && args[i] && this.into(node.object, this.origins(node.args[i]), args[i].type));
            return { ...result, type: handedOut(object.type, result.type) };
        }

        if (!DTypes.isClass(object.type)) {
            if (DTypes.isPrimitive(object.type) || DTypes.isList(object.type)) {
                const pm = DTypes.getPseudomethods(object.type);
                if (!pm || !pm[node.method]) {
                    throw new DSError(`Pseudomethod "${node.method}" does not exist on type "${StringifyType(object.type)}"`);
                }
                let methodDef = { ...pm[node.method] };
                checkConstReceiver(object, methodDef);
                if (methodDef.mutates) this.warnFieldWrite(node.object);
                // callbacks are handed the nested items themselves, so a const list gives them a copy
                const hasCallback = args.some(a => DTypes.isFunction(a.type));
                // `at` and `slice` hand out the items too
                const handsOut = hasCallback || node.method === "at" || node.method === "slice";
                const receiver = handsOut && DTypes.isList(object.type) && isNested(object.type.type.itemType) ? Detach(object) : object;
                // A shared receiver is handed to the builtin under its lock (see Generator.Expressions.methodCall)
                const isShared = object.type.wrapType === "shared";
                // it would hold the lock for as long as it waits
                if (node.method === "next" && (isShared || object.locked)) throw new DSError(`'next' cannot be called on a shared list`);
                args.unshift({ ...object, name: isShared || object.locked ? "__self" : Unwrap(receiver), locked: undefined });
                args = orderArgs(args, methodDef, node.method);
                const callbackType = args[1]?.type;
                if (DTypes.isList(object.type)) {
                    const itemType = object.type.type.itemType;
                    if (node.method === 'sort') checkSort(itemType, callbackType);
                    if (itemArg === undefined && callbackType && DTypes.isFunction(callbackType)) {
                        const item = holdsObject(itemType) ? inherit(object.type, itemType) : itemType;
                        for (const i of node.method === 'sort' ? [0, 1] : node.method === 'reduce' ? [1] : [0]) {
                            const param = callbackType.type.params[i]?.type;
                            if (!param || DTypes.isAny(param)) continue;
                            if (param.wrapType === "shared") throw new DSError(`The items of '${node.method}' are not shared variables, take the parameter as 'const'`);
                            requireShared(param, itemType, `'${node.method}'`);
                            rejectConst(param, item, `An item given to '${node.method}'`);
                        }
                        const firstParamType = callbackType.type.params[0]?.type;
                        if (firstParamType && !DTypes.isAny(firstParamType) && !CompareTypes(firstParamType, itemType)) {
                            throw new DSError(`'${node.method}' callback parameter must be '${StringifyType(itemType)}' (the list's item type), but got '${StringifyType(firstParamType)}'`);
                        }
                        // an optional second parameter is the item's index
                        const indexType = callbackType.type.params[1]?.type;
                        if (["find", "findIndex", "some", "every"].includes(node.method) && !DTypes.isAny(callbackType.type.returnType) && StringifyType(callbackType.type.returnType) !== "Bool") {
                            throw new DSError(`'${node.method}' callback must return a Bool, but returns '${StringifyType(callbackType.type.returnType)}'`);
                        }
                        if (indexType && INDEXED_CALLBACKS.includes(node.method)) {
                            if (callbackType.type.params.length > 2 || !CompareTypes(indexType, DTypes.resolve("Int"))) {
                                throw new DSError(`'${node.method}' callback takes the item and optionally its index (Int), but got '${StringifyType(callbackType)}'`);
                            }
                            const [self, fn] = methodDef.params;
                            if (DTypes.isFunction(fn.type)) {
                                const params = [...fn.type.type.params, { name: "index", type: DTypes.resolve("Int") }];
                                methodDef = { ...methodDef, params: [self, { ...fn, type: { ...fn.type, type: { ...fn.type.type, params } } }] };
                            }
                        }
                    }
                }
                // the objects in a result are the list's own: const ones stay const
                const self = DTypes.isList(object.type) && holdsObject(object.type.type.itemType)
                    ? { ...object.type, type: { ...object.type.type, itemType: inherit(object.type, object.type.type.itemType) } }
                    : object.type;
                if (methodDef.inferReturnTypeFromSelf) {
                    methodDef = { ...methodDef, returnType: methodDef.inferReturnTypeFromSelf(self) };
                } else if (methodDef.inferReturnType) {
                    const fnReturnType = callbackType && DTypes.isFunction(callbackType)
                        ? callbackType.type.returnType
                        : undefined;
                    if (!fnReturnType || DTypes.isAny(fnReturnType)) {
                        throw new DSError(`'${node.method}' requires a typed callback - the return type must be known (add '-> Type' on the lambda)`);
                    }
                    methodDef = { ...methodDef, returnType: methodDef.inferReturnType(self, fnReturnType) };
                }
                const minParams = DTypes.minParams(methodDef);
                const maxParams = methodDef.params.length;
                if (args.length < minParams || args.length > maxParams) {
                    throw new DSError(`'${node.method}' expects ${minParams === maxParams ? minParams : `${minParams}-${maxParams}`} arguments, got ${args.length - 1}`);
                }
                CheckArgumentTypes(args, methodDef.params, node.method);
                // the callback runs on the handler's thread
                if (node.method === "onFinish") this.escapes(args[1]);
                if (DTypes.isList(object.type) && searches) {
                    const item = object.type.type.itemType;
                    const opaque = DTypes.isFunction(item) || (DTypes.isClass(item) && /^Daisy::(Threads::Handler|Channel|Signal)</.test(item.type.name));
                    if (opaque) throw new DSError(`'${node.method}' cannot compare '${StringifyType(item)}', use findIndex()`);
                    checkItem(item, args[1].type, node.method);
                }
                if (DTypes.isList(object.type) && stores) {
                    const value = args[itemArg! + 1];
                    this.into(node.object, this.origins(node.args[itemArg!]), value.type);
                    checkItem(object.type.type.itemType, value.type, node.method);
                    requireShared(object.type.type.itemType, value.type, `'${node.method}'`);
                    rejectSharedCopied(value.type, `pushed into a list`);
                    rejectStoredGlobal(value.type);
                    rejectConst(object.type.type.itemType, value.type, `'${node.method}'`);
                    if (isShared || object.locked) this.escapes(value);
                    else carry(object.type.type.itemType, value.type);
                }
                return Generator.Expressions.methodCall(object, methodDef, args, methodDef);
            }
            // Callable field: struct field whose type is Function<...>
            if (DTypes.isStruct(object.type)) {
                let structType = object.type;
                if (Object.keys(structType.type.properties).length === 0)
                    structType = DTypes.resolve(structType.type.name) as typeof structType;
                const fieldType = DTypes.getProperties(structType)[node.method];
                if (fieldType && DTypes.isFunction(fieldType)) {
                    this.graphEdge('call', undefined, node.method);
                    args = orderArgs(args, { ...fieldType.type, positional: true }, node.method);
                    rejectConstArgs(args, fieldType.type.params, node.method);
                    args.forEach((a, i) => fieldType.type.params[i] && requireShared(fieldType.type.params[i].type, a.type, `Argument ${i + 1} of '${node.method}'`));
                    const argsStr = CallArgs(args, fieldType.type.params, a => Plain(a).name).join(", ");
                    return TypeString(fieldType.type.returnType, `${Unwrap(object)}.${node.method}(${argsStr})`);
                }
            }
            throw new DSError(`Cannot call method "${node.method}" on non-class type "${StringifyType(object.type)}"`);
        }
        checkNarrowed(object.type, `call '${node.method}' on`);

        const methodDef = object.type.type.methods?.[node.method];
        if (!methodDef) {
            if (DTypes.isFuture(object.type) && DTypes.getPseudomethods(DTypes.resolve("String"))![node.method]) rejectFuture(object.type);
            throw new DSError(`Method '${node.method}' not found on class '${object.type.type.name}'`);
        }
        // a module's functions are called like any other function
        if (object.type.type.globals) return this.callFunction(methodDef, args);
        const pipe = /^Daisy::(Threads::Handler|Channel)</.exec(object.type.type.name)?.[1];
        if (pipe && (node.method === 'send' || node.method === 'receive')) {
            const channel = pipe === 'Channel' ? node.object.type === 'Identifier' ? node.object.name : undefined : undefined;
            this.graphEdge(node.method, undefined, undefined, { handle: object.type.type.spawned, channel });
        }
        // Signal.notify and the like hand the value to whoever waits
        args.forEach((a, i) => this.leaves(node.args[i], a.type, `'${node.method}'`));
        checkConstReceiver(object, methodDef);

        if (methodDef.isPseudomethod && methodDef.params[0]?.name === "self") {
            args.unshift({ ...object, name: Unwrap(object) });
        }
        args = orderArgs(args, methodDef, node.method);

        const minParams = DTypes.minParams(methodDef);
        const maxParams = methodDef.params.length;

        if (args.length < minParams || args.length > maxParams) {
            throw new DSError(`Method '${node.method}' expects ${minParams === maxParams ? minParams : `${minParams}-${maxParams}`} arguments, got ${args.length}`);
        }

        CheckArgumentTypes(args, methodDef.params, node.method);
        if (DTypes.isChannel(object.type) && node.method === "send") {
            const [value] = args, item = methodDef.params[0].type;
            const local = localClassIn(value.type);
            if (local) throw new DSError(`'send' was given ${local}, which cannot go to another thread`);
            const unshared = unsharedObject(value.type);
            if (unshared) throw new DSError(`'send' was given a '${unshared}' object that is not shared: only 'const' or 'shared' objects can go to another thread`);
            this.escapes(value);
            requireShared(item, value.type, `'send'`);
            rejectStoredGlobal(value.type);
            rejectConst(item, value.type, `'send'`);
        }

        // `x!` names x for its error message: a plain C string, no String is built on every read
        if (DTypes.isOptional(object.type) && node.method === 'get' && node.args[0]?.type === 'StringLiteral') {
            args[0] = { ...args[0], name: JSON.stringify(node.args[0].value) };
        }
        const result = DTypes.isOptional(object.type) && object.type.wrapType === "shared"
            ? Generator.Expressions.sharedOptional(object, node.method, args, methodDef.returnType)
            : Generator.Expressions.methodCall(object, methodDef, args, methodDef);
        // x! of a const T? is const too
        return DTypes.isOptional(object.type) ? keepConst({ ...result, type: inherit(object.type, result.type) }, args) : result;
    }

    visitFunctionCall(node: ast.FunctionCall): DTypes.TypedValue {
        if (node.self) this.scope.method_self(node.name);
        if (['cppInclude', 'cppFlags', 'cppFlagsFrom', 'cppCall', 'cppFunction'].includes(node.name)) this.usesCpp = true;
        if (node.name == 'cppInclude') {
            if (node.args.length != 1 || node.args[0].type != 'StringLiteral') {
                throw new DSError(`cppInclude() expects a single string literal argument`);
            }
            // relative to the file that includes it, like `import`, not to where bud was started
            const src = path.resolve(path.dirname(session.inputFileStack.getActive()), unescapeString((node.args[0] as ast.StringLiteral).value));
            // a .metal file is GPU code, for `bud --metal` only (see generator/metal.ts)
            if (src.endsWith('.metal')) return noneValue();
            this.localIncludes.push({ src, basename: path.basename(src) });
            this.includeCode += `#include "${src}"\n`;
            return noneValue();
        }
        else if (node.name == 'cppFlags' || node.name == 'cppFlagsFrom') {
            if (!node.args.length || node.args.some(a => a.type != 'StringLiteral')) {
                throw new DSError(`${node.name}() expects string literal arguments`);
            }
            const args = node.args.map(a => unescapeString((a as ast.StringLiteral).value));
            // ./ and ../ are files next to this .bud, like cppInclude (a .mm or .cpp to build in, say)
            const dir = path.dirname(session.inputFileStack.getActive());
            const resolved = args.map(a => /^\.\.?\//.test(a) ? path.resolve(dir, a) : a);
            if (node.name == 'cppFlags') this.cppFlags.push(...resolved);
            else this.cppFlagCommands.push(resolved);
            return noneValue();
        }
        else if (node.name == 'cpp') {
            if (node.args.length == 2) {
                const returnType = this.typeArg(node.args[0]) ?? this.visit(node.args[0]).type;
                const expr = unescapeString((node.args[1] as ast.StringLiteral).value);
                return { name: expr, type: returnType };
            }
            if (node.args.length != 1 || node.args[0].type != 'StringLiteral') {
                throw new DSError(`cpp() expects a string literal, or a return type followed by a string literal`);
            }
            const s = unescapeString((node.args[0] as ast.StringLiteral).value) + "\n";
            if (this.scope.inGlobalScope()) {
                this.includeCode += s;
                return noneValue();
            }
            // in a function or block: the code goes where the call is
            return TypeString(NONE, s);
        }
        else if (node.name == 'cppCall') {
            if (node.args.length < 2) {
                throw new DSError("cppCall needs at least two parameters (return type, then function name)");
            }
            const func: DTypes.Function = {
                returnType: this.typeArg(node.args[0]) ?? this.visit(node.args[0]).type,
                cname: (node.args[1] as ast.StringLiteral).value,
                params: [],
                name: ""
            };
            return Generator.Functions.call(func, node.args.slice(2).map(x => this.visit(x)));
        }
        else if (node.name == 'cppIdentifier') {
            if (node.args.length != 2) throw new DSError("Bad arguments");
            const type = this.typeArg(node.args[0]) ?? this.visit(node.args[0]).type;
            const name = unescapeString((node.args[1] as ast.StringLiteral).value);
            this.scope.variable_mark({ name, type });
            this.exports.push({ kind: 'variable', name, varType: type, cname: name }); // @todo shouldnt always export but for now
            return noneValue();
        }

        else if (node.name == 'cppFunction') {
            return this.declareCppFunction(node.args);
        }

        if (this.isFunctionVariable(node.name)) return this.visitExprCall(asExprCall(node));

        const func = this.findFunction(node);
        return this.callFunction(func, this.visitArgs(node.args));
    }

    // The type named in a cpp builtin's argument: `Int`, `None`, `cppType("std::tm")`, `MyStruct`
    private typeArg(node: ast.Expression): DTypes.Type | undefined {
        if (node.type === 'TypeRef') return DTypes.resolve(node.name);
        if (node.type === 'NoneExpr') return NONE;
        if (node.type === 'FunctionCall' && node.name === 'cppType' && node.args.length === 1 && node.args[0].type === 'StringLiteral') {
            return { kind: "struct", type: { name: node.args[0].value, properties: {} }, pureCppClass: true };
        }
        if (node.type !== 'Identifier') return undefined;
        // a module's own types are declared under its namespace. Unknown names resolve to an empty struct
        const names = this.namespace ? [`${this.namespace}::${node.name}`, node.name] : [node.name];
        return names.map(name => DTypes.resolve(name)).find(t => !DTypes.isStruct(t) || Object.keys(t.type.properties).length > 0);
    }

    // cppFunction(Float, "std::hypot", Float, Float) declares `hypot`
    private declareCppFunction(nodes: ast.Expression[]): DTypes.TypedValue {
        const target = nodes[1];
        if (target?.type !== 'StringLiteral' || !/^(::)?([A-Za-z_]\w*::)*[A-Za-z_]\w*$/.test(target.value)) {
            throw new DSError(`cppFunction expects a return type, a C++ function name in quotes, then the argument types`);
        }
        const types = nodes.filter((_, i) => i !== 1).map(node => {
            const type = this.typeArg(node);
            if (!type) throw new DSError(`cppFunction expects types, e.g. cppFunction(Int, "std::abs", Int)`);
            return type;
        });
        const [returnType, ...argTypes] = types;
        const name = target.value.split("::").at(-1)!;
        const params = argTypes.map((type, i): DTypes.TypedValue => ({ name: `__a${i}`, type }));
        this.markCppFunction(name, target.value, params, returnType, true);
        return noneValue();
    }

    private markCppFunction(name: string, target: string, params: DTypes.TypedValue[], returnType: DTypes.Type, positional = false) {
        if (this.scope.function_findType(name)) throw new DSError(`A function named '${name}' already exists`);
        // A typed lambda converts the C++ result to the declared type and picks one overload.
        // C++ types are forwarded by reference, so the function can modify them
        const signature = params.map(p => p.type.pureCppClass && !p.type.wrapType ? `auto &&${p.name}` : DTypes.toCppTypedValue(p)).join(", ");
        const cname = `[](${signature}) -> ${DTypes.toCpp(returnType)} { return ${target}(${params.map(p => p.name).join(", ")}); }`;
        this.scope.function_mark(name, { name, cname, params, returnType, positional });
    }

    // C++ names of `declare const`, for a later `export name`
    private declared = new Map<string, string>();

    visitDeclareStatement(node: ast.DeclareStatement): DTypes.TypedValue {
        if (!this.scope.inGlobalScope()) throw new DSError(`'declare' is only allowed at the top level`);
        checkNotMain(node.name);
        if (!/^(::)?([A-Za-z_]\w*::)*[A-Za-z_]\w*$/.test(node.target)) throw new DSError(`'${node.target}' is not a C++ name`);
        if (node.kind === 'def') {
            const params = node.params.map((p): DTypes.TypedValue => {
                if (!p.type) throw new DSError(`Parameter '${p.name}' of declared function '${node.name}' needs a type`);
                return { name: p.name, type: p.type };
            });
            if (!node.target.startsWith('Daisy::')) this.usesCpp = true;
            this.markCppFunction(node.name, node.target, params, node.valueType);
        } else {
            if (this.scope.variable_exists_local(node.name) || this.scope.variable_declaredGlobal(node.name)) throw new DSError(`Variable '${node.name}' is already declared in this scope`);
            // C++ constants often have a narrower type than the declared one, such as `int` for Int
            if (!node.target.startsWith('Daisy::')) this.usesCpp = true;
            const cname = DTypes.isPrimitive(node.valueType) ? `static_cast<${DTypes.toCpp(node.valueType)}>(${node.target})` : node.target;
            this.declared.set(node.name, cname);
            this.scope.variable_mark({ name: node.name, type: { ...node.valueType, const: true } }, true, cname);
        }
        return noneValue();
    }

    // `f(x, b: 2)` names the parameter, see orderArgs
    private visitArgs(nodes: ast.Expression[], immediate = false): DTypes.TypedValue[] {
        const visit = (node: ast.Expression) => immediate && node.type === 'LambdaExpr' ? this.visitLambdaExpr(node, true) : this.visit(node);
        return nodes.map(node => node.type === 'NamedArg' ? { ...visit(node.value), label: node.name, source: node.value } : { ...visit(node), source: node });
    }

    private callFunction(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
        if (func.overloads) func = pickOverload(func, args);
        if (func.def) this.graphEdge('call', func.def);
        const toParent = func.cname?.match(/^__DAISY_channel\.(send|receive)$/);
        if (toParent) this.graphEdge(toParent[1] as 'send' | 'receive', undefined);
        args = orderArgs(args, func, func.name);
        args.forEach((a, i) => {
            const param = (func.params[i] ?? func.params.at(-1))?.type;
            if (a && param?.kind === 'any' && param.text) this.graphPrinted(a.type);
        });
        const minParams = DTypes.minParams(func);
        const maxParams = func.params.length;

        if (args.length < minParams || (!func.variadic && args.length > maxParams)) {
            throw new DSError(`Function '${func.name}' expects ${minParams === maxParams ? minParams : `${minParams}-${maxParams}`} arguments, got ${args.length}`);
        }

        if (func.cname === "Daisy::deepCopy") {
            const t = args[0].type;
            // the objects are copied too, so the copy of a const one is not const
            if (holdsObject(t)) {
                const value = Plain(args[0]);
                return TypeString(mutable(value.type), `Daisy::copyObjects(${value.name})`);
            }
            if (!isNested(t)) throw new DSError(`'copy' takes a list, struct, optional or class object, not '${StringifyType(t)}'`);
            // a list or struct keeps referring to the objects in it
            if (constObject(t)) throw new DSError(`The copy would hold the same objects and lose their 'const'`);
            return Isolate(args[0]);
        }
        if (func.cname === "Daisy::shareCopy") {
            const t = args[0].type;
            const plainValue = DTypes.isPrimitive(t) || DTypes.isList(t) || DTypes.isOptional(t) || (DTypes.isStruct(t) && !t.pureCppClass);
            if (!plainValue || holdsObject(t)) throw new DSError(`'shareCopy' takes a number, String, Bool, list, struct or optional value, not '${StringifyType(t)}'`);
            if (constObject(t)) throw new DSError(`The copy would hold the same objects and lose their 'const'`);
            const type: DTypes.Type = { ...t, const: false, unsafe: false, wrapType: "shared" };
            return TypeString(type, `Daisy::NewShared(${Unwrap(Isolate(args[0]))})`);
        }
        const given = func.params.map((_, i) => !!args[i]);
        const passedIn = [...args];
        args = fillOptional(args, func.params);
        CheckArgumentTypes(args, func.params, func.name, func.variadic);
        if (func.instantiate) func = func.instantiate(args);
        this.objectArgs(func, passedIn);
        if (!func.cname || func.isValue || func.cname.endsWith("_Daisy_new")) rejectConstArgs(args, func.params, func.name);
        // builtins and C++ functions take plain values, see Generator.Functions.call
        if (!func.cname || func.isValue || func.cname.endsWith("_Daisy_new")) this.argHints(func, given, false);
        this.passed(func, args);

        const resolvedFunc = func.inferReturnTypeFromArgs
            ? { ...func, returnType: func.inferReturnTypeFromArgs(args) }
            : func;
        const result = markLocalResult(Generator.Functions.call(resolvedFunc, args), resolvedFunc, args);
        // a new object nothing else reaches: not given an unshared one to hold either
        return func.cname?.endsWith("_Daisy_new") ? { ...result, fresh: !passedIn.some((a, i) => a && (unsharedObject(args[i].type) || heldObject(a.type))) } : result;
    }

    visitExprCall(node: ast.ExprCall): DTypes.TypedValue {
        const callee = this.visit(node.callee);

        if (!DTypes.isFunction(callee.type)) {
            throw new DSError(`Cannot call non-function value of type '${StringifyType(callee.type)}'`);
        }

        let args = orderArgs(this.visitArgs(node.args), { ...callee.type.type, positional: true }, callee.name);
        const funcType = this.expandPack(callee.type.type, args.length);
        this.graphEdge('call', undefined, node.callee.type === 'Identifier' ? node.callee.name : undefined);
        args.forEach(a => a && this.leaves(a.source, a.type, "passing it to a function value"));

        const minParams = DTypes.minParams(funcType);
        const maxParams = funcType.params.length;
        if (args.length < minParams || (!funcType.variadic && args.length > maxParams)) {
            throw new DSError(`'${callee.name}' expects ${minParams === maxParams ? minParams : `${minParams}-${maxParams}`} arguments, got ${args.length}`);
        }

        args = fillOptional(args, funcType.params);
        CheckArgumentTypes(args, funcType.params, funcType.name || callee.name, funcType.variadic);
        rejectConstArgs(args, funcType.params, callee.name);
        const argsStr = CallArgs(args, funcType.params, (a, i) => funcType.params[i]?.type.wrapType === "shared" ? a.name : Plain(a).name).join(", ");
        return TypeString(funcType.returnType, `${callee.name}(${argsStr})`);
    }

    // immediate: the lambda cannot outlive the statement. Any other one may be stored, returned or spawned
    visitLambdaExpr(node: ast.LambdaExpr, immediate = false): DTypes.TypedValue {
        const fieldUses = this.fieldUses;
        const localCaptures = this.localCaptures;
        const outerCapture = this.captured;
        this.captured = undefined;
        const items = immediate ? this.items : undefined;
        this.items = undefined;
        this.scope.enter(immediate ? ScopeType.If : ScopeType.Lambda);
        node.params.forEach((p, i) => {
            const type: DTypes.Type = p.type ?? { kind: 'any' };
            if (isPlainParam(type)) throw new DSError(holdsObject(type)
                ? `lambda parameter '${p.name}' is a class object, mark it 'const' to only read it or 'shared' to change it`
                : `lambda parameter '${p.name}' is a copy, mark it 'const' to only read it or 'shared' to change the caller's value`);
            const item = items && (!items.last || i === node.params.length - 1) && (isNested(type) || holdsObject(type)) && !type.sharedObject;
            const marked = item ? { ...type, root: items.root, ...(items.view && { const: true, globalView: true }) } : type;
            if (item && reads(items.from)) this.marks.set(marked, items.from);
            this.scope.variable_mark({ name: p.name, type: marked });
        });
        // a stored lambda runs later, outside the locks and checks around it
        const outerFlow = this.flowState();
        if (!immediate) this.freshFlow();
        let body: DTypes.TypedValue;
        try { body = this.visit(node.body); }
        finally { this.setFlowState(outerFlow); }
        if (!immediate) this.lambdaOrigins.set(node, this.origins(node.body, new Set(), true));
        this.scope.exit();
        if (node.returnType) body = Widen(body, node.returnType);
        if (node.returnType && !CompareTypes(body.type, node.returnType)) {
            throw new DSError(`Lambda body returns '${StringifyType(body.type)}' but declared return type is '${StringifyType(node.returnType)}'`);
        }
        // a stored lambda that uses its object's fields or methods keeps the object alive
        // shortcut: not in a field initializer (no shared_from_this yet), so such a lambda must not outlive its object
        const usesObject = this.scope.findParentScope(ScopeType.Function) && this.currentClass && (this.fieldUses !== fieldUses || body.name.includes("this->"));
        const capture = immediate ? "&" : usesObject ? "=, this, __keep = this->shared_from_this()" : "=";
        const lambda = Generator.Expressions.lambda(node.params, Plain(Detach(body)), capture, node.returnType);
        // shortcut: the mark lives on the lambda's type, so a lambda passed through a plain Function parameter loses it, track captures by value if that matters
        const local = this.localCaptures !== localCaptures || (usesObject && this.currentClass?.local);
        // the object a method's lambda keeps alive may not be shared
        const holds = this.captured ?? (usesObject ? this.currentClass!.name : undefined);
        this.captured = outerCapture ?? this.captured;
        if (constObject(body.type) && !node.returnType?.const) throw new DSError(`This lambda returns a const object${body.type.globalView ? " (a global read inside a function)" : ""}, which the caller could change`);
        return DTypes.isFunction(lambda.type) && (local || holds)
            ? { ...lambda, type: { ...lambda.type, type: { ...lambda.type.type, ...(local && { local: true }), ...(holds && { holds }) } } }
            : lambda;
    }

    // `a if cond else b`: both sides have one type, a None side takes the other side's T?
    // shortcut: a list or struct result is a reference to the chosen side, but parameter write tracking
    // (aliases) does not follow it. Track it if `let l = p if c else q` then `l.push()` must warn for p
    visitTernaryExpr(node: ast.TernaryExpr): DTypes.TypedValue {
        const condition = Plain(this.visit(node.condition));
        if (!DTypes.isPrimitive(condition.type) || condition.type.type !== DTypes.Primitive.Bool) {
            throw new DSError(`The condition of 'if ... else' must be a Bool, got '${StringifyType(condition.type)}'`);
        }
        let then = Plain(this.visit(node.then));
        let otherwise = Plain(this.visit(node.otherwise));
        const isNone = (v: DTypes.TypedValue) => DTypes.isPrimitive(v.type) && v.type.type === DTypes.Primitive.None;
        const optional = DTypes.isOptional(then.type) ? then.type
            : DTypes.isOptional(otherwise.type) ? otherwise.type
            : isNone(otherwise) && !isNone(then) ? DTypes.resolveGeneric("Optional", then.type)
            : isNone(then) && !isNone(otherwise) ? DTypes.resolveGeneric("Optional", otherwise.type)
            : undefined;
        if (optional) {
            then = Widen(then, optional);
            otherwise = Widen(otherwise, optional);
        }
        const same = (() => { try { return CompareTypes(then.type, otherwise.type); } catch { return false; } })();
        if (!same) throw new DSError(`Both sides of 'if ... else' must have the same type, got '${StringifyType(then.type)}' and '${StringifyType(otherwise.type)}'`);
        return keepConst(TypeString(then.type, `(${Unwrap(condition)} ? ${then.name} : ${otherwise.name})`), [then, otherwise]);
    }

    visitIsExpr(node: ast.IsExpr): DTypes.TypedValue {
        const value = Plain(this.visit(node.expression));
        if (!DTypes.isUnion(value.type)) throw new DSError(`'is' asks which type a union holds, but this is a '${StringifyType(value.type)}'`);
        const member = value.type.typeArgs!.find(m => StringifyType(m) === StringifyType(node.varType));
        if (!member) throw new DSError(`A '${StringifyType(value.type)}' never holds a '${StringifyType(node.varType)}'`);
        return TypeString(DTypes.resolve("Bool"), `${value.name}.is<${DTypes.toCpp(member)}>()`);
    }

    // `if (x is T):`, for a local x the block does not assign (as narrowable): then x can be read as the T
    private unionTest(condition: ast.Expression): { name: string; member: DTypes.Type; union: DTypes.Type; cname: string } | undefined {
        if (condition.type === 'GroupExpr') condition = condition.expression;
        if (condition.type !== 'IsExpr' || condition.expression.type !== 'Identifier' || condition.expression.self) return;
        const name = condition.expression.name;
        if (this.scope.function_findType(name) || this.scope.variable_isField(name)) return;
        const union = this.scope.variable_find(name);
        const member = DTypes.isUnion(union) && union.typeArgs!.find(m => StringifyType(m) === StringifyType((condition as ast.IsExpr).varType));
        const deferred = this.scope.findParentScope(ScopeType.Function) || this.scope.findParentScope(ScopeType.Lambda);
        if (!member || (deferred && this.scope.variable_resolvesFromGlobal(name))) return;
        return { name, member, union, cname: this.scope.variable_cname(name) };
    }

    // names the member of a union in the scope just entered. Read only: the union itself does not change
    private narrowUnion(test: { name: string; member: DTypes.Type; cname: string }) {
        const type: DTypes.Type = { ...test.member, const: true, ...(DTypes.isStruct(test.member) && { wrapType: "local" as const }) };
        const cname = `${test.cname}.as<${DTypes.toCpp(test.member)}>()`;
        this.narrowedNames.add(cname);
        this.scope.variable_mark({ name: test.name, type }, false, cname);
    }

    visitBinaryOp(node: ast.BinaryOp): DTypes.TypedValue {
        // keep the tree's grouping: C++ precedence differs from ours (e.g. `==` against `<`)
        const operand = (child: ast.Expression) => {
            const value = this.visit(child);
            return child.type === 'BinaryOp' ? { ...value, name: `(${value.name})` } : value;
        };
        const left = operand(node.left);
        // `floats + [1]`: a literal is built as the list it joins
        const right = node.op === '+' && node.right.type === 'ListLiteral' && DTypes.isList(left.type)
            ? this.visitListLiteral(node.right, left.type) : operand(node.right);
        checkOptionalOperands(left.type, node.op, right.type);
        if (node.op !== '&&' && node.op !== '||') for (const side of [left, right]) checkNarrowed(side.type, `use '${node.op}' on`);
        if (node.op === '+' && (DTypes.isList(left.type) || DTypes.isList(right.type))) return this.joinLists(left, right);
        if (this.checking) checkOperands(left.type, node.op, right.type);
        else checkStringPlusNumber(left.type, node.op, right.type);
        checkComparable(left.type, node.op);
        const result = Generator.Expressions.binaryOp(left, node.op, right);
        // `x + n` or `x - n` on a shared Int, see Statements.assignment
        const isInt = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type === DTypes.Primitive.Integer;
        if ((node.op === '+' || node.op === '-') && left.type.wrapType === 'shared' && isInt(left.type) && isInt(right.type) &&
            !right.type.wrapType && (node.right.type === 'IntegerLiteral' || node.right.type === 'Identifier')) {
            return { ...result, step: { head: left.name, by: node.op === '+' ? right.name : `-${right.name}` } };
        }
        if (node.op !== '+' || !DTypes.isPrimitive(left.type) || left.type.type !== DTypes.Primitive.String) return result;
        // the parts of a String chain `a + b + c`, see Statements.assignment
        return { ...result, concat: [...(left.concat ?? [left.name]), right.name] };
    }

    private joinLists(left: DTypes.TypedValue, right: DTypes.TypedValue): DTypes.TypedValue {
        if (!DTypes.isList(left.type) || !DTypes.isList(right.type)) throw new DSError(`Operator '+' cannot be used with '${StringifyType(left.type)}' and '${StringifyType(right.type)}': a list is joined with a list, write [x] to add one item`);
        const item = left.type.type.itemType, other = right.type.type.itemType;
        const named = (t: DTypes.Type) => StringifyType({ ...t, wrapType: undefined, const: false });
        const fits = DTypes.isPrimitive(item) ? named(item) === named(other) || (DTypes.isFloat(item) && DTypes.isInteger(other)) : CompareTypes(other, item);
        if (!fits) throw new DSError(`Cannot join '${StringifyType(left.type)}' and '${StringifyType(right.type)}': the items must be of one type`);
        requireShared(left.type, right.type, `The right side of '+'`);
        rejectStoredGlobal(left.type);
        rejectStoredGlobal(right.type);
        carry(item, other);
        return keepConst(Generator.Expressions.listJoin(left, right, item.const ? { ...item, const: false } : item), [left, right]);
    }

    // `task()` where task is a variable holding a function
    private isFunctionVariable(name: string): boolean {
        return !this.scope.function_findType(name) && this.scope.variable_exists(name) && DTypes.isFunction(this.scope.variable_find(name));
    }

    // Resolves any call-expression node to its function definition + evaluated args.
    private resolveCallTarget(node: ast.Expression): { func: DTypes.Function; args: DTypes.TypedValue[]; object?: DTypes.Type; fresh?: boolean } {
        if (node.type === 'FunctionCall' && this.isFunctionVariable(node.name)) node = asExprCall(node);

        if (node.type === 'FunctionCall') {
            const func = this.findFunction(node);
            const args = this.visitArgs(node.args);
            return { func, args };
        }

        if (node.type === 'MethodCall' && isThreadField(node.object, 'children')) {
            return { func: childrenMethod(node.method), args: this.visitArgs(node.args) };
        }

        if (node.type === 'MethodCall' && isThreadField(node.object, 'parent')) {
            return { func: this.parentMethod(node.method), args: this.visitArgs(node.args) };
        }

        if (node.type === 'MethodCall' && this.isSuper(node.object)) {
            return { func: this.superMethod(node.method), args: this.visitArgs(node.args) };
        }

        if (node.type === 'MethodCall') {
            const object = this.visit(node.object);
            const args = this.visitArgs(node.args);

            if (DTypes.isUserClass(object.type)) {
                const method = this.objectMethod(node.object, object, node.method);
                return { func: { ...method, returnType: handedOut(object.type, method.returnType) }, args, object: object.type, fresh: object.fresh };
            }

            if (DTypes.isClass(object.type)) {
                checkNarrowed(object.type, `call '${node.method}' on`);
                const methodDef = object.type.type.methods?.[node.method];
                if (!methodDef) throw new DSError(`Method '${node.method}' not found on '${object.type.type.name}'`);
                return { func: methodDef, args };
            }

            if (DTypes.isStruct(object.type)) {
                let structType = object.type;
                if (Object.keys(structType.type.properties).length === 0)
                    structType = DTypes.resolve(structType.type.name) as typeof structType;
                const fieldType = DTypes.getProperties(structType)[node.method];
                if (fieldType && DTypes.isFunction(fieldType)) {
                    const syntheticFunc: DTypes.Function = {
                        ...fieldType.type,
                        positional: true,
                        isValue: true,
                        cname: `${Unwrap(object)}.${node.method}`,
                        name: `${object.name}.${node.method}`,
                    };
                    return { func: syntheticFunc, args };
                }
            }

            const pm = DTypes.getPseudomethods(object.type);
            const methodDef = pm?.[node.method];
            if (!methodDef) throw new DSError(`Pseudomethod '${node.method}' not found on '${StringifyType(object.type)}'`);
            checkConstReceiver(object, methodDef);
            if (methodDef.mutates) this.warnFieldWrite(node.object);
            return { func: methodDef, args: [object, ...args] };
        }

        if (node.type === 'ExprCall') {
            const callee = this.visit(node.callee);
            const args = this.visitArgs(node.args);

            if (!DTypes.isFunction(callee.type)) {
                throw new DSError(`Cannot spawn non-function value of type '${StringifyType(callee.type)}'`);
            }

            const syntheticFunc: DTypes.Function = {
                ...this.expandPack(callee.type.type, args.length),
                positional: true,
                isValue: true,
                cname: callee.name,
                name: callee.name,
            };
            return { func: syntheticFunc, args };
        }

        throw new DSError("Spawn requires a call expression");
    }

    // A spawned method takes no object lock, so it may only change shared fields
    private checkSpawnedMethod(call: ast.Expression, func: DTypes.Function, object?: DTypes.Type, fresh?: boolean) {
        // `spawn Worker().run()`: nothing else has the new object
        if (fresh) return;
        const name = call.type === 'MethodCall' ? call.method : (call as ast.FunctionCall).name;
        // on this object or one of its class: whether it is shared is not known here
        if (!object) {
            const parent = call.type === 'MethodCall';
            const cls = parent ? this.currentClass!.parent! : this.currentClass!;
            this.atEnd(() => changesObject(cls, name, parent, new Set(), true) && `'${name}' cannot be spawned: it changes a field that is not shared, and a spawned method takes no lock`);
            return;
        }
        if (object.const && !object.globalView) return; // objectMethod already rejects a changing method

        const cls = (object as Extract<DTypes.Type, { kind: "class" }>).type;
        if (!object.sharedObject) throw new DSError(`'${func.receiver!.replaceAll('.get()', '').replace('::_Daisy_new', '')}' is not shared: only 'const' or 'shared' objects can go to another thread`);
        this.atEnd(() => writesPlain(cls, name) && `'${name}' cannot be spawned: it changes a field that is not shared, and a spawned method takes no lock`);
    }

    // `list.parallelMap(fn)` is `spawn fn(item)` for every item, then `await` of them all: checked as that spawn
    private parallelMap(list: DTypes.TypedValue, args: ast.Expression[]): DTypes.TypedValue {
        const fn = args.length === 1 && args[0].type === 'Identifier' ? args[0] : undefined;
        if (!fn) throw new DSError(`'parallelMap' takes the name of one function, like jobs.parallelMap(work). For extra arguments spawn in a loop or a map lambda`);
        const item = DTypes.isList(list.type) ? list.type.type.itemType : NONE;
        const line = fn.line;
        this.scope.enter(ScopeType.While);
        this.scope.variable_mark({ name: "__pm_item", type: holdsObject(item) ? inherit(list.type, item) : asLocal(inherit(list.type, item)) });
        const spawned = this.visitSpawnExpr({ type: 'SpawnExpr', line, expression: { type: 'FunctionCall', name: fn.name, args: [{ type: 'Identifier', name: "__pm_item", line }], line } });
        this.scope.exit();
        const result = (spawned.type as Extract<DTypes.Type, { kind: "class" }>).type.methods!.await.returnType;
        const type: DTypes.Type = DTypes.toCpp(result) === "void" ? NONE : { ...DTypes.resolveGeneric("List", result), wrapType: "local" };
        return TypeString(type, `Daisy::Threads::parallelMap(${Unwrap(Plain(list))}, [&](const auto &__pm_item) { return ${spawned.name}; })`);
    }

    // `spawn f` with no call is `lam(a, b): spawn f(a, b)`, over the parameters `f` requires
    private spawner(name: string, line?: number): DTypes.TypedValue {
        const type: DTypes.Type | undefined = this.scope.variable_exists(name) ? this.scope.variable_find(name) : this.scope.function_findType(name);
        if (!type || !DTypes.isFunction(type)) throw new DSError(`Cannot spawn '${sourceName(name)}', it is not a function`);
        const func = type.type;
        const params = func.params.slice(0, DTypes.minParams(func));
        if (func.overloads || func.instantiate || params.some(p => p.type.kind === 'any')) {
            throw new DSError(`'spawn ${sourceName(name)}' needs one set of typed parameters, write a lambda: lam(const T x): spawn ${sourceName(name)}(x)`);
        }
        // a copied parameter is only read here, the spawn takes its own copy
        const lambdaParams = params.map((p, i) => ({ name: `__sp${i}`, type: isPlainParam(p.type) ? { ...p.type, const: true } : p.type }));
        const args: ast.Expression[] = lambdaParams.map(p => ({ type: 'Identifier', name: p.name, line }));
        return this.visitLambdaExpr({ type: 'LambdaExpr', line, params: lambdaParams, body: { type: 'SpawnExpr', line, expression: { type: 'FunctionCall', name, args, line } } });
    }

    visitSpawnExpr(node: ast.SpawnExpr): DTypes.TypedValue {
        if (node.expression.type === 'Identifier') return this.spawner(node.expression.name, node.line);
        const target = this.resolveCallTarget(node.expression);
        let { func } = target;
        if (func.overloads) func = pickOverload(func, target.args);
        if (func.isValue) this.graphEdge('spawn', undefined, node.expression.type === 'ExprCall' && node.expression.callee.type !== 'Identifier' ? undefined : func.name);
        else if (func.def) this.graphEdge('spawn', func.def);
        let args = orderArgs(target.args, func, func.name);
        if (func.noSpawn) throw new DSError(`'${func.name}' cannot be spawned: it only makes sense on the calling thread, call it directly`);
        if (func.local) throw new DSError(`'${sourceName(func.name)}' uses a local object, so it cannot be spawned, call it directly`);
        const localResult = localClassIn(func.returnType);
        if (localResult) throw new DSError(`'${sourceName(func.name)}' returns ${localResult}, so it cannot be spawned`);
        if (func.isValue) this.escapes({ name: func.name, type: { kind: "function", type: func } });
        args.forEach(arg => arg && this.escapes(arg));
        args.forEach((arg, i) => {
            const local = arg && localClassIn(arg.type);
            if (local) throw new DSError(`Argument ${i + 1} of '${sourceName(func.name)}' holds ${local}, which cannot be passed to another thread`);
            const object = arg && unsharedObject(arg.type);
            if (object) throw new DSError(`Argument ${i + 1} of '${sourceName(func.name)}' holds a '${object}' object that is not shared: only 'const' or 'shared' objects can go to another thread`);
        });
        if (func.receiver) this.checkSpawnedMethod(node.expression, func, target.object, target.fresh);
        if (node.expression.type === 'MethodCall' && target.object) this.leaves(node.expression.object, target.object, "spawning its method");

        const minParams = DTypes.minParams(func);
        const maxParams = func.params.length;
        if (args.length < minParams || args.length > maxParams) {
            throw new DSError(`'${func.name}' expects ${minParams === maxParams ? minParams : `${minParams}-${maxParams}`} arguments, got ${args.length}`);
        }
        const given = func.params.map((_, i) => !!args[i]);
        const passedIn = [...args];
        args = fillOptional(args, func.params);
        CheckArgumentTypes(args, func.params, func.name);
        if (!func.cname || func.isValue || func.cname.endsWith("_Daisy_new")) rejectConstArgs(args, func.params, func.name);
        if (!func.cname || func.isValue) this.argHints(func, given, true);
        const instance = func.instantiate?.(args) ?? func;
        this.objectArgs(instance, passedIn);

        const spawned = Generator.Functions.spawn(instance, args);
        if (DTypes.isClass(spawned.type)) spawned.type.type.spawned = func.def;
        return spawned;
    }

    visitFieldAccess(node: ast.FieldAccess, setterValue?: DTypes.TypedValue): DTypes.TypedValue {
        const isId = isThreadField(node, 'id');
        if (isId || isThreadField(node, 'cancelled')) {
            if (setterValue) throw new DSError(`'thread.${node.field}' is read-only`);
            return isId
                ? TypeString(DTypes.resolve("Integer"), "Daisy::Threads::threadId()")
                : TypeString(DTypes.resolve("Bool"), "Daisy::Threads::threadCancelled()");
        }

        const rawObject = this.visit(node.object);
        const field = node.field;

        // Re-resolve struct types - the AST may hold a forward-reference with empty properties
        // from parse time (before visitTypeDef ran and called DTypes.declare).
        let objectType = rawObject.type;
        if (DTypes.isStruct(objectType) && Object.keys(objectType.type.properties).length === 0) {
            const fresh = DTypes.resolve(objectType.type.name);
            objectType = { ...fresh, wrapType: objectType.wrapType, const: objectType.const, unsafe: objectType.unsafe };
        }
        const object = { ...rawObject, type: objectType };
        checkNarrowed(object.type, `read '${field}' of`);

        if (DTypes.isUserClass(object.type)) {
            throw new DSError(`Cannot access '${field}' on '${StringifyType(object.type)}': fields are private to the class, add a method`);
        }

        // `list.length` for `list.length()`: say it is a method rather than that the type has no fields
        const isMethod = (DTypes.isPrimitive(object.type) || DTypes.isList(object.type)) ? DTypes.getPseudomethods(object.type)?.[field]
            : DTypes.isClass(object.type) && !object.type.type.globals ? object.type.type.methods?.[field] : undefined;
        if (isMethod && !setterValue) throw new DSError(`'${field}' is a method of '${StringifyType(object.type)}', call it with ${field}(...)`);

        const properties = DTypes.getProperties(object.type);

        if (!(field in properties)) {
            throw new DSError(`Field "${field}" does not exist on type "${StringifyType(object.type)}"`);
        }

        const found = properties[field];

        // A module's variables are C++ globals, not members
        if (DTypes.isClass(object.type) && object.type.type.globals && !setterValue) return TypeString(found, object.type.type.globals[field]);

        if (setterValue && object.type.const) {
            throw new DSError(`Cannot mutate field '${field}' of const '${object.name}'`);
        }

        if (setterValue) setterValue = Widen(setterValue, found);
        if (setterValue && !CompareTypes(setterValue.type, found)) {
            throw new DSError(`Field "${field}" expects type "${StringifyType(found)}" but was given "${StringifyType(setterValue.type)}"`);
        }

        return Generator.Expressions.propertyAccess(object, field, inherit(object.type, found), setterValue);
    }

    visitIndexAccess(node: ast.IndexAccess, setterValue?: DTypes.TypedValue): DTypes.TypedValue {
        const object = this.visit(node.object);
        const index = this.visit(node.index);

        if (!DTypes.isList(object.type)) {
            throw new DSError(`"${object.name}" is of type "${StringifyType(object.type)}", and is not a list`);
        }

        if (!DTypes.isInteger(index.type)) {
            throw new DSError(`Index is of type "${StringifyType(index.type)}", but must be an Integer`);
        }

        const itemType = object.type.type.itemType;

        if (setterValue && object.type.const) {
            throw new DSError(`Cannot assign to an element of const '${object.name.replaceAll('.get()', '')}'`);
        }

        if (setterValue) setterValue = Widen(setterValue, itemType);
        if (setterValue) requireShared(itemType, setterValue.type, 'This list');
        if (setterValue && !CompareTypes(setterValue.type, itemType)) {
            throw new DSError(`List expects type "${StringifyType(itemType)}" but setting with type "${StringifyType(setterValue.type)}"`);
        }

        return Generator.Expressions.arrayIndex(object, inherit(object.type, itemType), index, setterValue);
    }

    // expected: the declared list type, so each entry is checked against its item type
    visitListLiteral(node: ast.ListLiteral, expected?: DTypes.Type): DTypes.TypedValue {
        if (node.elements.length === 0) {
            throw new DSError(`An empty list needs a type, e.g. let List<Integer> a = []`);
        }
        const itemType = expected && DTypes.isList(expected) ? expected.type.itemType : undefined;
        let anyConst = false; // taken before a const list or struct entry is copied
        let entries = node.elements.map(arg => arg.type === 'ListLiteral' && itemType && DTypes.isList(itemType)
            ? this.visitListLiteral(arg, itemType)
            : (() => { const value = this.visit(arg); this.itemHint(arg, value); rejectSharedCopied(value.type, `put in a list`); rejectStoredGlobal(value.type); anyConst ||= constObject(value.type); return Plain(Detach(value)); })());
        anyConst ||= entries.some(x => constObject(x.type));
        // `[1, 2.5]` is a List<Float>
        const target = itemType ?? entries.find(x => DTypes.isFloat(x.type))?.type;
        if (target) entries = entries.map(x => Widen(x, target));
        // an Int literal in a List<Byte> is a Byte, or the list would be built as List<Int>
        if (itemType && StringifyType({ ...itemType, wrapType: undefined, const: false }) === "Byte") {
            entries = entries.map(x => DTypes.isInteger(x.type) ? TypeString(itemType, `static_cast<Daisy::Byte>(${Unwrap(x)})`) : x);
        }

        // objects are built as the declared class, or the nearest parent all of them share: [Dog(), Cat()] is a List<Animal>
        let asClass: DTypes.Type | undefined = itemType && DTypes.isUserClass(itemType) ? { ...itemType, wrapType: undefined } : undefined;
        if (itemType) {
            const bad = entries.find(x => !CompareTypes(x.type, itemType));
            if (bad) throw new DSError(`expected ${StringifyType(itemType)}, found ${StringifyType(bad.type)} in list literal`);
        } else {
            asClass = sharedParent(entries.map(x => x.type));
            const referenceType = asClass ?? entries[0].type;
            const foundDifferent = entries.findIndex(x => !CompareTypes(x.type, referenceType));
            if (foundDifferent != -1) {
                throw new DSError(`Entry number [${foundDifferent}] is of type "${StringifyType(entries[foundDifferent].type)}" but expected a "${StringifyType(referenceType)}"`);
            }
        }

        if (itemType) entries.forEach(x => requireShared(itemType, x.type, 'A list entry'));
        const marked = entries.find(x => heldObject(x.type));
        if (marked) carry(itemType ?? entries[0].type, marked.type);
        // the list holds shared objects only if every entry is one
        if (!itemType && DTypes.isUserClass(entries[0].type)) {
            const all = entries.every(x => x.type.sharedObject);
            asClass = { ...(asClass ?? entries[0].type), wrapType: undefined, sharedObject: all };
        } else if (asClass) asClass = { ...asClass, sharedObject: itemType!.sharedObject };

        const list = Generator.Expressions.arrayLiteral(entries, asClass);
        // const objects put in stay const
        if (!anyConst || !DTypes.isList(list.type)) return list;
        return { ...list, type: { ...list.type, type: { ...list.type.type, itemType: { ...list.type.type.itemType, const: true } } } };
    }

    visitGenList(node: ast.GenList): DTypes.TypedValue {
        if (DTypes.isUserClass(node.itemType)) throw new DSError(`genlist cannot create class objects, push constructed ones instead`);
        const size = this.visit(node.size);
        return Generator.Expressions.genList(node.itemType, Unwrap(size));
    }

    visitAssignmentExpr(node: ast.AssignmentExpr): DTypes.TypedValue {
        const readsFrom = this.reads.length;
        let value = this.visit(node.value);
        const valueFlow = this.flow(readsFrom, true);
        this.warnFieldWrite(node.target);
        if (node.target.type === 'Identifier' && this.scope.variable_exists(node.target.name)) {
            const type = this.scope.variable_find(node.target.name, node.target.self);
            if (DTypes.isUserClass(type) && type.sharedObject) throw new DSError(`'${node.target.name}' is a shared object, other threads use it: it cannot be given another one`);
        }
        if (node.target.type !== 'Identifier') rejectStoredGlobal(value.type);
        const given = value.type; // before a const list or struct is copied
        this.into(node.target, this.origins(node.value), given);
        value = this.assigned(node.value, value, node.target.type === 'Identifier' ? node.target.name : undefined, node.target);

        if (node.target.type === 'IndexAccess') {
            const list = this.visit(node.target.object).type;
            rejectConst(NONE, given, 'An element of this list');
            if (list.wrapType === "shared") this.escapes(value);
            else if (DTypes.isList(list)) carry(list.type.itemType, value.type);
            return this.visitIndexAccess(node.target, Plain(value));
        }

        if (node.target.type === 'FieldAccess') {
            const owner = this.visit(node.target.object).type;
            rejectConst((DTypes.isStruct(owner) && owner.type.properties[node.target.field]) || NONE, given, `'${node.target.field}'`);
            if (owner.wrapType === "shared") this.escapes(value);
            else if (DTypes.isStruct(owner) && owner.type.properties[node.target.field]) carry(owner.type.properties[node.target.field], value.type);
            return this.visitFieldAccess(node.target, Plain(value));
        }

        const targetName = node.target.name;
        const self = node.target.self;
        if (this.scope.variable_find(targetName, self).wrapType === "shared") this.escapes(value);
        else carry(this.scope.variable_find(targetName, self), value.type);
        const varType = this.scope.variable_find(targetName, self);
        if (varType.const && !varType.rebindable && !this.setsConstField(targetName, self)) {
            throw new DSError(`Cannot modify constant '${targetName}'`);
        }

        if (this.unsafeParams.has(varType)) throw new DSError(`Cannot reassign unsafe parameter '${targetName}', change its items or fields instead`);

        // a plain value captured by a stored lambda is that lambda's own copy, writing it would be lost
        if (varType.wrapType === undefined && !self && this.scope.variable_isCopied(targetName)) {
            throw new DSError(`Cannot assign to '${targetName}' inside this lambda, it captures a copy. Declare '${targetName}' as shared`);
        }
        if (this.scope.variable_isField(targetName, self)) this.fieldUses++;

        rejectConst(varType, given, `'${targetName}'`);
        value = Widen(value, varType);
        requireShared(varType, value.type, `'${targetName}'`);
        if (!CompareTypes(value.type, varType)) {
            throw new DSError(`Cannot assign ${StringifyType(value.type)} to variable '${targetName}' of type ${StringifyType(varType)}`);
        }
        this.assignHint(targetName, node.value, value, varType, false);
        if (varType.wrapType !== "shared") this.setTaint(this.scope.variable_cname(targetName, self), valueFlow);

        return Generator.Statements.assignment(this.scope.variable_cname(targetName, self), value, varType);
    }

    visitExportDeclaration(node: ast.ExportDeclaration): DTypes.TypedValue {
        if (!this.scope.inGlobalScope()) {
            throw new DSError(`Cannot export a something in a local scope`);
        }

        const declaration = node.declaration;
        if (declaration.type === 'Identifier') {
            // `export bob` exports a variable that was declared earlier
            this.pushVariableExport(declaration.name);
            return noneValue();
        }

        const result = this.visit(declaration);

        switch (declaration.type) {
            case 'FunctionDef':
                this.exports.push({ kind: 'function', name: declaration.name, func: this.scope.function_find(declaration.name) });
                break;
            case 'Declaration':
                this.pushVariableExport(declaration.name);
                break;
            case 'DeclareStatement':
                if (declaration.kind === 'const') this.pushVariableExport(declaration.name);
                else this.exports.push({ kind: 'function', name: declaration.name, func: this.scope.function_find(declaration.name) });
                break;
            case 'ClassDef':
                // exporting a class exports its constructor. A generic one is constructed through its type
                if (!(declaration.classType as Extract<DTypes.Type, { kind: "class" }>).type.typeParams) {
                    this.exports.push({ kind: 'function', name: declaration.name, func: this.scope.function_find(declaration.name) });
                }
                break;
        }

        return result;
    }

    private pushVariableExport(name: string) {
        // a declared or `cppIdentifier` name lives in C++, not in the module's namespace
        const cname = this.declared.get(name) ?? (this.scope.variable_declaredGlobal(name) ? undefined : name);
        this.exports.push({ kind: 'variable', name, varType: this.scope.variable_find(name), cname });
    }

    // the class whose body is being visited
    private currentClass?: DTypes.Class;

        // reads of local objects from outside the lambda being visited, see visitLambdaExpr
    private localCaptures = 0;
    // an unshared object the lambda being visited captured from outside it
    private captured?: string;
        // const fields declared without a value, which the constructor must set
    private constructorConsts = new Set<string>();

    // `name = ...` in the constructor itself (not in a lambda inside it) on a const field it has to set
    private setsConstField(name: string, self = false): boolean {
        if (!this.constructorConsts.has(name) || !this.scope.variable_isField(name, self)) return false;
        const fn = this.scope.findParentScope(ScopeType.Function);
        return fn?.info?.name === "constructor" && !this.scope.findParentScope(ScopeType.Lambda);
    }
    // counts reads and writes of class fields, to tell whether a lambda uses its object
    private fieldUses = 0;

    private importedNames = new Set<string>();

    visitImportStatement(node: ast.ImportStatement): DTypes.TypedValue {
        const module = node.module;
        if (!module) {
            DSWarn(`Circular import of "${node.path}". SKIPPING!`);
            return noneValue();
        }
        const ns = module.cppNamespace;

        // A module's code is emitted once; later imports of it (diamonds) only add the alias
        if (!module.walker) {
            const walker = module.walker = new Walker();
            walker.namespace = ns;
            walker.sourceFile = module.path;

            const importerLines = activeSourceCode;
            setActiveSourceCode(module.lines);
            session.inputFileStack.enter(module.path);
            session.lineNumberStack.enter(1);
            walker.visit(module.program);
            session.inputFileStack.exit();
            session.lineNumberStack.exit();
            setActiveSourceCode(importerLines);

            this.moduleCode += `${walker.moduleCode}\nnamespace ${ns} {\n${walker.globalCode}\nvoid _daisyInit() {\n${walker.executableCode}}\n}\n`;
            this.executableCode += `${ns}::_daisyInit();\n`;
            this.includeCode += walker.includeCode;
            this.localIncludes.push(...walker.localIncludes);
            this.cppFlags.push(...walker.cppFlags);
            this.usesCpp ||= walker.usesCpp;
            this.cppFlagCommands.push(...walker.cppFlagCommands);
        }

        const methods: DTypes.MarkedFunctions = {};
        const properties: DTypes.MarkedTypes = {};
        const globals: Record<string, string> = {};

        for (const exp of module.walker.exports) {
            if (exp.kind === 'function') {
                const inModule = (f: DTypes.Function): DTypes.Function => ({ ...f, name: `${ns}::${exp.name}`, cpp: f.cpp && `${ns}::${f.cpp}` });
                methods[exp.name] = { ...inModule(exp.func), overloads: exp.func.overloads?.map(inModule) };
            } else {
                // a top level value without a C++ type is local to the module's init function
                if (!exp.cname && DTypes.toCpp(exp.varType) === "auto") throw new DSError(`Exported variable '${exp.name}' of module "${node.namespace}" needs an explicit type`);
                properties[exp.name] = exp.varType;
                globals[exp.name] = exp.cname ?? `${ns}::${exp.name}`;
            }
        }

        const nsType: DTypes.Type = { kind: 'class', type: { name: node.namespace, properties, methods, globals }, const: true };
        this.scope.variable_mark({ name: node.namespace, type: nsType });

        // `import A, B from ...`: the names work without the namespace. Types were already added by the parser
        for (const name of node.names ?? []) {
            this.importedNames.add(name);
            if (module.types.has(name) && !(name in methods)) continue;
            if (name in methods) {
                if (this.scope.function_findType(name)) throw new DSError(`Cannot import '${name}': a function with that name already exists`);
                this.scope.function_mark(name, methods[name]);
            } else if (name in properties) {
                if (this.scope.variable_declaredGlobal(name)) throw new DSError(`Cannot import '${name}': a variable with that name already exists`);
                this.scope.variable_mark({ name, type: properties[name] }, true, globals[name]);
            } else throw new DSError(`Module "${node.path}" does not export '${name}'`);
        }

        return noneValue();
    }
}

// `code` of namespace `home`, written at a point inside namespace `current` (empty: none)
function inNamespace(code: string, home: string, current: string): string {
    if (home === current) return code;
    const inHome = home ? `namespace ${home} {\n${code}}\n` : code;
    return current ? `}\n${inHome}namespace ${current} {\n` : inHome;
}

// What `Name(...)` calls, one for each of the class's constructors
function constructorCall(ctor: DTypes.Function | undefined, name: string, cls: string, returnType: DTypes.Type, params: (c: DTypes.Function) => DTypes.TypedValue[]): DTypes.Function {
    const make = (c?: DTypes.Function): DTypes.Function => ({ def: c?.def, name, cname: `${cls}::${Generator.Types.constructorMaker(c)}`, params: c ? params(c) : [], returnType });
    return { ...make(ctor), overloads: ctor?.overloads?.map(make) };
}

// a type as far as telling overloads apart goes: `const`, `shared` and `unsafe` do not count
function typeKey(type: DTypes.Type): string {
    return StringifyType({ ...type, const: false, unsafe: false, wrapType: undefined } as DTypes.Type);
}

function signature(func: DTypes.Function): string {
    return func.params.map(p => StringifyType(p.type)).join(", ");
}

function rejectSameParams(func: DTypes.Function, others: DTypes.Function[], name: string) {
    const key = (f: DTypes.Function) => f.params.map(p => typeKey(p.type)).join(", ");
    if (others.some(o => key(o) === key(func))) throw new DSError(`'${name}' is already declared with the parameters (${signature(func)})`);
}

// The overload these arguments are for: the one whose types they are exactly, else the only one that takes them
function pickOverload(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.Function {
    const callee = func.displayName ?? sourceName(func.name);
    const fits = func.overloads!.flatMap(f => {
        try {
            // without `share`, which would mark `this` shared for an overload that is not picked
            const ordered = orderArgs(args.map(a => ({ ...a, share: undefined })), f, callee);
            if (ordered.length < DTypes.minParams(f) || ordered.length > f.params.length) return [];
            const exact = ordered.length === f.params.length && f.params.every((p, i) => ordered[i] && typeKey(ordered[i].type) === typeKey(p.type));
            CheckArgumentTypes(fillOptional(ordered, f.params), f.params, callee);
            return [{ f, exact }];
        } catch (err) {
            if (err instanceof DSError) return [];
            throw err;
        }
    });
    const exact = fits.filter(x => x.exact);
    const best = exact.length ? exact : fits;
    if (best.length === 1) return best[0].f;
    const given = args.map(a => (a.label ? `${a.label}: ` : "") + StringifyType(a.type)).join(", ");
    const candidates = (best.length ? best.map(x => x.f) : func.overloads!).map(f => `\n    ${callee}(${signature(f)})`).join("");
    throw new DSError(`${best.length ? "More than one" : "No"} '${callee}' takes (${given})${best.length ? ", it could be" : ", there is"}:${candidates}`);
}

// a union is only printed, passed on and asked with `is`
function checkNarrowed(type: DTypes.Type, what: string) {
    if (DTypes.isUnion(type)) throw new DSError(`Cannot ${what} a '${StringifyType(type)}', find out which it holds first: 'if (x is ...):'`);
}

// Puts named arguments in parameter order. Positional ones come first, and no parameter may be skipped
function orderArgs(args: DTypes.TypedValue[], func: DTypes.Function, callee: string): DTypes.TypedValue[] {
    const first = args.findIndex(a => a.label !== undefined);
    if (first === -1) return args;
    if (func.variadic || func.positional) throw new DSError(`'${callee}' does not take named arguments`);
    const ordered = args.slice(0, first);
    for (const arg of args.slice(first)) {
        if (arg.label === undefined) throw new DSError(`Positional arguments of '${callee}' must come before named ones`);
        const i = func.params.findIndex(p => p.name === arg.label);
        if (i === -1) throw new DSError(`'${callee}' has no parameter named '${arg.label}'`);
        if (ordered[i]) throw new DSError(`Argument '${arg.label}' of '${callee}' is given more than once`);
        ordered[i] = { ...arg, label: undefined };
    }
    const required = DTypes.minParams(func);
    const missing = func.params.find((p, i) => !ordered[i] && !DTypes.isOptional(p.type) && p.defaultValue === undefined && (i < required || i < ordered.length));
    if (missing) throw new DSError(`Missing argument '${missing.name}' of '${callee}'`);
    return ordered;
}

// A left out parameter takes its default, an Optional one is empty. Call after the argument count is checked
function fillOptional(args: DTypes.TypedValue[], params: DTypes.TypedValue[]): DTypes.TypedValue[] {
    const filled = [...args];
    params.forEach((p, i) => {
        if (!filled[i] && p.defaultValue !== undefined) filled[i] = TypeString(p.type, p.defaultValue);
        else if (!filled[i] && DTypes.isOptional(p.type)) filled[i] = TypeString(p.type, `${DTypes.toCpp({ ...p.type, const: false })}()`);
    });
    return filled;
}

function isLiteral(node: ast.Expression): boolean {
    if (node.type === 'NegExpr') return isLiteral(node.expression);
    return ['IntegerLiteral', 'FloatLiteral', 'BooleanLiteral', 'StringLiteral'].includes(node.type);
}

function checkSort(itemType: DTypes.Type, comparator?: DTypes.Type): void {
    if (!comparator) {
        if (!DTypes.isPrimitive(itemType)) throw new DSError(`'sort' needs a comparator for a list of '${StringifyType(itemType)}'`);
        return;
    }
    if (!DTypes.isFunction(comparator)) return; // reported by CheckArgumentTypes
    const { returnType, params } = comparator.type;
    if (!DTypes.isInteger(returnType) && !DTypes.isFloat(returnType)) {
        throw new DSError(`'sort' comparator must return a number (negative puts the first item first), but returns '${StringifyType(returnType)}'`);
    }
    if (params[1] && !CompareTypes(params[1].type, itemType)) {
        throw new DSError(`'sort' comparator parameters must be '${StringifyType(itemType)}', but got '${StringifyType(params[1].type)}'`);
    }
}

function childrenMethod(name: string): DTypes.Function {
    if (name !== "pending") throw new DSError(`'thread.children' has no method '${name}', it has pending`);
    return CHILDREN_PENDING;
}

// `thread.<field>`: the name is reserved, so the syntax alone identifies it
function isThreadField(node: ast.Expression, field: string): boolean {
    return node.type === 'FieldAccess' && node.field === field && node.object.type === 'Identifier' && node.object.name === 'thread';
}

function asExprCall(node: ast.FunctionCall): ast.ExprCall {
    return { type: 'ExprCall', callee: { type: 'Identifier', name: node.name, line: node.line }, args: node.args, line: node.line };
}

function unescapeString(s: string): string {
    return s
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\r/g, '\r')
        .replace(/\\\\/g, '\\')
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'");
}
