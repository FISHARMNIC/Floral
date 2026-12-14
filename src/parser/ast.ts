import type { ProcessedLine } from './indent';
import type { Walker } from '../compiler/walker';
// AST Node Types
import { DTypes } from '../compiler/DTypes';

export type Node = Statement | Expression;

export interface Program {
  type: 'Program';
  statements: Statement[];
}

interface Base { line?: number }

export type Statement =
  | FunctionDef
  | Declaration
  | ReturnStatement
  | TypeDef
  | ClassDef
  | WhileStatement
  | LockStatement
  | RepeatStatement
  | ForOfStatement
  | IfStatement
  | TryStatement
  | BreakStatement
  | ContinueStatement
  | ExpressionStatement
  | ImportStatement
  | ExportDeclaration
  | DeclareStatement
  | ForwardDecl;

// made by the parser for declarations that use each other, see order.ts
export interface ForwardDecl extends Base {
  type: 'ForwardDecl';
  structs: string[];
  functions: FunctionDef[];
}

export interface FunctionDef extends Base {
  type: 'FunctionDef';
  name: string;
  params: Param[];
  returnType: DTypes.Type;
  inferReturn?: boolean; // no `->` was written, used by functions with untyped parameters
  body: Statement[];
  exposed?: boolean; // made by `exposes`, it may write the field without the method warning
}

// something defined in C++, `target` is its name there
export interface DeclareStatement extends Base {
  type: 'DeclareStatement';
  kind: 'const' | 'def';
  name: string;
  target: string;
  valueType: DTypes.Type; // the return type of a def
  params: Param[];
}

export interface Param {
  name: string;
  type?: DTypes.Type;
  default?: Expression; // evaluated on every call that leaves the argument out
}

export interface Declaration extends Base {
  type: 'Declaration';
  loopItem?: boolean; // the `e` of `repeat(e of list)`
  kind: 'let' | 'shared' | 'unsafe' | 'const';
  name: string;
  value?: Expression;
  varType?: DTypes.Type;
  exposes?: { op: string; method: string }[];  // class fields only, see CSTPrinter.exposedMethods
}

export interface ReturnStatement extends Base {
  type: 'ReturnStatement';
  expression?: Expression;
}

export interface TypeDef extends Base {
  type: 'TypeDef';
  name: string;
  cppName?: string; // `declare type`: the C++ type it is, a plain value instead of a handle
  typeParams?: DTypes.TypeParam[];
  fields: TypeField[];
  alias?: DTypes.Type; // `type Name = OtherType`, with no fields of its own
}

export interface TypeField {
  name: string;
  fieldType: DTypes.Type;
}

export interface ClassDef extends Base {
  type: 'ClassDef';
  name: string;
  // one object shared by every mention of the class; the walker fills in its methods
  classType: DTypes.Type;
  fields: Declaration[];
  methods: FunctionDef[];
}

export interface WhileStatement extends Base {
  type: 'WhileStatement';
  condition: Expression;
  // `while (let n = x):` reads x again before each pass, stops when it is empty
  binding?: string;
  constant?: boolean; // `const n = x`
  body: Statement[];
}

export interface LockStatement extends Base {
  type: 'LockStatement';
  target: Expression;
  body: Statement[];
}

export interface RepeatStatement extends Base {
  type: 'RepeatStatement';
  counter: string;
  start: Expression;
  times: Expression;
  body: Statement[];
}

// `repeat(item of list)`
export interface ForOfStatement extends Base {
  type: 'ForOfStatement';
  item: string;
  list: Expression;
  body: Statement[];
}

export interface IfStatement extends Base {
  type: 'IfStatement';
  condition: Expression;
  // `if (let n = x):` the name the optional's value is read into
  binding?: string;
  constant?: boolean; // `const n = x`
  thenBranch: Statement[];
  elifBranches: ElifBranch[];
  elseBranch?: Statement[];
}

export interface ElifBranch {
  condition: Expression;
  binding?: string;
  constant?: boolean; // `const n = x`
  body: Statement[];
}

export interface TryStatement extends Base {
  type: 'TryStatement';
  body: Statement[];
  errorName: string;
  handler: Statement[];
}

export interface BreakStatement extends Base { type: 'BreakStatement' }
export interface ContinueStatement extends Base { type: 'ContinueStatement' }

export interface ExpressionStatement extends Base {
  type: 'ExpressionStatement';
  expression: Expression;
}

export interface ImportStatement extends Base {
  type: 'ImportStatement';
  path: string;
  namespace: string;
  names?: string[]; // `import A, B from ...`: used without the namespace
  module?: Module; // missing for a circular import
}

