// @todo move out specific strings into proper namespace like instead of raw Daisy::List it should be Gen.Daisy.List
// @todo some kind of marker that something should be in global code instead of just having walker and globalCode handler it

import { DTypes, StringifyType } from "../compiler/DTypes";
import { DSError } from "../compiler/DSError";
import { sourceName } from "../parser/cppNames";
import { sourceText } from "../parser/sourceText";
import { session } from "../compiler/context";

export function TypeString(type: DTypes.Type, str: string, isGlobal = false): DTypes.TypedValue {
    return { name: str, type, isGlobal };
}

export function RemoveType(value: DTypes.TypedValue | DTypes.TypedValue[]): string | string[] {
    if (Array.isArray(value)) {
        return value.map(v => v.name);
    }
    return value.name;
}

export { StringifyType };

// A receive future where its String is needed
export function rejectFuture(type: DTypes.Type): void {
    let item = type;
    while (DTypes.isList(item)) item = item.type.itemType;
    if (DTypes.isFuture(item)) throw new DSError(`Expected a String but got '${StringifyType(type)}', what receive() gives: use 'await' to get the message`);
}

export function CompareTypes(actual: DTypes.Type, expected: DTypes.Type): boolean {
    if (DTypes.isPrimitive(expected) && expected.type === DTypes.Primitive.String) rejectFuture(actual);
    if (DTypes.isAny(expected) || DTypes.isAny(actual)) return true;
    if (actual.kind !== expected.kind) return false;
    if (actual.kind === "function" && expected.kind === "function") {
        const ap = actual.type.params, ep = expected.type.params;
        // a lambda may leave off trailing parameters it does not use: its C++ ends in `auto...` to take them
        if (ap.length > ep.length || (ap.length < ep.length && actual.type.name !== "lambda")) return false;
        if (!ap.every((p, i) => CompareTypes(p.type, ep[i].type))) return false;
        return CompareTypes(actual.type.returnType, expected.type.returnType);
    }
    const stripWrapped = (t: DTypes.Type) => { const { wrapped, wrapType, ...rest } = t as any; return rest; };
    const matchesDirectly = StringifyType(stripWrapped(actual)) === StringifyType(stripWrapped(expected));
    const matchesCast: boolean = expected.autoCasts != undefined && expected.autoCasts.includes(actual);

    return matchesCast || matchesDirectly || isSubclass(actual, expected);
}

// a Dog goes where an Animal is expected (not a List<Dog> where a List<Animal> is: C++ cannot convert those)
function isSubclass(actual: DTypes.Type, expected: DTypes.Type): boolean {
    if (!DTypes.isUserClass(actual) || !DTypes.isUserClass(expected)) return false;
    for (let c = (actual as any).type.parent as DTypes.Class | undefined; c; c = c.parent) {
        if (c.name === (expected as any).type.name) return true;
    }
    return false;
}

// A place declared `shared SomeClass` only takes objects made with `shared`. CompareTypes ignores the mark
export function requireShared(expected: DTypes.Type, actual: DTypes.Type, what: string): void {
    if (DTypes.isUserClass(expected) && expected.sharedObject && !actual.sharedObject) {
        throw new DSError(`${what}: a shared '${StringifyType(expected)}' is expected, make the object with 'shared x = ...'`);
    }
    // a function could hand back an object that no lock guards
    if (DTypes.isFunction(expected) && DTypes.isFunction(actual)) requireShared(expected.type.returnType, actual.type.returnType, what);
    if (DTypes.isList(expected) && DTypes.isList(actual)) requireShared(expected.type.itemType, actual.type.itemType, what);
    if (DTypes.isOptional(expected) && DTypes.isOptional(actual) && !DTypes.isAny(actual.typeArgs![0])) requireShared(expected.typeArgs![0], actual.typeArgs![0], what);
}

// An Integer going where a Float is declared becomes a Float, also inside a list literal
export function Widen(value: DTypes.TypedValue, expected: DTypes.Type): DTypes.TypedValue {
    // a brand new object, or `this`, going where a shared one is expected becomes shared
    if ((value.fresh || value.share) && DTypes.isUserClass(expected) && expected.sharedObject && DTypes.isUserClass(value.type) && !value.type.sharedObject && !(value.type as any).type.local) {
        value.share?.();
        return { ...Generator.Variables.shareObject(value), type: { ...value.type, sharedObject: true } };
    }
    // `label`: a named argument keeps its name
    if (DTypes.isFloat(expected) && DTypes.isInteger(value.type)) {
        return { ...TypeString(DTypes.resolve("Float"), `static_cast<${DTypes.Primitive.Float}>(${Unwrap(value)})`), label: value.label };
    }
    // a member of a union going where the union is declared is put in one, structs copied on the way
    if (DTypes.isUnion(expected) && !DTypes.isUnion(value.type)) {
        const members = expected.typeArgs!;
        const member = members.find(m => CompareTypes(value.type, m)) ?? (DTypes.isInteger(value.type) ? members.find(m => DTypes.isFloat(m)) : undefined);
        if (!member) return value;
        const item = Plain(Widen(value, member)).name;
        const held = DTypes.isStruct(member) ? `Daisy::deepCopy(${item})` : item;
        return { ...TypeString({ ...expected, const: false }, `${DTypes.toCpp(expected)}(${held})`), label: value.label };
    }
    // a value or None going where a T? is declared becomes one
    if (DTypes.isOptional(expected) && !DTypes.isOptional(value.type)) {
        const optional = DTypes.resolveGeneric("Optional", expected.typeArgs![0]);
        const cpp = DTypes.toCpp(optional);
        const isNone = DTypes.isPrimitive(value.type) && value.type.type === DTypes.Primitive.None && value.name === "";
        if (isNone) return { ...TypeString(optional, `${cpp}()`), label: value.label };
        const item = Widen(value, expected.typeArgs![0]);
        const want = expected.typeArgs![0];
        // the box says what is really in it, for the shared and const checks
        const held = DTypes.isUserClass(want) ? DTypes.resolveGeneric("Optional", { ...want, sharedObject: item.type.sharedObject, const: item.type.const })
            : DTypes.isList(want) && DTypes.isList(item.type) ? DTypes.resolveGeneric("Optional", { ...item.type, wrapType: want.wrapType })
            : optional;
        if (CompareTypes(item.type, want)) return { ...TypeString(held, `${cpp}(${Plain(item).name})`), label: value.label };
    }
    if (DTypes.isList(expected) && value.elements) {
        const item = expected.type.itemType;
        const entries = value.elements.map(x => Widen(x, item));
        entries.forEach(x => requireShared(item, x.type, 'A list entry'));
        // [Button(), Button()] where a List<Widget> goes: build the literal as one, each item is a Widget
        const asParent = entries.length > 0 && DTypes.isUserClass(item) && entries.every(x => CompareTypes(x.type, item));
        if (asParent || entries.some((x, i) => x !== value.elements![i])) {
            let { type, ...built } = Generator.Expressions.arrayLiteral(entries, asParent ? { ...item, wrapType: undefined } : undefined);
            // const objects in it stay const
            if (DTypes.isList(type) && DTypes.isList(value.type) && value.type.type.itemType.const) type = { ...type, type: { ...type.type, itemType: { ...type.type.itemType, const: true } } };
            return { ...built, type, label: value.label };
        }
    }
    return value;
}

