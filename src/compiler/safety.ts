// Thread safety rules over types: what an object may reach, who may change it, what may not leave its thread
import { sourceName } from '../parser/cppNames';
import * as ast from "../parser/ast";
import { sourceText } from "../parser/sourceText";
import { DTypes } from "./DTypes";
import { DSError } from "./DSError";
import { StringifyType, isNested } from "../generator/generator";



// The `local class` a value of this type holds, directly or inside lists, structs, optionals and generic
// arguments. Such a value must stay on its thread. A non-local class cannot hold one (see visitField)
export function localClassIn(type: DTypes.Type, seen = new Set<DTypes.Type | string>()): string | undefined {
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
export function markLocalResult(result: DTypes.TypedValue, func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
    if (!DTypes.isFunction(result.type) || !(func.local || args.some(a => a && localClassIn(a.type)))) return result;
    return { ...result, type: { ...result.type, type: { ...result.type.type, local: true } } };
}

export function rejectSharedLocal(type: DTypes.Type) {
    const local = type.wrapType === "shared" && localClassIn(type);
    if (local) throw new DSError(`A shared value cannot hold ${local}, its objects stay on one thread`);
}

// whether `type` reaches a const object: itself, or one inside a list, T? or struct
export function constObject(type: DTypes.Type, inConst = false, seen = new Set<string>()): boolean {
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
export function rejectConst(expected: DTypes.Type | undefined, value: DTypes.Type, what: string) {
    if (expected && !expected.const && !DTypes.isAny(expected) && constObject(value)) {
        throw new DSError(`${what} would lose 'const': a const object${value.globalView ? " (a global read inside a function)" : ""} cannot be used where it could be changed`);
    }
}

// what a method of a const object returns may be the object itself or a part of it, so it is const too
// shortcut: a new object from a factory method is const as well, track what a method returns if that bites
export function handedOut(receiver: DTypes.Type, result: DTypes.Type): DTypes.Type {
    if (!receiver.const || result.wrapType === "shared") return result;
    const inside = inherit(receiver, result);
    return constObject(inside) ? inside : result;
}

// a value picked or built from ones that hold const objects keeps them const
export function keepConst(result: DTypes.TypedValue, from: DTypes.TypedValue[]): DTypes.TypedValue {
    if (!from.some(v => constObject(v.type))) return result;
    const t = result.type;
    return { ...result, type: DTypes.isList(t) ? { ...t, type: { ...t.type, itemType: { ...t.type.itemType, const: true } } } : { ...t, const: true } };
}

// the type of a new copy, which nothing about the original restricts
export function mutable(t: DTypes.Type): DTypes.Type {
    const result = { ...t, const: false, globalView: false, unsafe: false };
    if (DTypes.isList(result)) return { ...result, wrapType: "local", type: { ...result.type, itemType: mutable(result.type.itemType) } };
    if (DTypes.isOptional(result)) return { ...result, typeArgs: [mutable(result.typeArgs![0])] };
    return result;
}

// the arguments of a Bud function or method: const only goes to const parameters
export function rejectConstArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[], name: string) {
    args.forEach((a, i) => a && params[i] && rejectConst(params[i].type, a.type, `Argument ${i + 1} of '${sourceName(name)}'`));
}

// a function reads an unshared global object, list or struct as const, so it cannot keep the reference for later
export function rejectStoredGlobal(value: DTypes.Type) {
    if (value.globalView && holdsObject(value)) throw new DSError(`A global object cannot be stored from inside a function, which reads it as const: declare it 'shared'`);
}

// a `-> T` function returning a shared object would let the caller use it as an unshared one
export function losesShared(expected: DTypes.Type, actual: DTypes.Type): boolean {
    if (DTypes.isUserClass(actual)) return !!actual.sharedObject && DTypes.isUserClass(expected) && !expected.sharedObject;
    if (DTypes.isList(actual) && DTypes.isList(expected)) return losesShared(expected.type.itemType, actual.type.itemType);
    if (DTypes.isOptional(actual) && DTypes.isOptional(expected)) return losesShared(expected.typeArgs![0], actual.typeArgs![0]);
    return false;
}

// whether the object given as parameter `index` of `fn` gets changed
export function changesParam(fn: DTypes.Function, index: number, seen: Set<unknown>): boolean {
    const found = fn.changed?.get(index);
    if (!found || seen.has(found)) return false;
    seen.add(found);
    return found.some(changes => changes(seen));
}

// a class object, or a T? holding one: copying it still reaches the same object (deepCopy keeps objects)
export function holdsObject(type: DTypes.Type): boolean {
    return DTypes.isUserClass(type) || (DTypes.isOptional(type) && DTypes.isUserClass(type.typeArgs![0]));
}

// where a shared value was read, for the read-then-write warning
export type Source = { name: string; line: number };

// a shared Int, Float, Bool or Byte is an atomic, not a locked value (see _LockFree in Shared.hpp)
export function isLockFree(t: DTypes.Type): boolean {
    return DTypes.isPrimitive(t) && [DTypes.Primitive.Integer, DTypes.Primitive.Float, DTypes.Primitive.Bool, DTypes.Primitive.Byte].includes(t.type);
}

// a list or struct parameter without 'shared', 'const' or 'unsafe' is copied on every call
// C++ types (`cppType`) are passed by reference, so they are never copied
export function isPlainParam(t: DTypes.Type): boolean {
    // a class object is never copied, so plain would let the function change the caller's object unannounced
    if (holdsObject(t)) {
        const object = (DTypes.isOptional(t) ? t.typeArgs![0] : t) as Extract<DTypes.Type, { kind: "class" }>;
        return !t.const && t.wrapType !== "shared" && !object.sharedObject && !object.type.local;
    }
    return (DTypes.isStruct(t) || DTypes.isList(t)) && !t.typeParam && t.wrapType !== "shared" && !t.const && !t.unsafe && !t.pureCppClass;
}

// what a function may do with a parameter
export function access(t: DTypes.Type): string {
    const shared = t.wrapType === "shared" || t.sharedObject || (DTypes.isOptional(t) && !!t.typeArgs![0].sharedObject);
    return `${!!t.const} ${shared} ${!!t.unsafe}`;
}

export function checkConstReceiver(node: ast.Expression, object: DTypes.TypedValue, method: DTypes.Function) {
    if (method.mutates && object.type.const) {
        throw new DSError(`Cannot call '${method.name}' on const '${sourceText(node)}', it modifies the value`);
    }
}

// Whether calling `name` on a `cls` may change the object, with every override it can dispatch to.
// `exact` is super.name(): only that one implementation
export function changesObject(cls: DTypes.Class, name: string, exact = false, seen = new Set<unknown>(), plainOnly = false): boolean {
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
export function writesPlain(cls: DTypes.Class, name: string): boolean {
    cls = cls.generic ?? cls;
    let declaring: DTypes.Class | undefined = cls;
    while (declaring && !declaring.own?.has(name)) declaring = declaring.parent;
    const below = (c: DTypes.Class): boolean => !!c.plain?.has(name) || (c.children ?? []).some(below);
    return !!declaring?.plain?.has(name) || below(cls);
}

// the class of an object in `type` that another thread must not get: neither const nor shared
// `anyConst`: also a const view of an object someone else may change. Local class objects are skipped then, they cannot leave anyway
export function unsharedObject(type: DTypes.Type, seen = new Set<unknown>(), anyConst = false): string | undefined {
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
export function reachesObject(type: DTypes.Type): boolean {
    return !!heldObject(type) || (type.wrapType !== "shared" && !!unsharedObject(type, new Set(), true));
}

// Where the objects in a value come from: a plain field of the object (by name), or a parameter (by index)
// field names and parameter numbers, plus the locals read: in a loop a local can be assigned a field further down
export type Origin = Set<string | number> & { locals?: Set<DTypes.Type> };

export const reads = (o: Origin) => o.size > 0 || !!o.locals;

export function addOrigin(to: Origin, from: Origin): Origin {
    from.forEach(x => to.add(x));
    from.locals?.forEach(l => (to.locals ??= new Set()).add(l));
    return to;
}

// the unshared object captured by a function value in `type`, looked for through lists, T? and structs
export function heldObject(type: DTypes.Type, seen = new Set<unknown>()): string | undefined {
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
export function carry(target: DTypes.Type, value: DTypes.Type) {
    if (DTypes.isFunction(target) && DTypes.isFunction(value) && value.type.holds) target.type.holds = value.type.holds;
    else if (DTypes.isList(target) && DTypes.isList(value)) carry(target.type.itemType, value.type.itemType);
    else if (DTypes.isOptional(target)) carry(target.typeArgs![0], DTypes.isOptional(value) ? value.typeArgs![0] : value);
}

// which objects in a type are marked shared: C++ cannot tell them apart, the checks can
export function sharedShape(t: DTypes.Type): string {
    return t.sharedObject ? "s" : DTypes.isList(t) ? `[${sharedShape(t.type.itemType)}]` : DTypes.isOptional(t) ? sharedShape(t.typeArgs![0]) : "";
}

// A list, struct or optional reached through a const or unsafe value is that too
export function inherit(parent: DTypes.Type, child: DTypes.Type): DTypes.Type {
    // objects reached through a global seen from a function are const too
    if (parent.globalView && DTypes.isUserClass(child)) return child.sharedObject ? child : { ...child, const: true, globalView: true };
    if (parent.const && DTypes.isUserClass(child)) return child.sharedObject ? child : { ...child, const: true };
    if (!(DTypes.isList(child) || DTypes.isStruct(child) || DTypes.isOptional(child))) return child;
    const { const: _const, unsafe, globalView } = parent;
    if (globalView) return { ...child, const: true, globalView };
    return _const || unsafe ? { ...child, ...(_const && { const: true }), ...(unsafe && { unsafe }) } : child;
}

// numbers convert between each other in C++, everything else must match the item type
// a shared list or struct stored in another one would be copied, so later changes to the shared value are not seen there
export function rejectSharedCopied(type: DTypes.Type, where: string) {
    if (type.wrapType === "shared" && isNested(type)) throw new DSError(`A shared ${StringifyType({ ...type, wrapType: undefined })} cannot be ${where}: it would be copied and not see later changes. Share the container instead, or write copy(x) if a copy is meant`);
}