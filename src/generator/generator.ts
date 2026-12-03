// @todo move out specific strings into proper namespace like instead of raw Daisy::List it should be Gen.Daisy.List
// @todo some kind of marker that something should be in global code instead of just having walker and globalCode handler it

import { DTypes } from "../compiler/DTypes";
import { DSError } from "../compiler/DSError";
import { RemoveType, TypeString } from "../compiler/walker";

// export function StringifyType(type: DTypes.Type): string {
//     if (DTypes.isPrimitive(type)) return type.type.replace('Daisy::', '');
//     if (DTypes.isList(type)) return `List<${StringifyType(type.type.itemType)}>`;
//     if (DTypes.isClass(type)) return type.type.name;
//     if (DTypes.isStruct(type)) return type.type.name;
//     if (DTypes.isAny(type)) return 'any';
//     if (type.kind === 'function') {
//         const params = type.type.params.map(p => StringifyType(p.type)).join(', ');
//         return `(${params}) -> ${StringifyType(type.type.returnType)}`;
//     }
//     return JSON.stringify(type);
// }

export function StringifyType(type: DTypes.Type): string {
    let res = "";
    if (DTypes.isPrimitive(type)) res = type.type.replace('Daisy::', '');
    if (DTypes.isList(type)) res = `List<${StringifyType(type.type.itemType)}>`;
    if (DTypes.isClass(type)) res = type.type.name;
    if (DTypes.isStruct(type)) res = type.type.name;
    if (DTypes.isAny(type)) res = 'any';
    if (type.kind === 'function') {
        const params = type.type.params.map(p => StringifyType(p.type)).join(', ');
        res = `(${params}) -> ${StringifyType(type.type.returnType)}`;
    }

    const wasFound = res != "";

    if (type.wrapType === "shared") {
        res = "shared " + res
    }

    // console.log(res, type)

    return wasFound? res : JSON.stringify(type);
}


export function CompareTypes(actual: DTypes.Type, expected: DTypes.Type): boolean {
    if (DTypes.isAny(expected) || DTypes.isAny(actual)) return true;
    if (actual.kind !== expected.kind) return false;
    if (actual.kind === "function" && expected.kind === "function") {
        const ap = actual.type.params, ep = expected.type.params;
        if (ap.length !== ep.length) return false;
        if (!ap.every((p, i) => CompareTypes(p.type, ep[i].type))) return false;
        return CompareTypes(actual.type.returnType, expected.type.returnType);
    }
    const stripWrapped = (t: DTypes.Type) => { const { wrapped, wrapType, ...rest } = t as any; return rest; };
    const matchesDirectly = StringifyType(stripWrapped(actual)) === StringifyType(stripWrapped(expected));
    const matchesCast: boolean = expected.autoCasts != undefined && expected.autoCasts.includes(actual);

    return matchesCast || matchesDirectly;
}

export function CheckArgumentTypes(args: DTypes.TypedValue[], params: DTypes.TypedValue[], context: string, variadic: boolean = false): void {
    const checkCount = variadic ? Math.min(args.length, params.length) : args.length;
    for (let i = 0; i < checkCount; i++) {
        const arg = args[i];
        const param = params[i];

        if (!CompareTypes(arg.type, param.type)) {
            throw new DSError(`Argument ${i + 1} of '${context}': expected ${StringifyType(param.type)}, got ${StringifyType(arg.type)}`);
        }

        if (param.type.wrapType === "shared" && arg.type.wrapType !== "shared") {
            const typeName = DTypes.isPrimitive(param.type) ? param.type.type.replace('Daisy::', '') : StringifyType(param.type);
            throw new DSError(`Argument ${i + 1} of '${context}': parameter expects a shared type ($${typeName}), but '${arg.name}' is not shared`);
        }
    }
}

