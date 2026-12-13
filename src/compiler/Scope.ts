import { cppName } from "../parser/cppNames";
import { DTypes } from "./DTypes";
import { DSError } from "./DSError";
import { StringifyType } from "../generator/generator";

type ScopeInfo = DTypes.Function;

export enum ScopeType {
    If = "if",
    Function = "function",
    Global = "global",
    While = "while",
    Class = "class",
    Lambda = "lambda"
}

type ScopeEntry = { type: ScopeType, info?: ScopeInfo, variables: Record<string, DTypes.Type>, functions: Record<string, DTypes.Type>, cnames?: Map<string, string> };

// methods of `thread.parent`, the channel to the spawning thread
export const PARENT_METHODS: Record<string, DTypes.Function> = {
    send: {
        name: "thread.parent.send",
        noSpawn: true,
        cname: "__DAISY_channel.send",
        params: [{ name: "msg", type: DTypes.resolve("String") }],
        returnType: DTypes.resolve("None"),
        minParams: 0
    },
    receive: {
        name: "thread.parent.receive",
        noSpawn: true,
        cname: "__DAISY_channel.receive",
        params: [],
        returnType: DTypes.resolveGeneric("Future", DTypes.resolve("String"))
    },
    canReceive: {
        name: "thread.parent.canReceive",
        noSpawn: true,
        cname: "__DAISY_channel.canReceive",
        params: [],
        returnType: DTypes.resolve("Bool")
    },
    pending: {
        name: "thread.parent.pending",
        noSpawn: true,
        cname: "__DAISY_channel.pending",
        params: [],
        returnType: DTypes.resolve("Integer")
    }
};

export const CHILDREN_PENDING: DTypes.Function = {
    name: "thread.children.pending",
    noSpawn: true,
    cname: "Daisy::Threads::childrenPending",
    params: [],
    returnType: DTypes.resolve("Integer")
};

export const THREAD_USAGE = "'thread' is reserved, it can only be used as 'thread.id', 'thread.cancelled', 'thread.parent.<method>(...)', 'thread.children.pending()' or 'await thread.children'";

function checkNotThread(name: string) {
    if (name === "thread") throw new DSError("'thread' is reserved for the thread object (thread.id, thread.parent, ...), choose another name");
}

// print & co. format their arguments as text
const TEXT: DTypes.Type = { kind: "any", text: true };