// Widened arguments are written back into `args`
export function CheckArgumentTypes(args: DTypes.TypedValue[], params: DTypes.TypedValue[], context: string, variadic: boolean = false): void {
    // variadic builtins (print) format every argument
    if (variadic && params[0]?.type.kind === "any" && params[0].type.text) args.forEach(a => rejectFuture(a.type));
    const checkCount = variadic ? Math.min(args.length, params.length) : args.length;
    for (let i = 0; i < checkCount; i++) {
        const param = params[i];
        if (param.type.wrapType !== "shared") args[i] = Widen(args[i], param.type);
        const arg = args[i];

        if (param.type.unsafe && !arg.type.unsafe) {
            throw new DSError(`Argument ${i + 1} of '${context}': parameter expects unsafe data, declare what you pass with 'unsafe'`);
        }
        if (param.type.kind === "any" && param.type.text) rejectFuture(arg.type);
        if (!CompareTypes(arg.type, param.type)) {
            throw new DSError(`Argument ${i + 1} of '${context}': expected ${StringifyType(param.type)}, got ${StringifyType(arg.type)}`);
        }
        requireShared(param.type, arg.type, `Argument ${i + 1} of '${context}'`);

        if (param.type.wrapType === "shared" && arg.type.wrapType !== "shared") {
            const typeName = StringifyType({ ...param.type, wrapType: undefined });
            throw new DSError(`Argument ${i + 1} of '${context}': parameter expects a shared type ($${typeName}), but '${arg.source ? sourceText(arg.source) : arg.name}' is not shared`);
        }
    }
}

// The editor marks what takes a lock, said by the code that writes the C++ so the two agree.
// A shared number or Bool is atomic, and an expression is not a variable to mark
function locks(name: string, type?: DTypes.Type) {
    if (type && DTypes.isPrimitive(type) && type.type !== DTypes.Primitive.String) return;
    const item = sourceName(name.replace(/^this->/, ""));
    if (/^\w+$/.test(item)) session.hints.push({ file: session.inputFileStack.getActive(), line: session.lineNumberStack.getActive(), kind: "lock", item });
}

export function Unwrap(value: DTypes.TypedValue): string {
    if (value.type.wrapType === "shared") {
        locks(value.name, value.type);
        return `${value.name}->get()`;
    }
    if (value.type.wrapType === "local") return `${value.name}.get()`;
    if (!value.type.pureCppClass && (DTypes.isStruct(value.type) || DTypes.isList(value.type))) return `${value.name}.get()`;
    return value.name;
}

// A const list or struct entering a mutable place is deep copied, so it cannot be changed through the new name
export function Detach(value: DTypes.TypedValue): DTypes.TypedValue {
    return value.type.const ? Isolate(value) : value;
}

// A list or struct, copied together with everything nested in it. A T? holding a class object is left alone:
// objects are references, a deepCopy would only copy the box around one
export function Isolate(value: DTypes.TypedValue): DTypes.TypedValue {
    const t = value.type;
    if (!isNested(t) || (DTypes.isOptional(t) && DTypes.isUserClass(t.typeArgs![0]))) return value;
    const plain = Plain(value);
    // an Optional is read with x!, not through a local handle's .get()
    return { ...TypeString({ ...plain.type, const: false, globalView: false, wrapType: DTypes.isOptional(plain.type) ? undefined : "local" }, `Daisy::deepCopy(${plain.name})`), copied: true };
}

export function DetachArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[]): DTypes.TypedValue[] {
    return args.map((a, i) => params[i] && !params[i].type.const && isNested(params[i].type) ? Detach(a) : a);
}

// What is stored inside a shared value must not stay reachable from outside it, also through a function's captures
function IntoShared(value: DTypes.TypedValue): DTypes.TypedValue {
    return DTypes.isFunction(value.type) ? TypeString(value.type, `Daisy::deepCopy(${value.name})`) : Isolate(value);
}

// The value held by a shared variable, for places that take a plain one
export function Plain(value: DTypes.TypedValue): DTypes.TypedValue {
    const t = value.type;
    if (t.wrapType !== "shared" || !(DTypes.isPrimitive(t) || DTypes.isList(t) || DTypes.isStruct(t) || DTypes.isOptional(t))) return value;
    // get() copies deeply under the lock, an Optional included
    locks(value.name, t);
    if (DTypes.isOptional(t)) return TypeString({ ...t, wrapType: undefined }, `${value.name}->get()`);
    if (!isNested(t)) return TypeString({ ...t, wrapType: undefined }, `${value.name}->get()`);
    const local: DTypes.Type = { ...t, wrapType: "local" };
    return TypeString(local, `${DTypes.toCpp(local)}(${value.name}->get())`);
}

export function PlainArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[]): DTypes.TypedValue[] {
    return args.map((a, i) => params[i]?.type.wrapType === "shared" ? a : Plain(a));
}