export function Unwrap(value: DTypes.TypedValue): string {
    if (value.type.wrapType === "shared") return `${value.name}->get()`;
    if (value.type.wrapType === "local") return `${value.name}.get()`;
    if (!value.type.pureCppClass && (DTypes.isStruct(value.type) || DTypes.isList(value.type))) return `${value.name}.get()`;
    return value.name;
}

// A const list or struct entering a mutable place is deep copied, so it cannot be changed through the new name
export function Detach(value: DTypes.TypedValue): DTypes.TypedValue {
    if (!value.type.const || !isNested(value.type)) return value;
    return TypeString({ ...value.type, const: false, wrapType: "local" }, `Daisy::deepCopy(${value.name})`);
}

export function DetachArgs(args: DTypes.TypedValue[], params: DTypes.TypedValue[]): DTypes.TypedValue[] {
    return args.map((a, i) => params[i] && !params[i].type.const && isNested(params[i].type) ? Detach(a) : a);
}

export function isNested(type: DTypes.Type): boolean {
    return !type.pureCppClass && (DTypes.isStruct(type) || DTypes.isList(type));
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
    return `${locked.root}->with([&](auto& __s){ ${body} })`;
}

export namespace Generator {

    export namespace Types {
        export function createStruct(struct: DTypes.Struct): string
        {
            const printed = Object.keys(struct.properties).map((x, i) => ` + "${i ? ", " : ""}${x}: " + Daisy::util::repr(this->${x})`).join("");
            return `\nexport struct ${struct.name} {
            ${Object.entries(struct.properties).map(x => `${DTypes.toCpp(x[1])} ${x[0]};`).join("\n")}
            template <typename F> void _daisyEachField(F _daisyFn) { ${Object.keys(struct.properties).map(x => `_daisyFn(this->${x});`).join(" ")} }
            Daisy::String _daisyToString() const { return Daisy::String("${struct.name} {")${printed} + "}"; }
            };\n`
        }

        // Objects are always held by shared_ptr, spawned methods keep theirs alive
        export function createClass(name: string, members: string, ctor?: DTypes.Function, typeParams?: DTypes.TypeParam[]): string {
            const template = typeParams ? `template <${typeParams.map(p => `typename${p.pack ? "..." : ""} ${p.name}`).join(", ")}> ` : "";
            const self = typeParams ? `${name}<${typeParams.map(p => p.pack ? `${p.name}...` : p.name).join(", ")}>` : name;
            const params = ctor?.params ?? [];
            const construct = ctor ? `__obj->constructor(${["Daisy::Threads::activeSlaveChannel", ...params.map(p => p.name)].join(", ")});\n` : "";
            return `\nexport ${template}struct ${name} : public std::enable_shared_from_this<${self}> {
${members}
static std::shared_ptr<${name}> _Daisy_new(${params.map(p => DTypes.toCppTypedValue(p)).join(", ")}) {
Daisy::Threads::checkAlive();
auto __obj = std::make_shared<${name}>();
${construct}return __obj;
}
};\n`;
        }

        export function instanceStruct(struct: Extract<DTypes.Type, { kind: "struct" }>, given: {name: string, value: DTypes.TypedValue}[]): DTypes.TypedValue
        {
            const structExpr = `((${struct.type.name}){${given.map(x => `.${x.name} = ${x.value.name}`).join(",")}})`;
            const localType: DTypes.Type = { ...struct, wrapType: "local" };
            return TypeString(localType, `Daisy::_Local<${struct.type.name}>(${structExpr})`);
        }

    }

