import type { Module } from '../parser/ast';

export type Diagnostic = { file: string; line: number; severity: 'error' | 'warning'; message: string };
// whether a value is copied or referenced where it goes, shown by the editor in front of an argument (`call`, `arg`)
// or after the `=` of an assignment to `name`, or in front of `item` stored into a list, struct or push
export type CopyHint = { file: string; line: number; kind: 'copy' | 'ref' | 'lock'; call?: string; def?: string; arg?: number; param?: string; name?: string; item?: string; column?: number };

// `bud --graph`: who calls or spawns what, for the editor's spawn tree. `from` is missing for top level code,
// `to` when the function is not known (a function value). A send or receive has no `to`: it has the `def` its handle
// was spawned from, or the channel's variable name, or neither for `thread.parent`
export type GraphEdge = { from?: string; to?: string; name?: string; kind: 'call' | 'spawn' | 'passed' | 'send' | 'receive'; handle?: string; channel?: string; file: string; line: number };

export class Stack<T> {
    stack: T[];

    constructor(init: T) {
        this.stack = [init];
    }

    enter(x: T): void { this.stack.push(x); }
    exit(): void { if (this.stack.length > 1) this.stack.pop(); }
    setActive(x: T): void { this.stack[this.stack.length - 1] = x; }
    getActive(): T { return this.stack.at(-1)!; }
}

class CompileSession {
    // parsed modules by path, undefined while one is being parsed
    importCache: Map<string, Module | undefined> = new Map();
    inputFileStack: Stack<string> = new Stack('');
    lineNumberStack: Stack<number> = new Stack(1);
    renamed = 0;
    warnings: Diagnostic[] = [];
    hints: CopyHint[] = [];
    // each declared variable's type, for the editor's completions (`bud --check`)
    types: { file: string; line: number; name: string; type: string; narrowed?: boolean }[] = [];
    // by `file:line` of the `def`
    functions: Map<string, { file: string; line: number; name: string }> = new Map();
    edges: Map<string, GraphEdge> = new Map();
    // file -> a module's C++ namespace -> the alias that file imports it as, so `types` read as the source writes them
    aliases: Map<string, Map<string, string>> = new Map();
    // template instances not yet written into any file's code
    instances: { namespace: string; code: string }[] = [];

    // the file bud was started on: `import <name>` looks for a .bconfig from its folder up
    mainFile = '';

    reset(initialFile: string): void {
        this.mainFile = initialFile;
        this.importCache = new Map();
        this.inputFileStack = new Stack(initialFile);
        this.lineNumberStack = new Stack(1);
        this.renamed = 0;
        this.warnings = [];
        this.hints = [];
        this.types = [];
        this.functions = new Map();
        this.edges = new Map();
        this.aliases = new Map();
        this.instances = [];
    }
}

export const session = new CompileSession();