// The C++ arguments of a Bud function. A call behaves like a spawn: a plain list or struct parameter gets a full copy.
// const parameters and unsafe ones get the handle itself
export function CallArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[], other: (a: DTypes.TypedValue, i: number) => string): string[] {
    return args.map((a, i) => {
        const type = params[i]?.type;
        if (!type || type.wrapType === "shared" || !isNested(type)) return other(a, i);
        if (type.unsafe) return a.name;
        // reading a shared value already copies it
        return (type.const || a.type.wrapType === "shared" || a.locked ? Plain(a) : Isolate(a)).name;
    });
}

// already a Daisy::_Local that a variable can refer to: `let b = a` shares it. A plain list or struct
// (a parameter, an item, a field) is one too. Not a shared value or one read under a shared list's lock
export function isLocalValue(value: DTypes.TypedValue): boolean {
    const t = value.type;
    if (value.locked || !(DTypes.isStruct(t) || DTypes.isList(t))) return false;
    return t.wrapType === "local" || (!t.wrapType && !t.pureCppClass);
}

export function isNested(type: DTypes.Type): boolean {
    // a T? is copied where lists and structs are: it can hold one
    return !type.pureCppClass && (DTypes.isStruct(type) || DTypes.isList(type) || DTypes.isOptional(type));
}

// A value reached inside a shared one: every read copies it under the root's lock
function lockedRead(locked: NonNullable<DTypes.TypedValue["locked"]>, type: DTypes.Type): DTypes.TypedValue {
    return { ...TypeString(type, underLock(locked, `return Daisy::deepCopy(${locked.expr});`)), locked };
}

// A shared struct field is formatted while the lock is held: a copy of it still shares nested data
function printable(value: DTypes.TypedValue): string | undefined {
    if (!value.locked) return undefined;
    return underLock(value.locked, `return Daisy::util::toString(${value.locked.expr});`);
}

function underLock(locked: NonNullable<DTypes.TypedValue["locked"]>, body: string): string {
    locks(locked.root);
    return `${locked.root}->with([&](auto& __s){ ${body} })`;
}

export namespace Generator {

    export namespace Types {
        function templateHeader(typeParams?: DTypes.TypeParam[]): string {
            return typeParams ? `template <${typeParams.map(p => `typename${p.pack ? "..." : ""} ${p.name}`).join(", ")}> ` : "";
        }

        export function createStruct(struct: DTypes.Struct, typeParams?: DTypes.TypeParam[]): string
        {
            const printed = Object.keys(struct.properties).map((x, i) => ` + "${i ? ", " : ""}${sourceName(x)}: " + Daisy::util::repr(this->${x})`).join("");
            const name = struct.name.split("::").pop(); // declared inside its module's namespace
            return `\nexport ${templateHeader(typeParams)}struct ${name} {
            ${Object.entries(struct.properties).map(x => `${DTypes.toCpp(x[1])} ${x[0]};`).join("\n")}
            template <typename F> void _daisyEachField(F _daisyFn) { ${Object.keys(struct.properties).map(x => `_daisyFn(this->${x});`).join(" ")} }
            Daisy::String _daisyToString() const { return Daisy::String("${sourceName(name!)} {")${printed} + "}"; }
            bool operator==(const ${name}&) const = default; // field by field, see checkOperands
            };\n`
        }

        // the static function that builds an object with this constructor, every one ends in _Daisy_new
        export function constructorMaker(ctor?: DTypes.Function): string {
            return `${ctor?.cpp?.replace("constructor", "") ?? ""}_Daisy_new`;
        }

        // Objects are always held by shared_ptr, spawned methods keep theirs alive
        export function createClass(name: string, members: string, fields: string[], toString: boolean, ctor?: DTypes.Function, typeParams?: DTypes.TypeParam[], parent?: string): string {
            const self = typeParams ? `${name}<${typeParams.map(p => p.pack ? `${p.name}...` : p.name).join(", ")}>` : name;
            const base = parent ? `public ${parent}` : `public std::enable_shared_from_this<${self}>`;
            const makers = (ctor?.overloads ?? [ctor]).map(c => {
                const params = c?.params ?? [];
                const construct = c ? `__obj->${c.cpp ?? "constructor"}(${["Daisy::Threads::activeSlaveChannel", ...params.map(p => p.name)].join(", ")});\n` : "";
                return `static std::shared_ptr<${name}> ${constructorMaker(c)}(${params.map(p => DTypes.toCppTypedValue(p)).join(", ")}) {
Daisy::Threads::checkAlive();
auto __obj = std::make_shared<${name}>();
${construct}return __obj;
}`;
            }).join("\n");
            const lock = parent ? "" : "Daisy::_ObjectLock _daisyLock;\n";
            // what print() shows: virtual, so an object held as its parent class shows as itself
            const label = sourceName(name);
            const printed = toString ? "return Daisy::util::toString(this->toString(Daisy::Threads::activeSlaveChannel));"
                : !fields.length ? `return "${label}()";`
                : `auto __fields = [&]{ Daisy::_ObjectGuard __object(this->_daisyLock); return std::make_tuple(${fields.map(f => `Daisy::util::snapshot(this->${f})`).join(", ")}); }();
return Daisy::String("${label}(")${fields.map((f, i) => ` + "${i ? ", " : ""}${sourceName(f)}: " + Daisy::util::repr(std::get<${i}>(__fields))`).join("")} + ")";`;
            const show = `virtual Daisy::String _daisyShow() {
Daisy::util::_Printing __printing(this);
if (__printing.cycle) return "${label}(...)";
${printed}
}`;
            // copy(): deep copies of the fields in a new object of the same class
            const clone = `virtual std::shared_ptr<void> _daisyClone(std::map<const void *, std::shared_ptr<void>> &__seen) {
return Daisy::_clone(*this, __seen, [&](auto &__copy) {
${fields.map(f => `Daisy::_copyField(__copy.${f}, this->${f}, __seen);`).join("\n")}
});
}`;
            return `\nexport ${templateHeader(typeParams)}struct ${name} : ${base} {
${lock}static constexpr const char *_daisyName = "${label}";
${members}
${show}
${clone}
${makers}
};\n`;
        }

        // `declare type Name = {...} = "cppName"`: Name is cppName, from the module's namespace too
        export function declareStruct(name: string, cppName: string): string
        {
            const local = name.split("::").pop()!;
            if (local === cppName && !name.includes("::")) return "";
            return `\nexport using ${local} = ${cppName.startsWith("::") ? "" : "::"}${cppName};\n`;
        }

