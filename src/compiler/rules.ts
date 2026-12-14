// The rules of the language that need no state: what an AST node or a set of types allows
import { sourceName } from '../parser/cppNames';
import * as ast from "../parser/ast";
import { DTypes } from "./DTypes";
import { CHILDREN_PENDING } from "./builtins";
import { DSError, DSWarn } from "./DSError";
import { Generator, TypeString, CheckArgumentTypes, CompareTypes, StringifyType, isNested } from "../generator/generator";
import { session } from "./context";
import { localClassIn, rejectSharedLocal, holdsObject } from "./safety";



// The type of a declaration without a value: `let Int x`, `shared List<Int> y`
export function typeWithoutValue(kind: ast.Declaration['kind'], varType: DTypes.Type): DTypes.Type {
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

// whether `body` assigns `name` itself (`name = ...`), anywhere inside
export function assigns(body: ast.Statement[], name: string): boolean {
    return containsNode(body, n => n.type === 'AssignmentExpr' && n.target?.type === 'Identifier' && n.target.name === name);
}

// A list or struct variable holds a local handle
export function asLocal(type: DTypes.Type): DTypes.Type {
    return (DTypes.isStruct(type) || DTypes.isList(type)) && !type.wrapType && !type.pureCppClass
        ? { ...type, wrapType: "local" }
        : type;
}

export function asUnsafe(type: DTypes.Type): DTypes.Type {
    if (!isNested(type) || type.wrapType === "shared") throw new DSError(`'unsafe' is only for lists and structs, not '${StringifyType(type)}'`);
    return asLocal({ ...type, unsafe: true });
}

// The type of a declaration with a value. An explicit type wins over the value's type.
export function typeWithValue(kind: ast.Declaration['kind'], varType: DTypes.Type | undefined, valueType: DTypes.Type): DTypes.Type {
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
export function isPlace(e: ast.Expression): boolean {
    return ['Identifier', 'FieldAccess', 'IndexAccess'].includes(e.type) || (e.type === 'MethodCall' && e.method === 'get');
}

// the variable a place is in: `a` for `a.b[0]!`
export function placeRoot(e: ast.Expression): ast.Expression {
    while (e.type === 'FieldAccess' || e.type === 'IndexAccess' || (e.type === 'MethodCall' && e.method === 'get')) e = e.object;
    return e;
}

// top level names become C++ globals, next to the generated entry point
export function checkNotMain(name: string) {
    if (name === "main") throw new DSError(`'main' is reserved for the program's entry point (top level code), choose another name`);
}

// The type a parameter or inferred return type takes from a value
export function valueType(type: DTypes.Type): DTypes.Type {
    const { wrapType, const: _const, unsafe, rebindable, ...rest } = type;
    const plain = rest as DTypes.Type;
    if (!DTypes.isFunction(plain)) return plain;
    // only the signature: a named function's C++ name must not follow the value around
    const params = plain.type.params.map((p, i) => ({ name: `arg${i}`, type: p.type }));
    return { kind: "function", type: { name: "Function", params, returnType: plain.type.returnType } };
}

// The type of an untyped parameter for one argument. Shared stays shared, const is copied like into a typed parameter
export function argumentType(type: DTypes.Type, param: string, func: string): DTypes.Type {
    const result = valueType(type);
    const unusable = DTypes.isAny(result) || (DTypes.isClass(result) && result.type.globals) || result.typeParam || /\b(auto|void)\b(?!\()/.test(DTypes.toCpp(result));
    if (unusable) throw new DSError(`Cannot infer the type of parameter '${param}' of '${func}' from '${StringifyType(type)}', give the value a known type`);
    if (type.wrapType === "shared") return { ...result, wrapType: "shared" };
    // const unless shared: no copy, and changing it is an error
    const reference = (isNested(result) || holdsObject(result)) && !result.pureCppClass && !result.sharedObject;
    return reference ? { ...result, const: true } : result;
}

// clang would reject these too, but only a template instance can get here with types nobody wrote down
export function checkOptionalOperands(left: DTypes.Type, op: string, right: DTypes.Type) {
    const optional = [left, right].find(t => DTypes.isOptional(t));
    if (optional) throw new DSError(`Operator '${op}' cannot be used on '${StringifyType(optional)}', check it with x? and read it with x!`);
}

// what C++ can do with a value in an operator or a condition. undefined: left to clang
export function operandKind(t: DTypes.Type): "number" | "String" | "list" | "struct" | "object" | "function" | undefined {
    if (t.pureCppClass) return;
    if (DTypes.isFunction(t)) return "function";
    if (DTypes.isList(t)) return "list";
    if (DTypes.isStruct(t)) return "struct";
    if (DTypes.isUserClass(t)) return "object";
    if (DTypes.isPrimitive(t) && t.type !== DTypes.Primitive.None) return t.type === DTypes.Primitive.String ? "String" : "number";
}

export const isBool = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type === DTypes.Primitive.Bool;

// only the operators clang has no meaning for (`a < b` on two lists works), and arithmetic on a Bool
export function checkOperator(left: DTypes.Type, op: string, right: DTypes.Type) {
    const a = operandKind(left), b = operandKind(right);
    const compares = ['==', '!=', '<', '>', '<=', '>='].includes(op);
    const arithmetic = !compares && (isBool(left) || isBool(right));
    const fits = !arithmetic && (!a || !b || (a === b && a !== "function" && (a === "number"
        || (a === "String" && (compares || op === '+'))
        || (a === "list" && compares)
        || (a === "struct" && (op === '==' || op === '!=') && StringifyType({ ...left, wrapType: undefined, const: false }) === StringifyType({ ...right, wrapType: undefined, const: false }))
        || (a === "object" && compares))));
    if (!fits) throw new DSError(`Operator '${op}' cannot be used with '${StringifyType(left)}' and '${StringifyType(right)}'`);
}

// `if (x)`, `!x`, `&&` and `||`: numbers, Bools and objects are true or false, the rest is not
export function checkCondition({ type, name }: DTypes.TypedValue) {
    // the None literal has no code at all
    if (DTypes.isPrimitive(type) && type.type === DTypes.Primitive.None && !name) throw new DSError(`None is not true or false`);
    const kind = operandKind(type);
    if (kind === "String" || kind === "list" || kind === "struct" || DTypes.isUnion(type) || DTypes.isOptional(type)) {
        throw new DSError(`A '${StringifyType(type)}' is not true or false${DTypes.isOptional(type) ? ", ask whether it holds a value with x?" : ", compare it with something"}`);
    }
}

// a call of a function that returns nothing, used where a value goes. `cpp("...")` is C++'s own business
export function requireValue(node: ast.Expression, value: DTypes.TypedValue) {
    while (node.type === 'GroupExpr') node = node.expression;
    const call = /Call$|^AwaitExpr$/.test(node.type) && !(node.type === 'FunctionCall' && node.name.startsWith("cpp"));
    if (call && DTypes.isPrimitive(value.type) && value.type.type === DTypes.Primitive.None) {
        const name = node.type === 'FunctionCall' ? `'${sourceName(node.name)}'` : node.type === 'MethodCall' ? `'${sourceName(node.method)}'` : "This";
        throw new DSError(`${name} returns nothing, so it cannot be used as a value`);
    }
}

export function rejectPrintedFunction(type: DTypes.Type) {
    if (DTypes.isFunction(type)) throw new DSError(`A function cannot be turned into text`);
}

export function checkOperands(left: DTypes.Type, op: string, right: DTypes.Type) {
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

export const LIBC_NAMES = new Set(("abs acos asin atan atan2 ceil cos cosh exp fabs floor fmod log log10 log2 pow round sin sinh sqrt tan tanh trunc "
    + "time clock rand srand exit abort system getenv remove rename signal raise read write open close pipe sleep index link select stat div y0 y1 j0 j1").split(" "));

// `"n = " + n` is the common slip, and clang's error for it is about a generated overload
export function checkStringPlusNumber(left: DTypes.Type, op: string, right: DTypes.Type) {
    const isStr = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type === DTypes.Primitive.String;
    const isNum = (t: DTypes.Type) => DTypes.isInteger(t) || DTypes.isFloat(t);
    if (op === '+' && ((isStr(left) && isNum(right)) || (isNum(left) && isStr(right)))) {
        throw new DSError(`Operator '+' cannot be used with '${StringifyType(left)}' and '${StringifyType(right)}': write "\${x}" inside the string, or use toString()`);
    }
}

// clang's error for these names the generated operator==, so say it in Bud terms
export function checkComparable(left: DTypes.Type, op: string) {
    if ((op === '==' || op === '!=') && !DTypes.isFunction(left) && holdsFunction(left)) throw new DSError(`'${StringifyType(left)}' holds a function, which cannot be compared, so '${op}' cannot be used on it`);
}

// whether an AST node under `root` matches. Types in the tree can refer to themselves (a class's methods name
// the class), so each object is visited once
export function containsNode(root: unknown, match: (node: any) => boolean, seen = new Set<object>()): boolean {
    if (!root || typeof root !== 'object' || seen.has(root)) return false;
    seen.add(root);
    if (match(root)) return true;
    return Object.values(root).some(v => containsNode(v, match, seen));
}

// the nearest class every one of `types` is or extends, if they are all objects of one family
export function sharedParent(types: DTypes.Type[]): DTypes.Type | undefined {
    if (!types.every(t => DTypes.isUserClass(t))) return undefined;
    for (let c: DTypes.Class | undefined = (types[0] as any).type; c; c = c.parent) {
        const candidate: DTypes.Type = { kind: "class", type: c };
        if (types.every(t => CompareTypes(t, candidate))) return candidate;
    }
}

// == on a struct or list compares every field and item, and functions have no ==
export function holdsFunction(t: DTypes.Type, seen = new Set<string>()): boolean {
    if (DTypes.isFunction(t)) return true;
    if (DTypes.isList(t)) return holdsFunction(t.type.itemType, seen);
    if (DTypes.isOptional(t)) return holdsFunction(t.typeArgs![0], seen);
    if (!DTypes.isStruct(t) || seen.has(t.type.name)) return false;
    seen.add(t.type.name);
    return Object.values(t.type.properties).some(p => holdsFunction(p, seen));
}

// which argument of a list method is the item it takes: the last, after `self` (and insert's index)
export function itemIndex(method?: DTypes.Function): number | undefined {
    return method?.takesItem ? method.params.length - 2 : undefined;
}

export function checkItem(item: DTypes.Type, value: DTypes.Type, method: string) {
    if (DTypes.isAny(value) || value.pureCppClass) return;
    const isNumber = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type !== DTypes.Primitive.String && t.type !== DTypes.Primitive.None;
    if ((isNumber(item) && isNumber(value)) || CompareTypes(value, item)) return;
    throw new DSError(`'${method}' expects the list's item type '${StringifyType(item)}', got '${StringifyType(value)}'${DTypes.isOptional(value) ? ", unwrap it first with `if (let v = x):` or x!" : ""}`);
}

export function rejectRepeated(params: { name: string }[]) {
    const repeated = params.find((p, i) => params.findIndex(q => q.name === p.name) !== i);
    if (repeated) throw new DSError(`Two parameters are named '${sourceName(repeated.name)}'`);
}

// whether a type alias uses its own name: an unknown one reads as a struct with no fields
export function mentions(t: DTypes.Type, name: string): boolean {
    if (DTypes.isStruct(t)) return t.type.name === name && !Object.keys(t.type.properties).length;
    if (DTypes.isList(t)) return mentions(t.type.itemType, name);
    if (DTypes.isFunction(t)) return mentions(t.type.returnType, name) || t.type.params.some(p => mentions(p.type, name));
    return !!t.typeArgs?.some(a => mentions(a, name));
}

// whether making a `t` takes a struct called `name` first
export function needsItself(t: DTypes.Type, name: string, seen = new Set<string>()): boolean {
    if (!DTypes.isStruct(t) || t.pureCppClass) return false;
    const own = t.type.name.split('<')[0];
    if (own === name) return true;
    if (seen.has(own)) return false;
    seen.add(own);
    // a struct named before its declaration was read has no fields here yet
    const known = Object.keys(t.type.properties).length ? t : DTypes.resolve(t.type.name);
    return DTypes.isStruct(known) && Object.values(known.type.properties).some(p => needsItself(p, name, seen));
}

// a Handler, or a T? or other built-in type of one
export function holdsHandler(t: DTypes.Type): boolean {
    return DTypes.builtin(t) === "Handler" || !!t.typeArgs?.some(holdsHandler);
}

export function alwaysReturns(body: ast.Statement[]): boolean {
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
export function fallThrough(func: DTypes.Function, node: ast.FunctionDef): string {
    if (DTypes.toCpp(func.returnType) === "void" || alwaysReturns(node.body)) return "";
    session.lineNumberStack.setActive(node.line!);
    DSWarn(`'${node.name}' returns '${StringifyType(func.returnType)}' but can reach its end without a 'return'`);
    return `throw std::runtime_error(${JSON.stringify(`'${node.name}' ended without returning a value`)});\n`;
}

// `code` of namespace `home`, written at a point inside namespace `current` (empty: none)
export function inNamespace(code: string, home: string, current: string): string {
    if (home === current) return code;
    const inHome = home ? `namespace ${home} {\n${code}}\n` : code;
    return current ? `}\n${inHome}namespace ${current} {\n` : inHome;
}

// What `Name(...)` calls, one for each of the class's constructors
export function constructorCall(ctor: DTypes.Function | undefined, name: string, cls: string, returnType: DTypes.Type, params: (c: DTypes.Function) => DTypes.TypedValue[]): DTypes.Function {
    const make = (c?: DTypes.Function): DTypes.Function => ({ def: c?.def, name, cname: `${cls}::${Generator.Types.constructorMaker(c)}`, params: c ? params(c) : [], returnType });
    return { ...make(ctor), overloads: ctor?.overloads?.map(make) };
}

// a type as far as telling overloads apart goes: `const`, `shared` and `unsafe` do not count
export function typeKey(type: DTypes.Type): string {
    return StringifyType({ ...type, const: false, unsafe: false, wrapType: undefined } as DTypes.Type);
}

export function signature(func: DTypes.Function): string {
    return func.params.map(p => StringifyType(p.type)).join(", ");
}

export function rejectSameParams(func: DTypes.Function, others: DTypes.Function[], name: string) {
    const key = (f: DTypes.Function) => f.params.map(p => typeKey(p.type)).join(", ");
    if (others.some(o => key(o) === key(func))) throw new DSError(`'${name}' is already declared with the parameters (${signature(func)})`);
}

// The overload these arguments are for: the one whose types they are exactly, else the only one that takes them
export function pickOverload(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.Function {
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
export function checkNarrowed(type: DTypes.Type, what: string) {
    if (DTypes.isUnion(type)) throw new DSError(`Cannot ${what} a '${StringifyType(type)}', find out which it holds first: 'if (x is ...):'`);
}

// Puts named arguments in parameter order. Positional ones come first, and no parameter may be skipped
export function orderArgs(args: DTypes.TypedValue[], func: DTypes.Function, callee: string): DTypes.TypedValue[] {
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
export function fillOptional(args: DTypes.TypedValue[], params: DTypes.TypedValue[]): DTypes.TypedValue[] {
    const filled = [...args];
    params.forEach((p, i) => {
        if (!filled[i] && p.defaultValue !== undefined) filled[i] = TypeString(p.type, p.defaultValue);
        else if (!filled[i] && DTypes.isOptional(p.type)) filled[i] = TypeString(p.type, `${DTypes.toCpp({ ...p.type, const: false })}()`);
    });
    return filled;
}

export function isLiteral(node: ast.Expression): boolean {
    if (node.type === 'NegExpr') return isLiteral(node.expression);
    return ['IntegerLiteral', 'FloatLiteral', 'BooleanLiteral', 'StringLiteral'].includes(node.type);
}

export function checkSort(itemType: DTypes.Type, comparator?: DTypes.Type): void {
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

export function childrenMethod(name: string): DTypes.Function {
    if (name !== "pending") throw new DSError(`'thread.children' has no method '${name}', it has pending`);
    return CHILDREN_PENDING;
}

// `thread.<field>`: the name is reserved, so the syntax alone identifies it
export function isThreadField(node: ast.Expression, field: string): boolean {
    return node.type === 'FieldAccess' && node.field === field && node.object.type === 'Identifier' && node.object.name === 'thread';
}

export function asExprCall(node: ast.FunctionCall): ast.ExprCall {
    return { type: 'ExprCall', callee: { type: 'Identifier', name: node.name, line: node.line }, args: node.args, line: node.line };
}

export function unescapeString(s: string): string {
    return s
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\r/g, '\r')
        .replace(/\\\\/g, '\\')
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'");
}