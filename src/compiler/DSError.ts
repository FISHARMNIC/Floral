import { session } from "./context";
import { activeSourceCode } from "../parser/indent";
import path from 'path';
import { sourceName } from "../parser/cppNames";

export const RED = '\x1b[31m';
export const YELLOW = '\x1b[33m';
export const GREEN = '\x1b[32m';
export const BLUE = '\x1b[34m';
export const CYAN = '\x1b[36m';
export const MAGENTA = '\x1b[35m';
export const WHITE = '\x1b[37m';
export const GRAY = '\x1b[90m';
export const BOLD = '\x1b[1m';
export const DIM = '\x1b[2m';
export const RESET = '\x1b[0m';

// clang-style: `file:line: error: msg`, then the source line underlined
function formatDiagnostic(kind: 'error' | 'warning', message: string, file: string, line: number, sourceCode?: string): string {
    const color = kind === 'error' ? RED : YELLOW;
    const out = [`${BOLD}${YELLOW}${path.relative(process.cwd(), file) || file}:${line}:${RESET} ${BOLD}${color}${kind}: ${message}${RESET}`];
    if (sourceCode !== undefined) {
        const gutter = String(line).padStart(5);
        const indent = sourceCode.search(/\S|$/);
        const width = Math.max(1, sourceCode.trimEnd().length - indent);
        out.push(`${GRAY}${gutter} |${RESET} ${sourceCode}`);
        out.push(`${GRAY}${" ".repeat(gutter.length)} |${RESET} ${" ".repeat(indent)}${BOLD}${color}^${"~".repeat(width - 1)}${RESET}`);
    }
    // outer frames are the files that imported this one
    const files = session.inputFileStack.stack;
    for (let i = files.length - 2; i >= 0; i--)
        out.push(`${GRAY}  note: imported from ${path.relative(process.cwd(), files[i]) || files[i]}:${session.lineNumberStack.stack[i]}${RESET}`);
    return out.join("\n");
}

export function DSWarn(message: string): void {
    const file = session.inputFileStack.getActive(), line = session.lineNumberStack.getActive();
    session.warnings.push({ file, line, severity: 'warning', message: sourceName(message) });
    console.warn(formatDiagnostic('warning', sourceName(message), file, line, activeSourceCode.find(x => x.lineNumber == line)?.content));
}

export class DSError extends Error {
    readonly raw: string; // the message without its frame
    readonly file: string = session.inputFileStack.getActive();
    readonly sourceLine: number;

    constructor(
        message: string,
        public line?: number,
        public column?: number,
        public sourceCode?: string
    ) {
        const fullMessage = DSError.formatError(message, line, column, sourceCode);
        super(fullMessage);
        this.raw = message;
        this.sourceLine = line ?? session.lineNumberStack.getActive();
        this.name = 'DSError';
        Object.setPrototypeOf(this, DSError.prototype);
    }

    static print(err: DSError): void {
        console.error(err.message);
    }

    private static formatError(message: string, line?: number, column?: number, sourceCode?: string): string {
        line ??= session.lineNumberStack.getActive();
        sourceCode ??= activeSourceCode.find(x => x.lineNumber == line)?.content;
        return formatDiagnostic('error', sourceName(message), session.inputFileStack.getActive(), line, sourceCode);
    }
}