        export function instanceStruct(struct: Extract<DTypes.Type, { kind: "struct" }>, given: {name: string, value: DTypes.TypedValue}[]): DTypes.TypedValue
        {
            // a declared C++ struct is a plain value: its fields in their declared order
            if (struct.pureCppClass) {
                const values = Object.keys(struct.type.properties).map(f => given.find(x => x.name === f)?.value.name ?? "{}");
                return TypeString({ ...struct, wrapType: undefined }, `${struct.type.name}{${values.join(", ")}}`);
            }
            // C++ wants designated initializers in declaration order, Bud takes them in any order
            const order = Object.keys(struct.type.properties);
            const sorted = [...given].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
            const structExpr = `((${struct.type.name}){${sorted.map(x => `.${x.name} = ${x.value.name}`).join(",")}})`;
            const localType: DTypes.Type = { ...struct, wrapType: "local" };
            return TypeString(localType, `Daisy::_Local<${struct.type.name}>(${structExpr})`);
        }

    }

    export namespace Variables {
        // what a variable declared without a value holds. `{}` would leave the handle of a shared one null
        export function empty(cppType: string, isHandle: boolean): string {
            return isHandle ? `Daisy::defaultShared<${cppType}>()` : "{}";
        }

        export function shareObject(value: DTypes.TypedValue): DTypes.TypedValue {
            return { ...value, name: `Daisy::shareObject(${value.name})` };
        }

        export function create(name: string, value: DTypes.TypedValue, declaredType?: DTypes.Type): DTypes.TypedValue {
            const target = declaredType ?? value.type;
            const raw = Unwrap(value);

            let wrappedValue: string;
            if (target.wrapType === "shared") {
                wrappedValue = value.type.wrapType === "shared" ? value.name : `Daisy::NewShared(${raw})`;
            } else if (target.wrapType === "local" && (DTypes.isStruct(target) || DTypes.isList(target))) {
                wrappedValue = isLocalValue(value) ? value.name : `${DTypes.toCpp(target)}(${raw})`;
            } else if (DTypes.isPrimitive(target) && DTypes.isPrimitive(value.type)) {
                // `let Float x = 7` must hold a real Float, not an Integer
                wrappedValue = `static_cast<${DTypes.toCpp(target)}>(${raw})`;
            } else {
                wrappedValue = raw;
            }

            // not on lambdas: a const closure could not be called if it is mutable
            const constant = target.const && !target.rebindable && !DTypes.isFunction(target) ? "const " : "";
            return TypeString(target, `${constant}auto ${name} = ${wrappedValue};\n`);
        }

        // constant: the value is a literal, so a const global can be initialized where it is declared.
        // shortcut: other const globals are assigned in main() and stay mutable in C++, upgrade if their reads show up in profiles
        export function declareGlobal(name: string, value: DTypes.TypedValue, declaredType: DTypes.Type, constant = false): { forward: string; assign: string } | null {
            const cppType = DTypes.toCpp(declaredType);
            if (cppType === "auto") return null;

            const decl = create(name, value, declaredType);
            const eqIdx = decl.name.indexOf('=');
            const semiIdx = decl.name.lastIndexOf(';');
            const initExpr = decl.name.slice(eqIdx + 1, semiIdx).trim();

            if (constant) return { forward: `export const ${cppType} ${name} = ${initExpr};\n`, assign: "" };

            return {
                forward: `export ${cppType} ${name} = {};\n`,
                assign: `${name} = ${initExpr};\n`,
            };
        }

    }

    export namespace Statements {
        // shared: the function returns a handle, a plain value gets a new one
        export function return_(expr: DTypes.TypedValue, shared = false): DTypes.TypedValue {
            const value = !shared ? Unwrap(expr) : expr.type.wrapType === "shared" ? expr.name : `Daisy::NewShared(${Unwrap(expr)})`;
            const code = `return ${value};\n`;
            return TypeString(expr.type, code);
        }

        export function expressionStatement(expr: DTypes.TypedValue): DTypes.TypedValue {
            if (expr.unused) expr = { ...expr, name: expr.unused };
            const endsWithSemicolon = expr.name.endsWith(';\n') || expr.name.endsWith(';');
            const code = endsWithSemicolon ? `${expr.name}${expr.name.endsWith('\n') ? '' : '\n'}` : `${expr.name};\n`;
            return TypeString(expr.type, code);
        }

        export function assignment(target: string, value: DTypes.TypedValue, targetType: DTypes.Type): DTypes.TypedValue {
            const raw = Unwrap(value);
            const joined = value.join?.head === target ? value.join.parts.slice(1).join(", ") : undefined;
            if (targetType.wrapType === "shared") {
                locks(target, targetType);
                // appends under the lock, the new value is only copied out if it is used
                if (joined) {
                    const append = `${target}->with([&](auto& __v){ Daisy::listinsert(__v, ${value.join!.parts.slice(1).join("); Daisy::listinsert(__v, ")}); `;
                    return { ...TypeString(value.type, `${append}return Daisy::_Local(Daisy::deepCopy(__v)); })`), unused: `${append}})` };
                }
                if (value.step?.head === target) return TypeString(value.type, `${target}->add(${value.step.by})`);
                const lambdaBody = raw.replaceAll(`${target}->get()`, `__v`);
                return TypeString(value.type, `${target}->modify([&](auto __v){ return ${lambdaBody}; })`);
            }
            if (joined) return TypeString(value.type, `Daisy::listappend(${target}, ${joined})`);
            // `s = s + a + b` appends to s in place, building a new string each time is quadratic in a loop
            const [head, ...rest] = value.concat ?? [];
            if (head === target) {
                return TypeString(value.type, `${target} += ${rest.length === 1 ? rest[0] : `(${rest.join(" + ")})`}`);
            }
            // `b = a` makes b refer to a's list or struct, as `let b = a` does
            if (!targetType.pureCppClass && (DTypes.isStruct(targetType) || DTypes.isList(targetType)) && isLocalValue(value)) {
                return TypeString(value.type, `${target} = ${value.name}`);
            }
            if (targetType.wrapType === "local" && (DTypes.isStruct(targetType) || DTypes.isList(targetType))) {
                return TypeString(value.type, `${target}.get() = ${raw}`);
            }
            // no `;`: expressionStatement adds it, and an assignment can sit inside an expression
            return TypeString(value.type, `${target} = ${raw}`);
        }

