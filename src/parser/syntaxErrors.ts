import { IParserErrorMessageProvider, IToken, TokenType, EOF } from "chevrotain";
import { Identifier } from "./lexer";

// Chevrotain's own messages list every token sequence it would have taken, pages of them: say what was found and,
// where one thing was expected, what that was

const found = (token: IToken) => token.tokenType === EOF ? "the end of the file" : `'${token.image}'`;
const unexpected = (token: IToken) => token.tokenType === EOF ? "the file ends too soon" : `unexpected '${token.image}'`;

const reserved = (token: IToken) => `'${token.image}' is a reserved word, it cannot be used as a name`;

function wanted(type: TokenType): string {
    if (type === EOF) return "the end of the line";
    if (type === Identifier) return "a name";
    // a symbol's or keyword's pattern is its text, but for the escapes and the word boundary
    const source = (type.PATTERN as RegExp).source;
    return `'${source.replace(/\\b$/, "").replace(/\\/g, "").replace(/^\(\?<!\.\)/, "")}'`;
}

export const syntaxErrors: IParserErrorMessageProvider = {
    buildMismatchTokenMessage: ({ expected, actual }) => {
        // a keyword where a name goes
        if (expected === Identifier && /^[a-z]+$/i.test(actual.image)) return reserved(actual);
        return `expected ${wanted(expected)} but found ${found(actual)}`;
    },
    buildNotAllInputParsedMessage: ({ firstRedundant }) => unexpected(firstRedundant),
    buildNoViableAltMessage: ({ actual, previous }) => ["let", "const", "shared", "unsafe"].includes(previous?.image) && /^[a-z]+$/i.test(actual[0].image)
        && actual[0].tokenType !== Identifier ? reserved(actual[0]) : unexpected(actual[0]),
    buildEarlyExitMessage: ({ actual }) => unexpected(actual[0]),
};