const BUILTIN_FUNCTIONS: Record<string, DTypes.Function> = {
    print: {
        name: "print",
        cname: "Daisy::builtin::io::print",
        params: [{ name: "value", type: TEXT }],
        returnType: DTypes.resolve("None"),
        minParams: 0,
        variadic: true,
    },
    sleepMs: {
        name: "sleepMs",
        noSpawn: true,
        cname: "Daisy::Timing::sleep_ms",
        params: [{ name: "value", type: DTypes.resolve("Integer") }],
        returnType: DTypes.resolve("None")
    },
    waitUntil: {
        name: "waitUntil",
        noSpawn: true,
        lazy: true,
        cname: "Daisy::Threads::waitUntil",
        params: [{ name: "condition", type: DTypes.resolve("Bool") }],
        returnType: DTypes.resolve("None")
    },
    toInteger: {
        name: "toInteger",
        cname: "Daisy::util::toInteger",
        params: [{ name: "value", type: DTypes.resolve("String") }],
        returnType: DTypes.resolve("Integer")
    },
    toFloat: {
        name: "toFloat",
        cname: "Daisy::util::toFloat",
        params: [{ name: "value", type: DTypes.resolve("String") }],
        returnType: DTypes.resolve("Float")
    },
    intToString: {
        name: "toString",
        cname: "Daisy::util::toString",
        params: [{ name: "value", type: TEXT }],
        returnType: DTypes.resolve("String")
    },
    // a deep copy of a list, struct or T?, see callFunction in walker.ts
    copy: {
        name: "copy",
        cname: "Daisy::deepCopy",
        params: [{ name: "value", type: { kind: "any" } as DTypes.Type }],
        returnType: { kind: "any" } as DTypes.Type,
    },
    // a new shared value holding a deep copy, see callFunction in walker.ts
    shareCopy: {
        name: "shareCopy",
        cname: "Daisy::shareCopy",
        noSpawn: true,
        params: [{ name: "value", type: { kind: "any" } as DTypes.Type }],
        returnType: { kind: "any" } as DTypes.Type,
    },
    complex: {
        name: "complex",
        cname: "Daisy::util::complex_new",
        params: [
            { name: "real", type: DTypes.resolve("Float") },
            { name: "imag", type: DTypes.resolve("Float") }
        ],
        returnType: DTypes.resolve("Complex")
    },
    timeoutMs: {
        name: "timeoutMs",
        noSpawn: true,
        cname: "Daisy::Timing::timeout",
        params: [
            { name: "child", type: { kind: "any" } as DTypes.Type },
            { name: "time_ms", type: DTypes.resolve("Integer") }
        ],
        returnType: { kind: "any" } as DTypes.Type,
        inferReturnTypeFromArgs: (args) => {
            const handlerType = args[0]?.type;
            if (DTypes.isClass(handlerType) && (handlerType as any).type.methods?.await) {
                const innerType = (handlerType as any).type.methods.await.returnType;
                return DTypes.resolveGeneric("TimeoutResponse", innerType);
            }
            else {
                throw new DSError(`timeoutMs expects a Handler (result of "spawn") or a receive future as its first argument, but given "${StringifyType(handlerType)}"`)
            }
        }
    },
    // like timeoutMs, waiting for a condition
    cancelWhen: {
        name: "cancelWhen",
        noSpawn: true,
        cname: "Daisy::Timing::cancelWhen",
        params: [
            { name: "child", type: { kind: "any" } as DTypes.Type },
            { name: "condition", type: { kind: "any" } as DTypes.Type }
        ],
        returnType: { kind: "any" } as DTypes.Type,
        inferReturnTypeFromArgs: (args) => {
            const handler = args[0]?.type, condition = args[1]?.type;
            if (!DTypes.isClass(handler) || !(handler as any).type.methods?.onFinish) {
                throw new DSError(`cancelWhen expects a Handler (result of "spawn") as its first argument, but given "${StringifyType(handler)}"`);
            }
            if (!DTypes.isFunction(condition) || condition.type.params.length || StringifyType(condition.type.returnType) !== "Bool") {
                throw new DSError(`cancelWhen expects a condition as its second argument, like lambda(): done`);
            }
            return DTypes.resolveGeneric("TimeoutResponse", (handler as any).type.methods.await.returnType);
        }
    }
};

export class Scope {