        // A loop checks for a cancel, so timeout() stops a thread whose loop does only local work. That also
        // makes `while(true): x = x + 1` legal C++ (a loop with no side effects is undefined behavior).
        // shortcut: checks every 1024 passes, as checking each pass cost 16% on tight loops; a pass that runs
        // for long without calls waits up to 1023 passes to stop. Use a cheaper flag read if that matters
        export function loop(header: string, body: string): string {
            return `{\nunsigned __daisyPasses = 0;\n${header} {\nif (!(++__daisyPasses & 1023)) Daisy::Threads::checkAlive();\n${body}}\n}\n`;
        }

        export function while_(condition: DTypes.TypedValue, body: string): DTypes.TypedValue {
            const code = loop(`while (${Unwrap(condition)})`, body);
            return TypeString({ kind: "primitive", type: DTypes.Primitive.None }, code);
        }

        export function if_(condition: DTypes.TypedValue, thenBody: string, elifBranches: Array<{ condition: DTypes.TypedValue, body: string }>, elseBody?: string): DTypes.TypedValue {
            let code = `if (${Unwrap(condition)}) {\n${thenBody}}\n`;

            for (const elifBranch of elifBranches) {
                code += `else if (${Unwrap(elifBranch.condition)}) {\n${elifBranch.body}}\n`;
            }

            if (elseBody) {
                code += `else {\n${elseBody}}\n`;
            }

            return TypeString({ kind: "primitive", type: DTypes.Primitive.None }, code);
        }

        const nothing = (code: string) => TypeString({ kind: "primitive", type: DTypes.Primitive.None }, code);

        export function repeat(counter: string, start: string, end: string, body: string): DTypes.TypedValue {
            return nothing(loop(`for (Daisy::Integer ${counter} = ${start}; ${counter} < ${end}; ${counter}++)`, body));
        }

        // Thread cancellation must not be caught, it has to unwind the thread
        export function try_(body: string, errorName: string, handler: string): DTypes.TypedValue {
            return nothing(`try {\n${body}} catch (const Daisy::_CancelledException&) {\nthrow;\n} catch (const std::exception& __e) {\nDaisy::String ${errorName} = __e.what();\n${handler}}\n`);
        }

        // object: a shared class object, whose own lock is held
        export function lock(value: DTypes.TypedValue, guard: string, object: boolean, body: string): DTypes.TypedValue {
            const take = object ? `Daisy::_ObjectGuard ${guard}(${value.name}->_daisyLock);` : `auto ${guard} = ${value.name}->lock();`;
            return nothing(`{\n${take}\n${body}}\n`);
        }
    }

    export namespace Expressions {
        export function awaitChildren(): DTypes.TypedValue {
            return TypeString(DTypes.resolve("None"), "Daisy::Threads::awaitChildren()");
        }

        export function threadId(): DTypes.TypedValue {
            return TypeString(DTypes.resolve("Integer"), "Daisy::Threads::threadId()");
        }

        export function threadCancelled(): DTypes.TypedValue {
            return TypeString(DTypes.resolve("Bool"), "Daisy::Threads::threadCancelled()");
        }

        export function byteLiteral(value: DTypes.TypedValue, type: DTypes.Type): DTypes.TypedValue {
            return TypeString(type, `static_cast<Daisy::Byte>(${Unwrap(value)})`);
        }

        export function copyObjects(value: DTypes.TypedValue, type: DTypes.Type): DTypes.TypedValue {
            return TypeString(type, `Daisy::copyObjects(${value.name})`);
        }

        export function shareCopy(value: DTypes.TypedValue, type: DTypes.Type): DTypes.TypedValue {
            return TypeString(type, `Daisy::NewShared(${Unwrap(Isolate(value))})`);
        }

        export function parallelMap(list: DTypes.TypedValue, item: string, spawned: DTypes.TypedValue, type: DTypes.Type): DTypes.TypedValue {
            return TypeString(type, `Daisy::Threads::parallelMap(${Unwrap(Plain(list))}, [&](const auto &${item}) { return ${spawned.name}; })`);
        }


        export function interpolateString(builder: (string | DTypes.TypedValue)[]): DTypes.TypedValue
        {
            builder.forEach(x => { if (typeof x != 'string') rejectFuture(x.type); });
            const res = builder.map(x => typeof x == 'string'? stringLiteral(x).name : printable(x) ?? `Daisy::util::toString(${x.name})`).join(" + ")
            return TypeString(DTypes.resolve("String"), `(${res})`);
        }

        export function binaryOp(left: DTypes.TypedValue, op: string, right: DTypes.TypedValue): DTypes.TypedValue {
            rejectFuture(left.type);
            rejectFuture(right.type);
            const leftExpr = Unwrap(left);
            const rightExpr = Unwrap(right);
            if (op === '**') {
                // Integer ** Integer stays an Integer, anything with a Float becomes a Float
                const bothInt = DTypes.isInteger(left.type) && DTypes.isInteger(right.type);
                return bothInt
                    ? TypeString(DTypes.resolve("Integer"), `Daisy::util::ipow(${leftExpr}, ${rightExpr})`)
                    : TypeString(DTypes.resolve("Float"), `static_cast<Daisy::Float>(std::pow(${leftExpr}, ${rightExpr}))`);
            }
            const helper = op === '/' ? "divide" : op === '%' ? "modulo" : undefined;
            let code = helper ? `Daisy::util::${helper}(${leftExpr}, ${rightExpr})` : `${leftExpr} ${op} ${rightExpr}`;
            const isCmp = ['==','!=','<','>','<=','>='].includes(op);
            if (isCmp) return TypeString(DTypes.resolve("Bool"), code);
            const { wrapped, wrapType, ...leftStripped } = left.type as any;
            const { wrapped: _w, wrapType: _wt, ...rightStripped } = right.type as any;
            const resultType = DTypes.isFloat(right.type) ? rightStripped : leftStripped;
            // C++ promotes Byte op Byte to int
            const isByte = (t: DTypes.Type) => DTypes.isPrimitive(t) && t.type === DTypes.Primitive.Byte;
            if (isByte(left.type) && isByte(right.type) && ['+','-','*','/','%'].includes(op)) code = `static_cast<${DTypes.Primitive.Byte}>(${code})`;
            return TypeString(resultType, code);
        }

