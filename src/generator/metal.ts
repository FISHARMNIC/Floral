// `bud --metal`: turns a file of GPU functions into Metal Shading Language, for shaders written in Floral.
// The file is type checked like any other first; this only prints it again in Metal's C++ dialect.
// GPU code has no lists, strings, threads or shared values: what is allowed is listed in `statement` and `expression`.
// Floats are 32 bit on the GPU (Metal has no double). `cppInclude` pastes a .metal file in place, for the entry points;
// other files are left to the normal C++ build, which in turn skips .metal ones, so one file can run on either side.

import fs from 'fs';
import path from 'path';
import * as ast from '../parser/ast';
import { DTypes } from '../compiler/DTypes';
import { DSError } from '../compiler/DSError';

const MATH: Record<string, string> = {
    sqrt: 'metal::sqrt', sin: 'metal::sin', cos: 'metal::cos', tan: 'metal::tan', asin: 'metal::asin', acos: 'metal::acos',
    atan: 'metal::atan', atan2: 'metal::atan2', abs: 'metal::abs', floor: 'metal::floor', ceil: 'metal::ceil', round: 'metal::round',
    exp: 'metal::exp', log: 'metal::log', log2: 'metal::log2', log10: 'metal::log10', pow: 'metal::pow',
    min: 'metal::min', max: 'metal::max', minInt: 'metal::min', maxInt: 'metal::max', absInt: 'metal::abs',
};

export class MetalEmitter {
    private fields = new Map<string, string[]>();   // struct name -> field names in order, for `Name{...}`
    private declared = new Map<string, string>();   // `declare def` name -> its Metal name
    private emittedModules = new Set<string>();

    constructor(private file: string) { }

    program(program: ast.Program, namespace = '', file = this.file): string {
        const aliases = new Map<string, string>(); // import alias -> C++ namespace
        const saved = this.file;
        const savedHoisted = this.hoisted;
        this.file = file;
        // a module's includes go before its namespace, like the C++ build's, so what they define is global
        this.hoisted = namespace ? [] : null;
        const savedOwn = this.own;
        // a module's own functions are called by their full name: a Vec that is Metal's float3 would otherwise also
        // find Metal's dot, length, normalize... (argument dependent lookup) and the call would be ambiguous
        this.own = namespace ? new Map(program.statements.map(s => s.type === 'ExportDeclaration' ? s.declaration : s)
            .filter((s): s is ast.FunctionDef => s.type === 'FunctionDef').map(f => [f.name, `${namespace}::${f.name}`])) : new Map();
        const out = program.statements.map(s => this.topLevel(s, aliases)).join('');
        const includes = this.hoisted?.join('') ?? '';
        this.file = saved;
        this.hoisted = savedHoisted;
        this.own = savedOwn;
        return namespace ? `${includes}namespace ${namespace} {\n${out}}\n` : out;
    }

    private hoisted: string[] | null = null;
    private own = new Map<string, string>();

    private fail(node: { line?: number }, message: string): never {
        throw new DSError(message, node.line);
    }