export interface Module {
  path: string;
  cppNamespace: string;
  program: Program;
  lines: ProcessedLine[];
  types: Map<string, DTypes.Type>; // exported structs and classes
  walker?: Walker; // set once its code is generated
}

export interface ExportDeclaration extends Base {
  type: 'ExportDeclaration';
  declaration: FunctionDef | Declaration | TypeDef | ClassDef | DeclareStatement | Identifier;
}

export type Expression =
  | BinaryOp
  | IsExpr
  | SpawnExpr
  | AwaitExpr
  | NotExpr
  | VoidExpr
  | TernaryExpr
  | NegExpr
  | NoneExpr
  | FunctionCall
  | MethodCall
  | OptionalCall
  | ExprCall
  | FieldAccess
  | IndexAccess
  | LambdaExpr
  | Identifier
  | IntegerLiteral
  | StringLiteral
  | FloatLiteral
  | BooleanLiteral
  | TypeRef
  | InterpolatedString
  | ListLiteral
  | GenList
  | GroupExpr
  | StructLiteral
  | AssignmentExpr
  | NamedArg;

export interface BinaryOp extends Base { type: 'BinaryOp'; left: Expression; op: string; right: Expression }
export interface SpawnExpr extends Base { type: 'SpawnExpr'; expression: Expression }
export interface AwaitExpr extends Base { type: 'AwaitExpr'; expression: Expression }
export interface NotExpr extends Base { type: 'NotExpr'; expression: Expression }
export interface VoidExpr extends Base { type: 'VoidExpr'; expression: Expression }
export interface TernaryExpr extends Base { type: 'TernaryExpr'; condition: Expression; then: Expression; otherwise: Expression }
// `x is T`. varType: the member of the union asked about
export interface IsExpr extends Base { type: 'IsExpr'; expression: Expression; varType: DTypes.Type }
export interface NegExpr extends Base { type: 'NegExpr'; expression: Expression }
export interface NoneExpr extends Base { type: 'NoneExpr' }
export interface GroupExpr extends Base { type: 'GroupExpr'; expression: Expression }

// instance: set when constructing a generic class, `Name<...>(...)`
export interface FunctionCall extends Base { type: 'FunctionCall'; name: string; args: Expression[]; instance?: DTypes.Type; self?: boolean }
// `object?.method(args)`, or `object?.(args)` when there is no method
export interface OptionalCall extends Base { type: 'OptionalCall'; object: Expression; method?: string; args: Expression[] }
export interface MethodCall extends Base { type: 'MethodCall'; object: Expression; method: string; args: Expression[] }
export interface ExprCall extends Base { type: 'ExprCall'; callee: Expression; args: Expression[] }
export interface FieldAccess extends Base { type: 'FieldAccess'; object: Expression; field: string }
export interface IndexAccess extends Base { type: 'IndexAccess'; object: Expression; index: Expression }

export interface LambdaExpr extends Base {
  type: 'LambdaExpr';
  params: Param[];
  body: Expression;
  returnType?: DTypes.Type;
}

// column: 0-based, for editor hints. Not set inside `${...}`
export interface Identifier extends Base { type: 'Identifier'; name: string; column?: number; self?: boolean }  // self: written `this.name`
// The literal's source text, so large integers keep their precision
export interface IntegerLiteral extends Base { type: 'IntegerLiteral'; value: string }
export interface FloatLiteral extends Base { type: 'FloatLiteral'; value: string }
// `value` is the body of a C++ string literal: escapes are kept as written
export interface StringLiteral extends Base { type: 'StringLiteral'; value: string }
export interface BooleanLiteral extends Base { type: 'BooleanLiteral'; value: boolean }
export interface TypeRef extends Base { type: 'TypeRef'; name: string }
export interface InterpolatedString extends Base { type: 'InterpolatedString'; parts: Array<string | Expression> }
export interface ListLiteral extends Base { type: 'ListLiteral'; elements: Expression[] }
export interface GenList extends Base { type: 'GenList'; itemType: DTypes.Type; size: Expression }

export interface StructLiteral extends Base {
  type: 'StructLiteral';
  structName: string;
  // the instantiated type, for `Name<...>{...}`
  instance?: DTypes.Type;
  fields: { name: string; value: Expression }[];
}

// `size: 2` in a call's arguments
export interface NamedArg extends Base { type: 'NamedArg'; name: string; value: Expression }

export interface AssignmentExpr extends Base {
  type: 'AssignmentExpr';
  target: Identifier | IndexAccess | FieldAccess;
  value: Expression;
}