        // x?, x! and x.valueOr(d) on a shared T?: each one step under its lock. x! is a copy that remembers the lock
        // (lockedRead), so x!.push(1) or x!.field = v change the value inside under the lock too
        // `a + b` on lists makes a new one, holding the same items as `[x, y]` does: nested lists stay references,
        // except from a const source, whose items are copied with it
        export function listJoin(left: DTypes.TypedValue, right: DTypes.TypedValue, itemType: DTypes.Type): DTypes.TypedValue {
            const deep = isNested(itemType) || DTypes.isFunction(itemType);
            const part = (v: DTypes.TypedValue) => {
                if (v.join) return v.join.parts;
                // reading a shared list already copies it
                if (v.type.wrapType === "shared") return [`${v.name}->get()`];
                return [deep && (v.type.const || v.type.globalView) && !v.locked ? `Daisy::deepCopy(${v.name})` : v.name];
            };
            const parts = [...part(left), ...part(right)];
            const type: DTypes.Type = { ...DTypes.resolveGeneric("List", itemType), wrapType: "local" };
            const code = `Daisy::listconcat<${DTypes.toCpp(itemType)}>(${parts.join(", ")})`;
            return { ...TypeString(type, code), join: { head: left.join?.head ?? left.name, parts } };
        }

        export function sharedOptional(object: DTypes.TypedValue, method: string, args: DTypes.TypedValue[], returnType: DTypes.Type): DTypes.TypedValue {
            const argsStr = args.map(a => Plain(a).name).join(", ");
            locks(object.name, object.type);
            if (method === "get") return lockedRead({ root: object.name, expr: `__s.get(${argsStr})` }, returnType);
            const call = `__s.${method}(${argsStr})`;
            return TypeString(returnType, `${object.name}->with([&](auto& __s){ return ${isNested(returnType) ? `Daisy::deepCopy(${call})` : call}; })`);
        }

        export function methodCall(object: DTypes.TypedValue, method: DTypes.Function, args: DTypes.TypedValue[], methodDef: DTypes.Function): DTypes.TypedValue {
            const intoShared = object.type.wrapType === "shared" || !!object.locked;
            args = method.mutates ? args.map((a, i) => i ? (intoShared ? IntoShared(a) : Detach(a)) : a) : DetachArgs(args, method.params);
            // a receiver stays as it is (see below), print formats a shared value under its lock
            const hasSelf = method.isPseudomethod && method.params[0]?.name === "self";
            if (!method.variadic) args = args.map((a, i) => (i === 0 && hasSelf) || method.params[i]?.type.wrapType === "shared" ? a : Plain(a));
            const argsStr = args.map(a => (method.variadic ? printable(a) : undefined) ?? a.name).join(", ");
            if (method.isPseudomethod) {
                // A shared receiver is passed to the builtin under its lock, so the call is atomic
                const call = `${method.cname}(${argsStr})`;
                // a list or struct handed out must not point back into the shared value
                const result = isNested(methodDef.returnType) ? `Daisy::deepCopy(${call})` : call;
                if (object.type.wrapType === "shared") locks(object.name, object.type);
                const code = object.type.wrapType === "shared"
                    ? `${object.name}->with([&](auto& __self){ return ${result}; })`
                    : object.locked
                        ? underLock(object.locked, `auto&& __self = ${Unwrap({ ...object, name: object.locked.expr })}; return ${result};`)
                        : call;
                return TypeString(methodDef.returnType, code);
            }
            else {
                const code = `${object.name}.${method.cname ?? method.name}(${argsStr})`;
                return TypeString(methodDef.returnType, code);
            }
        }

        export function propertyAccess(object: DTypes.TypedValue, field: string, type: DTypes.Type, setterValue?: DTypes.TypedValue): DTypes.TypedValue
        {
            const obj = RemoveType(object);
            const wrapType = object.type.wrapType;
            const isWrappedLocal = wrapType === "local" || (
                !wrapType && !object.type.pureCppClass &&
                (DTypes.isStruct(object.type) || DTypes.isList(object.type))
            );
            const accessor = isWrappedLocal ? `${obj}.get().${field}`
                           : `${obj}.${field}`;

            if (setterValue) {
                if (wrapType === "shared") {
                    const typeName = (object.type as any).type.name;
                    locks(object.name);
                    return TypeString(DTypes.resolve("None"), `${obj}->setProperty(&${typeName}::${field}, [&](auto __v){ return ${RemoveType(setterValue)}; });\n`);
                }
                if (object.locked) {
                    return TypeString(DTypes.resolve("None"), `${underLock(object.locked, `${object.locked.expr}.get().${field} = ${RemoveType(IntoShared(setterValue))};`)};\n`);
                }
                return TypeString(DTypes.resolve("None"), `${accessor} = ${RemoveType(setterValue)};\n`);
            }

            if (wrapType === "shared") return lockedRead({ root: obj as string, expr: `__s.${field}` }, type);
            if (object.locked) {
                const expr = `${object.locked.expr}${isWrappedLocal ? ".get()" : ""}.${field}`;
                return lockedRead({ root: object.locked.root, expr }, type);
            }
            return TypeString(type, accessor);
        }

        export function await_(expression: DTypes.TypedValue): DTypes.TypedValue {
            const item = DTypes.isList(expression.type) ? expression.type.type.itemType : undefined;
            if (item && DTypes.isClass(item) && item.type.methods.await) return awaitList(expression, item.type.methods.await.returnType);

            let returnType: DTypes.Type = { kind: "primitive", type: DTypes.Primitive.None };

            if (DTypes.isClass(expression.type) && expression.type.type.methods?.await) {
                returnType = expression.type.type.methods.await.returnType;
            }

            const code = `${expression.name}.await()`;
            return TypeString(returnType, code);
        }

