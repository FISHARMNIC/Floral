import type { Module } from '../parser/ast';

export type Diagnostic = { file: string; line: number; severity: 'error' | 'warning'; message: string };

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
    // template instances not yet written into any file's code
    instances: { namespace: string; code: string }[] = [];

    reset(initialFile: string): void {
        this.importCache = new Map();
        this.inputFileStack = new Stack(initialFile);
        this.lineNumberStack = new Stack(1);
        this.renamed = 0;
        this.warnings = [];
        this.instances = [];
    }
}

export const session = new CompileSession();