    private globals: ScopeEntry = {
        type: ScopeType.Global,
        variables: {
            process: {
                kind: "class", type: {
                    properties: {},
                    name: "process",
                    methods: {
                        "exec": {
                            name: "exec",
                            cname: "Daisy::builtin::process::exec",
                            returnType: DTypes.resolve("String"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        }
                    }
                }, const: true
            },
            file: {
                kind: "class", type: {
                    properties: {},
                    name: "file",
                    methods: {
                        "read": {
                            name: "read",
                            cname: "Daisy::builtin::file::read",
                            returnType: DTypes.resolve("String"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "resolve": {
                            name: "resolve",
                            cname: "Daisy::builtin::file::resolve",
                            returnType: DTypes.resolve("String"),
                            params: [{ name: "filename", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "write": {
                            name: "write",
                            cname: "Daisy::builtin::file::write",
                            returnType: DTypes.resolve("Bool"),
                            params: [{ name: "path", type: DTypes.resolve("String") }, { name: "content", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "append": {
                            name: "append",
                            cname: "Daisy::builtin::file::append",
                            returnType: DTypes.resolve("Bool"),
                            params: [{ name: "path", type: DTypes.resolve("String") }, { name: "content", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "exists": {
                            name: "exists",
                            cname: "Daisy::builtin::file::exists",
                            returnType: DTypes.resolve("Bool"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        [cppName("delete")]: {
                            name: "delete",
                            cname: "Daisy::builtin::file::fileDelete",
                            returnType: DTypes.resolve("Bool"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "mkdir": {
                            name: "mkdir",
                            cname: "Daisy::builtin::file::mkdir",
                            returnType: DTypes.resolve("Bool"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "size": {
                            name: "size",
                            cname: "Daisy::builtin::file::size",
                            returnType: DTypes.resolve("Integer"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        },
                        "listDir": {
                            name: "listDir",
                            cname: "Daisy::builtin::file::list",
                            returnType: DTypes.resolveGeneric("List", DTypes.resolve("String")),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        }
                    },
                },
                const: true
            },
            web: {
                kind: "class", type: {
                    properties: {},
                    name: "web",
                    methods: {
                        "fetch": {
                            name: "fetch",
                            cname: "Daisy::builtin::web::fetch",
                            returnType: DTypes.resolve("String"),
                            params: [{ name: "path", type: DTypes.resolve("String") }],
                            isPseudomethod: true
                        }
                    }
                }, const: true
            },
            math: {
                kind: "class", type: {
                    properties: {},
                    name: "math",
                    methods: {
                        "sin": {
                            name: "sin",
                            cname: "std::sin",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "cos": {
                            name: "cos",
                            cname: "std::cos",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "tan": {
                            name: "tan",
                            cname: "std::tan",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "asin": {
                            name: "asin",
                            cname: "std::asin",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "acos": {
                            name: "acos",
                            cname: "std::acos",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "atan": {
                            name: "atan",
                            cname: "std::atan",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "atan2": {
                            name: "atan2",
                            cname: "std::atan2",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "y", type: DTypes.resolve("Float") }, { name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "sqrt": {
                            name: "sqrt",
                            cname: "std::sqrt",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "pow": {
                            name: "pow",
                            cname: "std::pow",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "base", type: DTypes.resolve("Float") }, { name: "exp", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "abs": {
                            name: "abs",
                            cname: "std::abs",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "absInt": {
                            name: "absInt",
                            cname: "std::abs",
                            returnType: DTypes.resolve("Integer"),
                            params: [{ name: "x", type: DTypes.resolve("Integer") }],
                            isPseudomethod: true
                        },
                        "floor": {
                            name: "floor",
                            cname: "std::floor",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "ceil": {
                            name: "ceil",
                            cname: "std::ceil",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "round": {
                            name: "round",
                            cname: "std::round",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "log": {
                            name: "log",
                            cname: "std::log",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "log2": {
                            name: "log2",
                            cname: "std::log2",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "log10": {
                            name: "log10",
                            cname: "std::log10",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "exp": {
                            name: "exp",
                            cname: "std::exp",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "x", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "min": {
                            name: "min",
                            cname: "std::min",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "a", type: DTypes.resolve("Float") }, { name: "b", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "max": {
                            name: "max",
                            cname: "std::max",
                            returnType: DTypes.resolve("Float"),
                            params: [{ name: "a", type: DTypes.resolve("Float") }, { name: "b", type: DTypes.resolve("Float") }],
                            isPseudomethod: true
                        },
                        "minInt": {
                            name: "minInt",
                            cname: "std::min",
                            returnType: DTypes.resolve("Integer"),
                            params: [{ name: "a", type: DTypes.resolve("Integer") }, { name: "b", type: DTypes.resolve("Integer") }],
                            isPseudomethod: true
                        },
                        "maxInt": {
                            name: "maxInt",
                            cname: "std::max",
                            returnType: DTypes.resolve("Integer"),
                            params: [{ name: "a", type: DTypes.resolve("Integer") }, { name: "b", type: DTypes.resolve("Integer") }],
                            isPseudomethod: true
                        },
                        "random": {
                            name: "random",
                            cname: "Daisy::math::random",
                            returnType: DTypes.resolve("Float"),
                            params: [],
                            isPseudomethod: true
                        },
                        "randomInt": {
                            name: "randomInt",
                            cname: "Daisy::math::randomInt",
                            returnType: DTypes.resolve("Integer"),
                            params: [{ name: "min", type: DTypes.resolve("Integer") }, { name: "max", type: DTypes.resolve("Integer") }],
                            isPseudomethod: true
                        },
                        "pi": {
                            name: "pi",
                            cname: "Daisy::math::pi",
                            returnType: DTypes.resolve("Float"),
                            params: [],
                            isPseudomethod: true
                        },
                    }
                }, const: true
            },
            io: {
                kind: "class", type: {
                    properties: {},
                    name: "io",
                    methods: {
                        "print": {
                            name: "print",
                            cname: "Daisy::builtin::io::print",
                            params: [{ name: "value", type: TEXT }],
                            returnType: DTypes.resolve("None"),
                            minParams: 0,
                            variadic: true,
                            isPseudomethod: true,
                        },
                        "prompt": {
                            name: "prompt",
                            cname: "Daisy::builtin::io::prompt",
                            params: [{ name: "value", type: TEXT }],
                            returnType: DTypes.resolve("String"),
                            minParams: 0,
                            variadic: true,
                            isPseudomethod: true
                        },
                    }
                }, const: true
            }
        },
        functions: {
            print: { kind: "function", type: BUILTIN_FUNCTIONS.print },
            sleepMs: { kind: "function", type: BUILTIN_FUNCTIONS.sleepMs },
            waitUntil: { kind: "function", type: BUILTIN_FUNCTIONS.waitUntil },
            toInteger: { kind: "function", type: BUILTIN_FUNCTIONS.toInteger },
            toFloat: { kind: "function", type: BUILTIN_FUNCTIONS.toFloat },
            timeoutMs: { kind: "function", type: BUILTIN_FUNCTIONS.timeoutMs },
            cancelWhen: { kind: "function", type: BUILTIN_FUNCTIONS.cancelWhen },
            complex: { kind: "function", type: BUILTIN_FUNCTIONS.complex },
            copy: { kind: "function", type: BUILTIN_FUNCTIONS.copy },
            shareCopy: { kind: "function", type: BUILTIN_FUNCTIONS.shareCopy },
        }
    };
    private stack: ScopeEntry[] = [];

    constructor() {
        this.globals.functions['toString'] = { kind: "function", type: BUILTIN_FUNCTIONS.intToString };
    }

    // a new scope holding a copy of the globals declared so far
    snapshot(): Scope {
        const copy = new Scope();
        const { variables, functions, cnames } = this.globals;
        copy.globals = { type: ScopeType.Global, variables: { ...variables }, functions: { ...functions }, cnames: new Map(cnames) };
        return copy;
    }

    enter(type: ScopeType, info?: ScopeInfo): void {
        this.stack.push({ type, info, variables: {}, functions: {} });
    }

    exit(): void {
        this.stack.pop();
    }

    inGlobalScope(): boolean {
        return this.stack.length == 0;
    }

    findParentScope(type?: ScopeType): ScopeEntry | undefined {
        if (type) {
            for (let i = 1; i <= this.stack.length; i++) {
                const entry = this.stack.at(-i);
                if (entry?.type === type) {
                    return entry;
                }
            }
        }


        return type ? undefined : this.stack.at(-1);
    }

    function_mark(name: string, func: DTypes.Function, scopeit: boolean = false) {
        checkNotThread(name);
        const variables = this.stack.at(-1) ?? this.globals;
        variables.functions[name] = { kind: "function", type: func };

        if (scopeit) {
            this.enter(ScopeType.Function, func);
            func.params.forEach(param => {
                this.variable_mark(param);
                // wrapped is already encoded in param.type - no separate markShared needed
            });
        }
    }

    function_find(name: string): DTypes.Function {
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (name in entry.functions) {
                const type = entry.functions[name];
                if (type.kind === "function") {
                    return type.type;
                }
            }
        }

        const globalFunc = this.globals.functions[name];
        if (globalFunc?.kind === "function") {
            return globalFunc.type;
        }

        // `send(...)` is short for `thread.parent.send(...)`, unless the user has a function of that name
        if (Object.hasOwn(PARENT_METHODS, name)) return { ...PARENT_METHODS[name], name };
        throw new DSError(`Function '${name}' not found`);
    }

    function_findType(name: string): DTypes.Type | undefined {
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (name in entry.functions) {
                return entry.functions[name];
            }
        }

        return this.globals.functions[name];
    }

    // cname: the C++ name of a declared variable, see Walker.uniqueName
    variable_mark(info: DTypes.TypedValue, global: boolean = false, cname?: string): void {
        checkNotThread(info.name);
        const scope = global ? this.globals : this.stack.at(-1) ?? this.globals;
        scope.variables[info.name] = info.type;  // @todo prototype pollution
        if (cname) (scope.cnames ??= new Map()).set(info.name, cname);
    }

    // `this.x`: the enclosing class's own field, a local or parameter named x does not hide it
    private selfScope(name: string): ScopeEntry {
        const cls = this.findParentScope(ScopeType.Class);
        if (!cls) throw new DSError(`'this' can only be used inside a class`);
        if (!(name in cls.variables)) throw new DSError(`Class has no field '${name}'`);
        return cls;
    }

    // `this.m()`: a method of the enclosing class
    method_self(name: string): void {
        const cls = this.findParentScope(ScopeType.Class);
        if (!cls) throw new DSError(`'this' can only be used inside a class`);
        if (!(name in cls.functions)) throw new DSError(`Class has no method '${name}'`);
    }

    variable_cname(name: string, self = false): string {
        if (self) return `this->${this.selfScope(name).cnames?.get(name) ?? name}`;
        const scope = [...this.stack].reverse().find(entry => name in entry.variables) ?? this.globals;
        return scope.cnames?.get(name) ?? name;
    }

    // declared by this file's top level code (builtins and imports are not)
    variable_declaredGlobal(name: string): boolean {
        return this.globals.cnames?.has(name) ?? false;
    }

    variable_find(name: string, self = false): DTypes.Type {
        if (self) return this.selfScope(name).variables[name];
        for (let i = 1; i <= this.stack.length; i++) {
            let level = this.stack.at(-i)!.variables;
            if (name in level) {
                return level[name];
            }
        }

        const globalVar = this.globals.variables[name];
        if (globalVar) {
            return globalVar;
        }

        if (name === "thread") throw new DSError(THREAD_USAGE);
        if (Object.hasOwn(PARENT_METHODS, name)) throw new DSError(`'${name}' cannot be used as a value, only called`);
        throw new DSError(`Variable '${name}' not found`);
    }

    variable_exists(name: string): boolean {
        return this.stack.some(entry => name in entry.variables) || name in this.globals.variables;
    }

    variable_isField(name: string, self = false): boolean {
        if (self) return true;
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (name in entry.variables) return entry.type === ScopeType.Class;
        }
        return false;
    }

    // true if `name` is a local or parameter from outside a lambda that captures by copy
    variable_isCopied(name: string): boolean {
        let crossed = false;
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (name in entry.variables) return crossed && entry.type !== ScopeType.Class;
            if (entry.type === ScopeType.Lambda) crossed = true;
        }
        return false;
    }

    variable_exists_local(name: string): boolean {
        const scope = this.stack.at(-1) ?? this.globals;
        return name in scope.variables;
    }

    variable_resolvesFromGlobal(name: string): boolean {
        for (let i = 1; i <= this.stack.length; i++) {
            if (name in this.stack.at(-i)!.variables) return false;
        }
        return name in this.globals.variables;
    }
}