        function awaitList(list: DTypes.TypedValue, result: DTypes.Type): DTypes.TypedValue {
            const type: DTypes.Type = DTypes.isPrimitive(result) && result.type === DTypes.Primitive.None
                ? result
                : { ...DTypes.resolveGeneric("List", result), wrapType: "local" };
            return TypeString(type, `Daisy::Threads::awaitAll(${Unwrap(list)})`);
        }

        export function lambda(params: { name: string; type?: DTypes.Type }[], body: DTypes.TypedValue, capture: string, returnType?: DTypes.Type): DTypes.TypedValue {
            const paramList = [...params.map(p => `${p.type?.const ? "const " : ""}auto ${p.name}`), "auto..."].join(', ');
            const fnType: DTypes.Type = {
                kind: "function",
                type: {
                    name: "lambda",
                    params: params.map(p => ({ name: p.name, type: p.type ?? { kind: "any" } as DTypes.Type })),
                    returnType: body.type
                }
            };
            // mutable: a captured list or struct is a handle to the same data, and stays modifiable
            const mutable = capture === "&" ? "" : " mutable";
            // a returned lambda must become a std::function, or map and friends would make lists of its closure type
            const declared = returnType ?? body.type;
            const cppReturn = DTypes.isFunction(declared) ? DTypes.toCpp(declared) : "auto";
            const arrow = /\bauto\b/.test(cppReturn) ? "" : ` -> ${cppReturn}`;
            return TypeString(fnType, `[${capture}](${paramList})${mutable}${arrow} { return ${body.name}; }`);
        }

        export function floatLiteral(value: string): DTypes.TypedValue {
            const code = `static_cast<${DTypes.Primitive.Float}>(${value})`;
            return TypeString(DTypes.resolve("Float"), code);
        }

        // Kept as source text, so big integers are not rounded through a double
        export function integerLiteral(value: string): DTypes.TypedValue {
            const code = `static_cast<${DTypes.Primitive.Integer}>(${value})`;
            return TypeString(DTypes.resolve("Integer"), code);
        }

        // value is the raw text between the quotes. Escapes are kept, bare quotes and newlines are escaped
        export function stringLiteral(value: string): DTypes.TypedValue {
            const escaped = value.replace(/\\[\s\S]|"|\n/g, m => m === '"' ? '\\"' : m === '\n' ? '\\n' : m === '\\$' ? '$' : m);
            return TypeString(DTypes.resolve("String"), `Daisy::String("${escaped}")`);
        }

        export function genList(itemType: DTypes.Type, size: string): DTypes.TypedValue {
            const inner = DTypes.toCpp(itemType);
            const listType: DTypes.Type = { ...DTypes.resolveGeneric("List", itemType), wrapType: "local" };
            return TypeString(listType, `Daisy::LocalList<${inner}>(Daisy::List<${inner}>(static_cast<std::size_t>(${size})))`);
        }

        // as: the item type, when the list is built as a parent class of its items (see Widen)
        export function arrayLiteral(entries: DTypes.TypedValue[], as?: DTypes.Type): DTypes.TypedValue {
            // the new list holds its own entries, so a const source doesn't make them const
            const first = as ?? entries[0].type;
            const itemType = first.const ? { ...first, const: false } : first;
            const inner = DTypes.toCpp(itemType);
            const elems = entries.map(x => RemoveType(x)).join(", ");
            const code = `Daisy::LocalList<${inner}>(Daisy::List<${inner}>{${elems}})`;
            const listType: DTypes.Type = { ...DTypes.resolveGeneric("List", itemType), wrapType: "local" };
            return { ...TypeString(listType, code), elements: entries };
        }

        export function arrayIndex(object: DTypes.TypedValue, itemType: DTypes.Type, index: DTypes.TypedValue, setterValue?: DTypes.TypedValue): DTypes.TypedValue {
            // inside a shared struct, or a nested item of a shared list: stay under the root's lock
            const shared = object.type.wrapType === "shared";
            if (object.locked || (shared && !setterValue && isNested(itemType))) {
                const list = object.locked ? Unwrap({ ...object, name: object.locked.expr }) : "__s";
                const locked = { root: object.locked?.root ?? object.name, expr: `Daisy::at(${list}, ${Unwrap(index)})` };
                if (!setterValue) return lockedRead(locked, itemType);
                return TypeString(DTypes.resolve("None"), `${underLock(locked, `${locked.expr} = ${IntoShared(setterValue).name};`)};`);
            }

            if (setterValue) {
                if (shared) {
                    locks(object.name);
                    const code = `${RemoveType(object)}->setAt(${Unwrap(index)}, [&](auto __v){ return ${RemoveType(setterValue)}; });`;
                    return TypeString(DTypes.resolve("None"), code);
                }
                else {
                    const code = `Daisy::at(${Unwrap(object)}, ${Unwrap(index)}) = ${RemoveType(setterValue)};`;
                    return TypeString(DTypes.resolve("None"), code);
                }
            }
            else {
                // not get(), which would copy the whole list to read one item
                if (shared) return TypeString(itemType, `${object.name}->at(${Unwrap(index)})`);
                const objectCode = Unwrap(object);
                const indexCode = Unwrap(index);
                const code = `Daisy::at(${objectCode}, ${indexCode})`;

                return TypeString(itemType, code);
            }
        }
    }

    export namespace Functions {
        // a spawn whose handle is thrown away reports its own error, from `where`
        export function unheld(value: DTypes.TypedValue, where: string): DTypes.TypedValue {
            return { ...value, name: value.name.replace("Daisy::Threads::spawn(", () => `Daisy::Threads::spawnUnheld(${where}, `) };
        }

        // A builtin used as a value. A C++ name may be a template, which is not one, so it is wrapped. The fixed arity
        // makes map() pass print the item without its index
        export function builtinValue(cname: string, arity: number): string {
            const args = Array.from({ length: arity }, (_, i) => `__a${i}`);
            const call = `${cname}(${args.map(x => `std::forward<decltype(${x})>(${x})`).join(", ")})`;
            return `[](${args.map(x => `auto&& ${x}`).join(", ")}) -> decltype(${call}) { return ${call}; }`;
        }

