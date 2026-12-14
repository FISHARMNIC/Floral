import { createToken, Lexer, TokenType } from 'chevrotain';

export const Identifier = createToken({ name: 'Identifier', pattern: /[a-zA-Z_][a-zA-Z0-9_]*/ });

// A keyword only matches as a whole word, so `format` or `iffy` stay identifiers
const keyword = (name: string, word: string): TokenType =>
  createToken({ name, pattern: new RegExp(`${word}\\b`), longer_alt: Identifier });
const symbol = (name: string, pattern: RegExp): TokenType => createToken({ name, pattern });

// Keywords
export const Let = keyword('Let', 'let');
export const Function = keyword('Function', 'function');
export const Def = keyword('Def', 'def');
export const Return = keyword('Return', 'return');
export const If = keyword('If', 'if');
export const Else = keyword('Else', 'else');
export const Elif = keyword('Elif', 'elif');
export const True = keyword('True', 'true');
export const False = keyword('False', 'false');
export const String = keyword('String', 'String');
export const Integer = keyword('Integer', 'Integer');
export const Int = keyword('Int', 'Int');
export const Boolean = keyword('Boolean', 'Bool(?:ean)?');
export const Float = keyword('Float', 'Float');
export const Spawn = keyword('Spawn', 'spawn');
export const Await = keyword('Await', 'await');
export const Lam = keyword('Lam', 'lam');
export const Lambda = keyword('Lambda', 'lambda');
export const While = keyword('While', 'while');
// after a `.` it is the String method
export const Repeat = createToken({ name: 'Repeat', pattern: /(?<!\.)repeat\b/, longer_alt: Identifier });
export const Break = keyword('Break', 'break');
export const Continue = keyword('Continue', 'continue');
export const Try = keyword('Try', 'try');
export const Catch = keyword('Catch', 'catch');
export const Shared = keyword('Shared', 'shared');
export const Restricted = keyword('Restricted', 'restricted');
export const Unsafe = keyword('Unsafe', 'unsafe');
export const Type = keyword('Type', 'type');
export const Struct = keyword('Struct', 'struct');
export const None = keyword('None', 'None');
export const End = keyword('End', 'end');
export const Const = keyword('Const', 'const');
export const Import = keyword('Import', 'import');
export const Export = keyword('Export', 'export');
export const As = keyword('As', 'as');
export const Is = keyword('Is', 'is');
export const Class = keyword('Class', 'class');
export const Declare = keyword('Declare', 'declare');
export const Exposes = keyword('Exposes', 'exposes');

// Operators and punctuation
export const LParen = symbol('LParen', /\(/);
export const RParen = symbol('RParen', /\)/);
export const LBrace = symbol('LBrace', /{/);
export const RBrace = symbol('RBrace', /}/);
export const LBracket = symbol('LBracket', /\[/);
export const RBracket = symbol('RBracket', /\]/);
export const Ellipsis = symbol('Ellipsis', /\.\.\./);
export const Dot = symbol('Dot', /\./);
export const Comma = symbol('Comma', /,/);
export const Colon = symbol('Colon', /:/);
export const Semicolon = symbol('Semicolon', /;/);
export const Arrow = symbol('Arrow', /->/);
export const EqualEqual = symbol('EqualEqual', /==/);
export const NotEqual = symbol('NotEqual', /!=/);
export const LessEqual = symbol('LessEqual', /<=/);
export const GreaterEqual = symbol('GreaterEqual', />=/);
export const Less = symbol('Less', /</);
export const Greater = symbol('Greater', />/);
export const PlusEquals = symbol('PlusEquals', /\+=/);
export const Equals = symbol('Equals', /=/);
export const Plus = symbol('Plus', /\+/);
export const Minus = symbol('Minus', /-/);
export const Power = symbol('Power', /\*\*/);
export const Star = symbol('Star', /\*/);
export const Slash = symbol('Slash', /\//);
export const Percent = symbol('Percent', /%/);
export const QuestionDot = symbol('QuestionDot', /\?\./);
export const Bang = symbol('Bang', /!/);
export const Question = symbol('Question', /\?/);
export const AndAnd = symbol('AndAnd', /&&/);
export const OrOr = symbol('OrOr', /\|\|/);
export const Pipe = symbol('Pipe', /\|/);

// Literals
// `${...}` may hold strings with the same quotes, and one level of braces: "${"yes" if ok else "no"}"
const embedded = globalThis.String.raw`\$\{(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\{[^{}]*\}|[^{}"'])*\}`;
export const StringLiteral = symbol('StringLiteral', new RegExp(globalThis.String.raw`"(?:\\[\s\S]|${embedded}|[^"\\])*"|'(?:\\[\s\S]|${embedded}|[^'\\])*'`));
export const IntegerLiteral = symbol('IntegerLiteral', /[0-9]+/);
export const FloatLiteral = symbol('FloatLiteral', /[0-9]+\.[0-9]+|[0-9]+f\b/);

// Comments are already removed by the preprocessor, except inside `${...}`
const skipped = (name: string, pattern: RegExp): TokenType =>
  createToken({ name, pattern, group: Lexer.SKIPPED, line_breaks: true });

export const allTokens = [
  skipped('Newline', /\n/),
  skipped('BlockComment', /\/\*[\s\S]*?\*\//),
  skipped('Comment', /\/\/[^\n]*/),
  skipped('WhiteSpace', /[ \t\r]+/),
  Type, Struct, Function, Def, Let, Return, If, Else, Elif, While, Repeat, Break, Continue, Try, Catch,
  End, Const, Import, Export, As, Is, Class, Declare, Exposes, Spawn, Await, Shared, Restricted, Unsafe, Lambda, Lam,
  String, Integer, Int, Boolean, Float, None, True, False,
  Arrow, LParen, RParen, LBrace, RBrace, LBracket, RBracket, Ellipsis, Dot, Comma, Colon, Semicolon,
  EqualEqual, NotEqual, LessEqual, GreaterEqual, Less, Greater, PlusEquals, Equals,
  Plus, Minus, Power, Star, Slash, Percent, AndAnd, OrOr, Pipe, Bang, QuestionDot, Question,
  FloatLiteral, IntegerLiteral, StringLiteral,
  Identifier,
];

export const daisyLangLexer = new Lexer(allTokens);