    private topLevel(s: ast.Statement, aliases: Map<string, string>): string {
        this.aliases = aliases;
        switch (s.type) {
            case 'ExportDeclaration':
                if (s.declaration.type === 'Identifier') return '';
                return this.topLevel(s.declaration, aliases);
            case 'ImportStatement': {
                if (!s.module) this.fail(s, 'GPU code cannot use a circular import');
                aliases.set(s.namespace, s.module.cppNamespace);
                if (this.emittedModules.has(s.module.cppNamespace)) return '';
                this.emittedModules.add(s.module.cppNamespace);
                const text = this.program(s.module.program, s.module.cppNamespace, s.module.path);
                this.aliases = aliases;
                return text;
            }
            case 'TypeDef': {
                if (s.typeParams?.length) this.fail(s, 'GPU code cannot use generic types');
                this.fields.set(s.name, s.fields.map(f => f.name));
                if (s.cppName) return s.cppName === local(s.name) && !s.name.includes('::') ? '' : `using ${local(s.name)} = ${s.cppName};\n`;
                return `struct ${local(s.name)} {\n${s.fields.map(f => `    ${this.type(f.fieldType, s)} ${f.name};\n`).join('')}};\n`;
            }
            case 'DeclareStatement':
                // defined in an included .metal file
                this.declared.set(s.name, s.target);
                return '';
            case 'FunctionDef':
                return `${this.type(s.returnType, s)} ${s.name}(${s.params.map(p => this.param(p, s)).join(', ')}) {\n${this.block(s.body)}}\n`;
            case 'Declaration':
                if (s.kind !== 'const' || !s.value) this.fail(s, 'GPU code can only have `const` values outside functions');
                return `constant ${s.varType ? this.type(s.varType, s) : 'auto'} ${s.name} = ${this.expression(s.value)};\n`;
            case 'ExpressionStatement':
                // build flags are for the C++ side only
                if (s.expression.type === 'FunctionCall' && ['cppFlags', 'cppFlagsFrom'].includes(s.expression.name)) return '';
                if (s.expression.type === 'FunctionCall' && s.expression.name === 'cppInclude') {
                    const arg = s.expression.args[0] as ast.StringLiteral;
                    const src = path.resolve(path.dirname(this.file), arg.value);
                    // each side takes its own: .metal files here, the rest in the normal C++ build
                    if (!src.endsWith('.metal')) return '';
                    if (!fs.existsSync(src)) this.fail(s, `cppInclude: no file "${src}"`);
                    const text = `// ${path.basename(src)}\n${fs.readFileSync(src, 'utf8')}\n`;
                    if (this.hoisted) { this.hoisted.push(text); return ''; }
                    return text;
                }
        }
        this.fail(s, `GPU code can only have functions, types, \`const\` values, imports, \`declare\` and \`cppInclude\` outside functions`);
    }

    private aliases = new Map<string, string>();

    private param(p: ast.Param, node: { line?: number }): string {
        if (!p.type) this.fail(node, `GPU code needs a type on parameter '${p.name}'`);
        return `${this.type(p.type, node)} ${p.name}`;
    }

    private type(t: DTypes.Type, node: { line?: number }): string {
        if (t.kind === 'primitive') {
            switch (t.type) {
                case DTypes.Primitive.Float: return 'float';
                case DTypes.Primitive.Integer: return 'int';
                case DTypes.Primitive.Bool: return 'bool';
                case DTypes.Primitive.Byte: return 'uchar';
                case DTypes.Primitive.None: return 'void';
            }
        }
        if (t.kind === 'struct' && !t.wrapType) return t.type.name;
        this.fail(node, `GPU code cannot use the type ${t.kind === 'list' ? 'List' : t.kind === 'primitive' ? 'String' : t.kind}`);
    }

    private block(body: ast.Statement[]): string {
        return body.map(s => this.statement(s)).join('');
    }

    private statement(s: ast.Statement): string {
        switch (s.type) {
            case 'Declaration': {
                if (s.kind === 'shared' || s.kind === 'unsafe') this.fail(s, `GPU code has no ${s.kind} values: each pixel runs on its own`);
                const type = s.varType ? this.type(s.varType, s) : 'auto';
                const init = s.value ? ` = ${this.expression(s.value)}` : '{}';
                return `${s.kind === 'const' ? 'const ' : ''}${type} ${s.name}${init};\n`;
            }
            case 'ReturnStatement':
                return `return${s.expression ? ' ' + this.expression(s.expression) : ''};\n`;
            case 'IfStatement': {
                if (s.binding || s.elifBranches.some(b => b.binding)) this.fail(s, 'GPU code has no optionals');
                let out = `if (${this.expression(s.condition)}) {\n${this.block(s.thenBranch)}}\n`;
                for (const b of s.elifBranches) out += `else if (${this.expression(b.condition)}) {\n${this.block(b.body)}}\n`;
                if (s.elseBranch) out += `else {\n${this.block(s.elseBranch)}}\n`;
                return out;
            }
            case 'WhileStatement':
                if (s.binding) this.fail(s, 'GPU code has no optionals');
                return `while (${this.expression(s.condition)}) {\n${this.block(s.body)}}\n`;
            case 'RepeatStatement':
                return `for (int ${s.counter} = ${this.expression(s.start)}; ${s.counter} < ${this.expression(s.times)}; ${s.counter}++) {\n${this.block(s.body)}}\n`;
            case 'BreakStatement': return 'break;\n';
            case 'ContinueStatement': return 'continue;\n';
            case 'ExpressionStatement': return `${this.expression(s.expression)};\n`;
        }
        this.fail(s, `GPU code cannot use ${describe(s.type)}`);
    }