        // A def used as a value takes SlaveChannel as its first arg (DAISY_FUNCTION), which Daisy::Threads::call() hides.
        // The return type keeps the wrapper from accepting arguments the function does not take: map() tries (item, index) first
        export function defValue(target: string): string {
            return `[&](auto&&... __a) -> decltype(${target}(Daisy::Threads::activeSlaveChannel, std::forward<decltype(__a)>(__a)...)) { return Daisy::Threads::call(${target}, std::forward<decltype(__a)>(__a)...); }`;
        }

         export function create(func: DTypes.Function): string {
            let returnType = DTypes.toCpp(func.returnType);
            // a comma in `Name<A, B>` would split the macro's arguments, parentheses keep it whole
            if (returnType.includes(",")) returnType = `__typeof__(${returnType})`;
            const params = func.params
                .map(p => `${DTypes.toCppTypedValue(p)}`)
                .join(", ");
            return `DAISY_FUNCTION(${returnType}, ${func.cpp ?? func.name}, ${params})\n`;
        }

        // for functions that call each other, ahead of their bodies
        export function prototype(func: DTypes.Function): string {
            const params = ["const Daisy::Threads::SlaveChannel &", ...func.params.map(p => DTypes.toCppTypedValue(p))];
            return `export ${DTypes.toCpp(func.returnType)} ${func.cpp ?? func.name}(${params.join(", ")});\n`;
        }

        // virtual: the class has a parent or children, so an override is found through a parent's handle
        export function method(func: DTypes.Function, virtual = false): string {
            const params = ["const Daisy::Threads::SlaveChannel &__DAISY_channel", ...func.params.map(p => DTypes.toCppTypedValue(p))];
            return `${virtual ? "virtual " : ""}${DTypes.toCpp(func.returnType)} ${func.cpp ?? func.name}(${params.join(", ")}) {\nDaisy::Threads::checkAlive();\nDaisy::_ObjectGuard __object(this->_daisyLock);\n`;
        }

        export function end(): string {
            return "\n}\n";
        }

        export function call(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
            // builtins and C++ functions take plain values, only Bud functions follow the copy rules
            const bud = !func.cname || func.isValue || func.cname.endsWith("_Daisy_new");
            if (!bud) args = DetachArgs(args, func.params);
            // variadic builtins (print) get the shared pointer itself, so it is formatted under its lock
            const plain = (a: DTypes.TypedValue, i: number) => (func.variadic ? printable(a) : undefined) ?? (func.params[i]?.type?.wrapType === "shared" || (func.variadic && a.type.wrapType === "shared") ? RemoveType(a) as string : Unwrap(a));
            const argsStr = (bud ? CallArgs(args, func.params, plain) : args.map(plain)).join(", ");
            // a lazy builtin (waitUntil) gets its argument unevaluated
            if (func.lazy) return TypeString(func.returnType, `${func.cname}([&]{ return ${argsStr}; })`);
            if (func.receiver) {
                const methodArgs = ["Daisy::Threads::activeSlaveChannel", argsStr].filter(Boolean).join(", ");
                return TypeString(func.returnType, `${func.receiver}->${func.cpp ?? func.name}(${methodArgs})`);
            }
            // Use cname if available (built-in functions), otherwise wrap user-defined with Daisy::Threads::call
            const callExpr = func.cname ? `${func.cname}(${argsStr})` : `Daisy::Threads::call(${func.cpp ?? func.name} ${argsStr.length == 0 ? "" : ","} ${argsStr})`;
            return TypeString(func.returnType, callExpr);
        }

        export function spawn(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
            const handlerType = DTypes.resolveGeneric("Handler", func.returnType);
            args = DetachArgs(args, func.params);
            // spawn() copies the arguments itself, `alias` keeps it from copying unsafe ones
            const argsStr = args.map((a, i) => func.params[i]?.type?.unsafe ? `Daisy::alias(${a.name})` : func.params[i]?.type?.wrapType === "shared" ? RemoveType(a) as string : Unwrap(a)).join(", ");

            if (func.receiver) {
                // The thread holds the object while it runs. It moves it out of the lambda because the
                // future keeps the lambda, and the object may own that future (a reference cycle)
                const run = `[__held = ${func.receiver}](auto __ch, auto... __a) mutable { auto __obj = std::move(__held); Daisy::_spawnedMethod = &__obj->_daisyLock; return __obj->${func.cpp ?? func.name}(__ch, std::move(__a)...); }`;
                return TypeString(handlerType, `Daisy::Threads::spawn(${[run, argsStr].filter(Boolean).join(", ")})`);
            }

            if (func.isValue) {
                // passed as an argument, so the thread gets its own copy of what the function captured
                const run = `[](auto, auto __f, auto... __a) { return __f(std::move(__a)...); }`;
                const values = PlainArgs(args, func.params).map(a => a.name); // as in a direct call of the value
                return TypeString(handlerType, `Daisy::Threads::spawn(${[run, func.cname, ...values].join(", ")})`);
            }

            if (func.cname) {
                // Builtin/pseudomethod: doesn't accept SlaveChannel - wrap in a lambda. Arguments are passed to
                // spawn so the thread gets copies. C++ objects stay captured, some of them cannot be copied
                if (func.mutates && args[0].type.wrapType === "shared") throw new DSError(`'${func.name}' on a shared value cannot be spawned, call it directly`);
                const kept = args.map(a => a.type.pureCppClass && a.type.wrapType !== "shared");
                const inner = args.map((a, i) => kept[i] ? Unwrap(a) : `__a${i}`);
                const outer = args.flatMap((_, i) => kept[i] ? [] : [`auto __a${i}`]);
                const passed = args.flatMap((a, i) => kept[i] ? [] : [func.params[i]?.type?.wrapType === "shared" ? RemoveType(a) as string : Unwrap(a)]);
                const run = `[=](${["auto", ...outer].join(", ")}) mutable { return ${func.cname}(${inner.join(", ")}); }`;
                return TypeString(handlerType, `Daisy::Threads::spawn(${[run, ...passed].join(", ")})`);
            }

            return TypeString(handlerType, `Daisy::Threads::spawn(${func.cpp ?? func.name}${argsStr.length === 0 ? "" : `, ${argsStr}`})`);
        }
    }
}