    export namespace Variables {
        export function create(name: string, value: DTypes.TypedValue, declaredType?: DTypes.Type): DTypes.TypedValue {
            const target = declaredType ?? value.type;
            const raw = Unwrap(value);

            let wrappedValue: string;
            if (target.wrapType === "shared") {
                wrappedValue = value.type.wrapType === "shared" ? value.name : `Daisy::NewShared(${raw})`;
            } else if (target.wrapType === "local" && (DTypes.isStruct(target) || DTypes.isList(target))) {
                wrappedValue = value.type.wrapType === "local" ? value.name : `${DTypes.toCpp(target)}(${raw})`;
            } else if (DTypes.isPrimitive(target) && DTypes.isPrimitive(value.type)) {
                // `let Float x = 7` must hold a real Float, not an Integer
                wrappedValue = `static_cast<${DTypes.toCpp(target)}>(${raw})`;
            } else {
                wrappedValue = raw;
            }

            return TypeString(target, `auto ${name} = ${wrappedValue};\n`);
        }

        export function declareGlobal(name: string, value: DTypes.TypedValue, declaredType: DTypes.Type): { forward: string; assign: string } | null {
            const cppType = DTypes.toCpp(declaredType);
            if (cppType === "auto") return null;

            const decl = create(name, value, declaredType);
            const eqIdx = decl.name.indexOf('=');
            const semiIdx = decl.name.lastIndexOf(';');
            const initExpr = decl.name.slice(eqIdx + 1, semiIdx).trim();

            return {
                forward: `export ${cppType} ${name} = {};\n`,
                assign: `${name} = ${initExpr};\n`,
            };
        }

    }

    export namespace Statements {
        export function return_(expr: DTypes.TypedValue): DTypes.TypedValue {
            const code = `return ${Unwrap(expr)};\n`;
            return TypeString(expr.type, code);
        }

        export function expressionStatement(expr: DTypes.TypedValue): DTypes.TypedValue {
            const endsWithSemicolon = expr.name.endsWith(';\n') || expr.name.endsWith(';');
            const code = endsWithSemicolon ? `${expr.name}${expr.name.endsWith('\n') ? '' : '\n'}` : `${expr.name};\n`;
            return TypeString(expr.type, code);
        }

        export function assignment(target: string, value: DTypes.TypedValue, targetType: DTypes.Type): DTypes.TypedValue {
            const raw = Unwrap(value);
            if (targetType.wrapType === "shared") {
                const lambdaBody = raw.replaceAll(`${target}->get()`, `__v`);
                return TypeString(value.type, `${target}->modify([&](auto __v){ return ${lambdaBody}; });\n`);
            }
            if (targetType.wrapType === "local" && (DTypes.isStruct(targetType) || DTypes.isList(targetType))) {
                return TypeString(value.type, `${target}.get() = ${raw};\n`);
            }
            return TypeString(value.type, `${target} = ${raw};\n`);
        }

        export function while_(condition: DTypes.TypedValue, body: string): DTypes.TypedValue {
            const code = `while (${Unwrap(condition)}) {\n${body}}\n`;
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

        export function break_(): DTypes.TypedValue {
            return TypeString({ kind: "primitive", type: DTypes.Primitive.None }, "break;\n");
        }
    }

    export namespace Expressions {

        export function interpolateString(builder: (string | DTypes.TypedValue)[]): DTypes.TypedValue
        {
            const res = builder.map(x => typeof x == 'string'? stringLiteral(x).name : printable(x) ?? `Daisy::util::toString(${x.name})`).join(" + ")
            return TypeString(DTypes.resolve("String"), `(${res})`);
        }

