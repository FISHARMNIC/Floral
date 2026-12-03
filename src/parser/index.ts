import { daisyLangLexer, Class, Less } from './lexer';
import { parser } from './chevrotainParser';
import { CSTPrinter } from './cstPrinter';
import { DSError } from '../compiler/DSError';
import * as ast from './ast';

export class DaisyParser {
  parse(code: string, lineMap: number[] = []): ast.Program {
    const cst = this.run(code, 'program', line => lineMap[line - 1] || undefined);
    return new CSTPrinter(lineMap, this).visit(cst) as ast.Program;
  }

  parseExpression(code: string, line?: number): ast.Expression {
    const cst = this.run(code, 'expression', () => line);
    return new CSTPrinter([], this).visitExpression(cst.children);
  }

  private run(code: string, rule: 'program' | 'expression', toSourceLine: (line: number) => number | undefined): any {
    const lexResult = daisyLangLexer.tokenize(code);
    const lexError = lexResult.errors[0];
    if (lexError) {
      throw new DSError(lexError.message, toSourceLine(lexError.line ?? 1));
    }

    if (rule === 'program') {
      const t = lexResult.tokens;
      parser.genericClasses = new Set(t.filter((x, i) => t[i - 1]?.tokenType === Class && t[i + 1]?.tokenType === Less).map(x => x.image));
    }
    parser.input = lexResult.tokens;
    const cst = (parser as any)[rule]();

    const error = parser.errors[0];
    if (error) {
      const token: any = Number.isNaN(error.token.startLine) ? (error as any).previousToken : error.token;
      throw new DSError(`Syntax error: ${error.message.replace(/\s+/g, ' ')}`, toSourceLine(token?.startLine ?? 1));
    }
    return cst;
  }
}
