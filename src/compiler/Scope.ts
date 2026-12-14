import { DTypes } from "./DTypes";
import { DSError } from "./DSError";
import { builtinGlobals, BUILTIN_FUNCTIONS, PARENT_METHODS } from "./builtins";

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

export const THREAD_USAGE = "'thread' is reserved, it can only be used as 'thread.id', 'thread.cancelled', 'thread.parent.<method>(...)', 'thread.children.pending()' or 'await thread.children'";

function checkNotThread(name: string) {
    if (name === "thread") throw new DSError("'thread' is reserved for the thread object (thread.id, thread.parent, ...), choose another name");
}

export class Scope {

    private globals: ScopeEntry = { type: ScopeType.Global, ...builtinGlobals() };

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

    inLoop(): boolean {
        const found = [...this.stack].reverse().find(e => e.type === ScopeType.While || e.type === ScopeType.Function || e.type === ScopeType.Lambda);
        return found?.type === ScopeType.While;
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
            if (Object.hasOwn(entry.functions, name)) {
                const type = entry.functions[name];
                if (type.kind === "function") {
                    return type.type;
                }
            }
        }

        const globalFunc = DTypes.own(this.globals.functions, name);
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
            if (Object.hasOwn(entry.functions, name)) {
                return entry.functions[name];
            }
        }

        return DTypes.own(this.globals.functions, name);
    }

    // cname: the C++ name of a declared variable, see Walker.uniqueName
    variable_mark(info: DTypes.TypedValue, global: boolean = false, cname?: string): void {
        checkNotThread(info.name);
        const scope = global ? this.globals : this.stack.at(-1) ?? this.globals;
        scope.variables[info.name] = info.type;
        if (cname) (scope.cnames ??= new Map()).set(info.name, cname);
    }

    // `this.x`: the enclosing class's own field, a local or parameter named x does not hide it
    private selfScope(name: string): ScopeEntry {
        const cls = this.findParentScope(ScopeType.Class);
        if (!cls) throw new DSError(`'this' can only be used inside a class`);
        if (!(Object.hasOwn(cls.variables, name))) throw new DSError(`Class has no field '${name}'`);
        return cls;
    }

    // `this.m()`: a method of the enclosing class
    method_self(name: string): void {
        const cls = this.findParentScope(ScopeType.Class);
        if (!cls) throw new DSError(`'this' can only be used inside a class`);
        if (!(Object.hasOwn(cls.functions, name))) throw new DSError(`Class has no method '${name}'`);
    }

    variable_cname(name: string, self = false): string {
        if (self) return `this->${this.selfScope(name).cnames?.get(name) ?? name}`;
        const scope = [...this.stack].reverse().find(entry => Object.hasOwn(entry.variables, name)) ?? this.globals;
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
            if (Object.hasOwn(level, name)) {
                return level[name];
            }
        }

        const globalVar = DTypes.own(this.globals.variables, name);
        if (globalVar) {
            return globalVar;
        }

        if (name === "thread") throw new DSError(THREAD_USAGE);
        if (Object.hasOwn(PARENT_METHODS, name)) throw new DSError(`'${name}' cannot be used as a value, only called`);
        throw new DSError(`Variable '${name}' not found`);
    }

    variable_exists(name: string): boolean {
        return this.stack.some(entry => Object.hasOwn(entry.variables, name)) || Object.hasOwn(this.globals.variables, name);
    }

    variable_isField(name: string, self = false): boolean {
        if (self) return true;
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (Object.hasOwn(entry.variables, name)) return entry.type === ScopeType.Class;
        }
        return false;
    }

    // true if `name` is a local or parameter from outside a lambda that captures by copy
    variable_isCopied(name: string): boolean {
        let crossed = false;
        for (let i = 1; i <= this.stack.length; i++) {
            const entry = this.stack.at(-i)!;
            if (Object.hasOwn(entry.variables, name)) return crossed && entry.type !== ScopeType.Class;
            if (entry.type === ScopeType.Lambda) crossed = true;
        }
        return false;
    }

    variable_exists_local(name: string): boolean {
        const scope = this.stack.at(-1) ?? this.globals;
        return Object.hasOwn(scope.variables, name);
    }

    variable_resolvesFromGlobal(name: string): boolean {
        for (let i = 1; i <= this.stack.length; i++) {
            if (Object.hasOwn(this.stack.at(-i)!.variables, name)) return false;
        }
        return Object.hasOwn(this.globals.variables, name);
    }
}