        export function binaryOp(left: DTypes.TypedValue, op: string, right: DTypes.TypedValue): DTypes.TypedValue {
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

        export function methodCall(object: DTypes.TypedValue, method: DTypes.Function, args: DTypes.TypedValue[], methodDef: DTypes.Function): DTypes.TypedValue {
            args = method.mutates ? args.map((a, i) => i ? Detach(a) : a) : DetachArgs(args, method.params);
            const argsStr = args.map(a => (method.variadic ? printable(a) : undefined) ?? a.name).join(", ");
            if (method.isPseudomethod) {
                if (method.cname) {
                    // A shared receiver is passed to the builtin under its lock, so the call is atomic
                    const call = `${method.cname}(${argsStr})`;
                    // a list or struct handed out must not point back into the shared value
                    const result = isNested(methodDef.returnType) ? `Daisy::deepCopy(${call})` : call;
                    const code = object.type.wrapType === "shared"
                        ? `${object.name}->with([&](auto& __self){ return ${result}; })`
                        : object.locked
                            ? underLock(object.locked, `auto&& __self = ${Unwrap({ ...object, name: object.locked.expr })}; return ${result};`)
                            : call;
                    return TypeString(methodDef.returnType, code);
                } else {
                    // Imported user-defined function - needs SlaveChannel via Daisy::Threads::call
                    const code = `Daisy::Threads::call(${method.name}${argsStr.length ? `, ${argsStr}` : ''})`;
                    return TypeString(methodDef.returnType, code);
                }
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
                    return TypeString(DTypes.resolve("None"), `${obj}->setProperty(&${typeName}::${field}, [&](auto __v){ return ${RemoveType(setterValue)}; });\n`);
                }
                if (object.locked) {
                    return TypeString(DTypes.resolve("None"), `${underLock(object.locked, `${object.locked.expr}.get().${field} = ${RemoveType(setterValue)};`)};\n`);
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

        export function lambda(params: { name: string; type?: DTypes.Type }[], body: DTypes.TypedValue): DTypes.TypedValue {
            const paramList = params.map(p => `auto ${p.name}`).join(', ');
            const fnType: DTypes.Type = {
                kind: "function",
                type: {
                    name: "lambda",
                    params: params.map(p => ({ name: p.name, type: p.type ?? { kind: "any" } as DTypes.Type })),
                    returnType: body.type
                }
            };
            return TypeString(fnType, `[&](${paramList}){ return ${body.name}; }`);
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
            const escaped = value.replace(/\\[\s\S]|"|\n/g, m => m === '"' ? '\\"' : m === '\n' ? '\\n' : m);
            return TypeString(DTypes.resolve("String"), `Daisy::String("${escaped}")`);
        }

        export function genList(itemType: DTypes.Type, size: string): DTypes.TypedValue {
            const inner = DTypes.toCpp(itemType);
            const listType: DTypes.Type = { ...DTypes.resolveGeneric("List", itemType), wrapType: "local" };
            return TypeString(listType, `Daisy::LocalList<${inner}>(Daisy::List<${inner}>(static_cast<std::size_t>(${size})))`);
        }

        export function arrayLiteral(entries: DTypes.TypedValue[]): DTypes.TypedValue {
            // the new list holds its own entries, so a const source doesn't make them const
            const first = entries[0].type;
            const itemType = first.const ? { ...first, const: false } : first;
            const inner = DTypes.toCpp(itemType);
            const elems = entries.map(x => RemoveType(x)).join(", ");
            const code = `Daisy::LocalList<${inner}>(Daisy::List<${inner}>{${elems}})`;
            const listType: DTypes.Type = { ...DTypes.resolveGeneric("List", itemType), wrapType: "local" };
            return TypeString(listType, code);
        }

        export function arrayIndex(object: DTypes.TypedValue, itemType: DTypes.Type, index: DTypes.TypedValue, setterValue?: DTypes.TypedValue): DTypes.TypedValue {
            // inside a shared struct, or a nested item of a shared list: stay under the root's lock
            const shared = object.type.wrapType === "shared";
            if (object.locked || (shared && !setterValue && isNested(itemType))) {
                const list = object.locked ? Unwrap({ ...object, name: object.locked.expr }) : "__s";
                const locked = { root: object.locked?.root ?? object.name, expr: `${list}[${Unwrap(index)}]` };
                if (!setterValue) return lockedRead(locked, itemType);
                return TypeString(DTypes.resolve("None"), `${underLock(locked, `${locked.expr} = ${setterValue.name};`)};`);
            }

            if (setterValue) {
                if (shared) {
                    const code = `${RemoveType(object)}->setAt(${Unwrap(index)}, [&](auto __v){ return ${RemoveType(setterValue)}; });`;
                    return TypeString(DTypes.resolve("None"), code);
                }
                else {
                    const code = `${Unwrap(object)}[${Unwrap(index)}] = ${RemoveType(setterValue)};`;
                    return TypeString(DTypes.resolve("None"), code);
                }
            }
            else {
                const objectCode = Unwrap(object);
                const indexCode = Unwrap(index);
                const code = `${objectCode}[${indexCode}]`;

                return TypeString(itemType, code);
            }
        }
    }

    export namespace Functions {
         export function create(func: DTypes.Function): string {
            const returnType = DTypes.toCpp(func.returnType);
            const params = func.params
                .map(p => `${DTypes.toCppTypedValue(p)}`)
                .join(", ");
            return `DAISY_FUNCTION(${returnType}, ${func.name}, ${params})\n`;
        }

        export function method(func: DTypes.Function): string {
            const params = ["Daisy::Threads::SlaveChannel __DAISY_channel", ...func.params.map(p => DTypes.toCppTypedValue(p))];
            return `${DTypes.toCpp(func.returnType)} ${func.name}(${params.join(", ")}) {\nDaisy::Threads::activeSlaveChannel = __DAISY_channel;\nDaisy::Threads::checkAlive();\n`;
        }

        export function end(): string {
            return "\n}\n";
        }

        export function call(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
            args = DetachArgs(args, func.params);
            // variadic builtins (print) get the shared pointer itself, so it is formatted under its lock
            const argsStr = args.map((a, i) => (func.variadic ? printable(a) : undefined) ?? (func.params[i]?.type?.wrapType === "shared" || (func.variadic && a.type.wrapType === "shared") ? RemoveType(a) as string : Unwrap(a))).join(", ");
            // a lazy builtin (waitUntil) gets its argument unevaluated
            if (func.lazy) return TypeString(func.returnType, `${func.cname}([&]{ return ${argsStr}; })`);
            if (func.receiver) {
                const methodArgs = ["Daisy::Threads::activeSlaveChannel", argsStr].filter(Boolean).join(", ");
                return TypeString(func.returnType, `${func.receiver}->${func.name}(${methodArgs})`);
            }
            // Use cname if available (built-in functions), otherwise wrap user-defined with Daisy::Threads::call
            const callExpr = func.cname ? `${func.cname}(${argsStr})` : `Daisy::Threads::call(${func.name} ${argsStr.length == 0 ? "" : ","} ${argsStr})`;
            return TypeString(func.returnType, callExpr);
        }

        export function spawn(func: DTypes.Function, args: DTypes.TypedValue[]): DTypes.TypedValue {
            const handlerType = DTypes.resolveGeneric("Handler", func.returnType);
            args = DetachArgs(args, func.params);
            const argsStr = args.map((a, i) => func.params[i]?.type?.wrapType === "shared" ? RemoveType(a) as string : Unwrap(a)).join(", ");

            if (func.receiver) {
                // The thread holds the object while it runs. It moves it out of the lambda because the
                // future keeps the lambda, and the object may own that future (a reference cycle)
                const run = `[__held = ${func.receiver}](auto __ch, auto... __a) mutable { auto __obj = std::move(__held); return __obj->${func.name}(__ch, std::move(__a)...); }`;
                return TypeString(handlerType, `Daisy::Threads::spawn(${[run, argsStr].filter(Boolean).join(", ")})`);
            }

            if (func.cname) {
                // Builtin/pseudomethod: doesn't accept SlaveChannel - wrap in a capturing lambda
                return TypeString(handlerType, `Daisy::Threads::spawn([=](auto __ch){ return ${func.cname}(${argsStr}); })`);
            }

            return TypeString(handlerType, `Daisy::Threads::spawn(${func.name}${argsStr.length === 0 ? "" : `, ${argsStr}`})`);
        }
    }
}
