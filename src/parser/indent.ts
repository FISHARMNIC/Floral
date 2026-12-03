import { DSError } from "../compiler/DSError";

export type ProcessedLine = {
    lineNumber: number; // 0 for synthetic `end` lines inserted by the preprocessor
    content: string;
}

export let activeSourceCode: ProcessedLine[] = []; // @todo cleanup

export function setActiveSourceCode(lines: ProcessedLine[]): void {
    activeSourceCode = lines;
}

// Removes comments (keeping line numbers) so they can never affect indentation.
function stripComments(source: string): string {
    const stripped = source.replace(
        /("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|^([ \t]*)((?:\/\*[\s\S]*?\*\/[ \t]*)+)|(\/\*[\s\S]*?\*\/)([ \t]*)|\/\/[^\n]*/gm,
        (_match, str, lead, leading, inline, space, offset: number, text: string) => {
            if (str !== undefined) return str;
            const block: string | undefined = leading ?? inline;
            if (block === undefined) return '';
            const newlines = block.replace(/[^\n]/g, '');
            // Code after a comment that starts a line keeps the indentation of where the comment began
            if (leading !== undefined) return newlines + lead;
            if (!newlines) return inline === undefined ? '' : ' ' + space;
            // Likewise for one that opens mid-line, but after a `:` the code is that block's body
            const before = text.slice(text.lastIndexOf('\n', offset) + 1, offset);
            // a newline would end a `return`, so mark it to pull the value up
            if (/\breturn$/.test(before.replace(/\/\*.*?\*\//g, '').trimEnd())) return '\0' + newlines + '\0';
            return newlines + before.match(/^[ \t]*/)![0] + (before.trimEnd().endsWith(':') ? '    ' : '');
        });
    return stripped.replace(/\0(\n+)\0[ \t]*([^\n]*)/g, ' $2$1');
}

// Change in bracket depth across one line, ignoring brackets inside strings
function bracketDelta(line: string): number {
    const code = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
    return (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);
}

const CONTINUES_BLOCK = /^(elif|else|catch)\b/;
const OPENS_BLOCK = /^(export\s+)?(if|elif|else|while|repeat|def|function|try|catch|class)\b/;

export function addEnds(content: string): ProcessedLine[] {
    const lines = stripComments(content.replace(/\r\n?/g, '\n')).split('\n');

    // A logical line starts outside of any open bracket, and is not blank
    let depth = 0;
    const starts: number[] = [];
    lines.forEach((line, i) => {
        if (depth <= 0 && line.trim() !== '') starts.push(i);
        depth += bracketDelta(line);
    });

    const result: ProcessedLine[] = [];
    const indents: string[] = [''];
    let copied = 0;

    starts.forEach((start, n) => {
        const next = starts[n + 1] ?? lines.length;
        let last = next - 1;
        while (last > start && lines[last].trim() === '') last--;

        const indent = lines[start].match(/^[ \t]*/)![0];
        const text = lines[start].trim();

        // checked here so the message is not buried under syntax errors from the class body
        if (/^export\s+class\b/.test(text)) throw new DSError(`Exporting classes is not supported yet`, start + 1);

        while (copied < start) result.push({ lineNumber: copied + 1, content: lines[copied++] });

        const top = () => indents[indents.length - 1];
        if (indent.length > top().length && indent.startsWith(top())) {
            if (n === 0 || !lines.slice(starts[n - 1], start).join('\n').trimEnd().endsWith(':')) {
                throw new DSError(`Unexpected indentation`, start + 1);
            }
            indents.push(indent);
        } else {
            while (top().length > indent.length) {
                indents.pop();
                // `else`/`elif`/`catch`/`end` close the block at their own level themselves
                if (top().length > indent.length || !(CONTINUES_BLOCK.test(text) || text === 'end')) {
                    result.push({ lineNumber: 0, content: top() + 'end' });
                }
            }
            if (top() !== indent) throw new DSError(`Bad indentation level`, start + 1);
        }

        while (copied <= last) result.push({ lineNumber: copied + 1, content: lines[copied++] });

        const tail = result[result.length - 1];
        const nextText = next < lines.length ? lines[next].trim() : '';
        const nextIndent = next < lines.length ? lines[next].match(/^[ \t]*/)![0] : '';

        if (OPENS_BLOCK.test(text) && !tail.content.trimEnd().endsWith(':') && nextIndent.length <= indent.length) {
            // one-line block, e.g. `if(x): break`
            if (!(nextIndent === indent && CONTINUES_BLOCK.test(nextText))) tail.content += ' end';
        } else if (text === 'return' || /^[([]/.test(nextText)) {
            // keep the following line from being read as a continuation of this one
            if (!tail.content.trimEnd().endsWith(':')) tail.content += ';';
        }
    });

    while (copied < lines.length) result.push({ lineNumber: copied + 1, content: lines[copied++] });

    activeSourceCode = result;
    return result;
}