    private expression(e: ast.Expression): string {
        switch (e.type) {
            case 'IntegerLiteral': return e.value;
            case 'FloatLiteral': return `${e.value}${/[.eE]/.test(e.value) ? '' : '.0'}f`;
            case 'BooleanLiteral': return String(e.value);
            case 'Identifier': return e.name;
            case 'GroupExpr': return `(${this.expression(e.expression)})`;
            case 'NotExpr': return `!(${this.expression(e.expression)})`;
            case 'NegExpr': return `-(${this.expression(e.expression)})`;
            case 'BinaryOp':
                if (e.op === '**') return `metal::pow(${this.expression(e.left)}, ${this.expression(e.right)})`;
                return `${this.expression(e.left)} ${e.op} ${this.expression(e.right)}`;
            case 'TernaryExpr': return `(${this.expression(e.condition)} ? ${this.expression(e.then)} : ${this.expression(e.otherwise)})`;
            case 'FieldAccess':
                // a module's constant, `h.width`
                if (e.object.type === 'Identifier' && this.aliases.has(e.object.name)) return `${this.aliases.get(e.object.name)}::${e.field}`;
                return `${this.expression(e.object)}.${e.field}`;
            case 'AssignmentExpr': return `${this.expression(e.target)} = ${this.expression(e.value)}`;
            case 'FunctionCall':
                if (e.instance) this.fail(e, 'GPU code cannot use generic types');
                return `${this.declared.get(e.name) ?? this.own.get(e.name) ?? e.name}(${this.args(e.args)})`;
            case 'MethodCall': {
                const object = e.object.type === 'Identifier' ? e.object.name : undefined;
                if (object === 'math') {
                    if (e.method === 'pi') return 'M_PI_F';
                    if (!MATH[e.method]) this.fail(e, `GPU code has no math.${e.method}`);
                    return `${MATH[e.method]}(${this.args(e.args)})`;
                }
                if (object && this.aliases.has(object)) return `${this.aliases.get(object)}::${e.method}(${this.args(e.args)})`;
                if (e.method === 'toFloat') return `float(${this.expression(e.object)})`;
                if (e.method === 'toInteger') return `int(${this.expression(e.object)})`;
                this.fail(e, `GPU code cannot call .${e.method}()`);
            }
            case 'StructLiteral': {
                if (e.instance) this.fail(e, 'GPU code cannot use generic types');
                const order = this.fields.get(e.structName);
                if (!order) this.fail(e, `GPU code: unknown type ${e.structName}`);
                const given = new Map(e.fields.map(f => [f.name, this.expression(f.value)]));
                return `${e.structName}{${order.map(name => given.get(name) ?? '{}').join(', ')}}`;
            }
        }
        this.fail(e, `GPU code cannot use ${describe(e.type)}`);
    }

    private args(args: ast.Expression[]): string {
        return args.map(a => this.expression(a)).join(', ');
    }
}

// a module's struct is declared inside its namespace: `bud_vec_1::Vec` is written `Vec` there
const local = (name: string) => name.split('::').pop()!;

const describe = (nodeType: string) => ({
    SpawnExpr: '`spawn`', AwaitExpr: '`await`', ListLiteral: 'lists', GenList: 'lists', IndexAccess: 'lists',
    StringLiteral: 'strings', InterpolatedString: 'strings', LambdaExpr: 'lambdas', NoneExpr: 'None',
    TryStatement: '`try`', LockStatement: '`lock`', ClassDef: 'classes', ExprCall: 'function values',
} as Record<string, string>)[nodeType] ?? nodeType;
