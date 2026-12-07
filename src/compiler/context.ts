import type { Module } from '../parser/ast';

export type Diagnostic = { file: string; line: number; severity: 'error' | 'warning'; message: string };
// whether a value is copied or referenced where it goes, shown by the editor in front of an argument (`call`, `arg`)
// or after the `=` of an assignment to `name`, or in front of `item` stored into a list, struct or push
export type CopyHint = { file: string; line: number; kind: 'copy' | 'ref'; call?: string; def?: string; arg?: number; param?: string; name?: string; item?: string; column?: number };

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
    types: { file: string; line: number; name: string; type: string }[] = [];
    // template instances not yet written into any file's code
    instances: { namespace: string; code: string }[] = [];

    reset(initialFile: string): void {
        this.importCache = new Map();
        this.inputFileStack = new Stack(initialFile);
        this.lineNumberStack = new Stack(1);
        this.renamed = 0;
        this.warnings = [];
        this.hints = [];
        this.types = [];
        this.instances = [];
    }
}

export const session = new CompileSession();
