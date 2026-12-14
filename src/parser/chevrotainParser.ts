import { CstParser } from 'chevrotain';
import {
  Let, Function, Def, Return, If, Else, Elif, True, False, String, Integer, Boolean, Float,
  Spawn, Await, Lam, LParen, RParen, LBrace, RBrace, LBracket, RBracket, Dot,
  Comma, Colon, Semicolon, Arrow, Equals, EqualEqual, NotEqual, Less, Greater, LessEqual, GreaterEqual, Plus, Minus, Power, Star, Slash, Percent, QuestionDot, Bang, Question, PlusEquals, Const, AndAnd, OrOr, Pipe, Is, Lambda, Int,
  StringLiteral, IntegerLiteral, FloatLiteral, Identifier, While, Repeat, Break, Continue, Try, Catch, Shared, Restricted, Unsafe, Type, None, End, Import, Export, As, Class, Declare, Exposes, Ellipsis, allTokens
} from './lexer';
import { cppName } from './cppNames';
import { syntaxErrors } from './syntaxErrors';

export class DaisyLangParser extends CstParser {
  // names of this file's generic classes and types, so `Name<...>(` parses as a construction and not a comparison
  genericNames = new Set<string>();

  constructor() {
    super(allTokens, { nodeLocationTracking: 'full', errorMessageProvider: syntaxErrors });
    this.performSelfAnalysis();
  }

  program = this.RULE('program', () => {
    this.MANY(() => this.SUBRULE(this.statement));
  });

  statement = this.RULE('statement', () => {
    this.OR([
      { ALT: () => this.SUBRULE(this.importStatement) },
      { ALT: () => this.SUBRULE(this.exportDeclaration) },
      { ALT: () => this.SUBRULE(this.declareStatement) },
      { ALT: () => this.SUBRULE(this.typeDef) },
      { ALT: () => this.SUBRULE(this.classDef) },
      { ALT: () => this.SUBRULE(this.declaration) },
      { ALT: () => this.SUBRULE(this.functionDef) },
      { ALT: () => this.SUBRULE(this.whileStatement) },
      { GATE: () => this.startsLock(), ALT: () => this.SUBRULE(this.lockStatement) },
      { ALT: () => this.SUBRULE(this.repeatStatement) },
      { ALT: () => this.SUBRULE(this.ifStatement) },
      { ALT: () => this.SUBRULE(this.tryStatement) },
      { ALT: () => this.SUBRULE(this.returnStatement) },
      { ALT: () => this.CONSUME(Break) },
      { ALT: () => this.CONSUME(Continue) },
      { ALT: () => this.SUBRULE(this.expressionStatement) },
    ]);
    this.OPTION(() => this.CONSUME(Semicolon));
  });

  // `import "file" as m`, `import <lib> as m`, or `import A, B from <lib>` to use names without `m.`
  importStatement = this.RULE('importStatement', () => {
    this.CONSUME(Import);
    this.OPTION(() => {
      this.AT_LEAST_ONE_SEP({ SEP: Comma, DEF: () => this.CONSUME(Identifier, { LABEL: 'names' }) });
      this.CONSUME2(Identifier, { LABEL: 'from' }); // the word `from`, checked when printed
    });
    // "file" next to this one, or <name> from the libs folders in the .bconfig (see DaisyParser.resolveLib)
    this.OR([
      { ALT: () => this.CONSUME(StringLiteral) },
      { ALT: () => { this.CONSUME(Less); this.CONSUME1(Identifier, { LABEL: 'lib' }); this.CONSUME(Greater); } },
    ]);
    this.OPTION2(() => {
      this.CONSUME(As);
      this.CONSUME3(Identifier, { LABEL: 'alias' });
    });
  });

  exportDeclaration = this.RULE('exportDeclaration', () => {
    this.CONSUME(Export);
    this.OR([
      { ALT: () => this.SUBRULE(this.functionDef) },
      { ALT: () => this.SUBRULE(this.declaration) },
      { ALT: () => this.SUBRULE(this.typeDef) },
      { ALT: () => this.SUBRULE(this.classDef) },
      { ALT: () => this.SUBRULE(this.declareStatement) },
      { ALT: () => this.CONSUME(Identifier) },
    ]);
  });

  // something defined in C++: `declare const Int X` or `declare def f(Int a) -> Int`, optionally `= "cpp::name"`,
  // or `declare type V = {Float x, Float y} = "cpp::V"`: a struct C++ lays out, copied like a number (see walker visitTypeDef)
  declareStatement = this.RULE('declareStatement', () => {
    this.CONSUME(Declare);
    this.OR([
      { ALT: () => this.SUBRULE(this.typeDef) },
      { ALT: () => {
        this.CONSUME(Const);
        this.SUBRULE(this.type);
        this.CONSUME(Identifier);
      }},
      { ALT: () => {
        this.CONSUME(Def);
        this.CONSUME2(Identifier);
        this.OPTION(() => {
          this.CONSUME(LParen);
          this.OPTION2(() => this.SUBRULE(this.paramList));
          this.CONSUME(RParen);
        });
        this.OPTION3(() => {
          this.CONSUME(Arrow);
          this.SUBRULE2(this.type);
        });
      }},
    ]);
    this.OPTION4(() => {
      this.CONSUME(Equals);
      this.CONSUME(StringLiteral);
    });
  });

  // class bodies hold only fields and methods
  // `local class` (local is only a keyword here): its objects never leave the thread that made them
  classDef = this.RULE('classDef', () => {
    this.OPTION(() => this.CONSUME2(Identifier, { LABEL: 'Local' }));
    this.CONSUME(Class);
    this.CONSUME(Identifier);
    this.OPTION2(() => this.SUBRULE(this.typeParamList));
    // `extends Parent`: not a keyword, so names `extends` still work
    this.OPTION5(() => { this.CONSUME3(Identifier, { LABEL: 'Extends' }); this.CONSUME4(Identifier, { LABEL: 'Parent' }); });
    this.CONSUME(Colon);
    this.MANY(() => {
      this.OR([
        { ALT: () => this.SUBRULE(this.declaration) },
        { ALT: () => this.SUBRULE(this.functionDef) },
      ]);
      this.OPTION3(() => this.CONSUME(Semicolon));
    });
    // missing when the class ends the file
    this.OPTION4(() => this.CONSUME(End));
  });

  // <T, ...Rest>
  typeParamList = this.RULE('typeParamList', () => {
    this.CONSUME(Less);
    this.AT_LEAST_ONE_SEP({ SEP: Comma, DEF: () => this.SUBRULE(this.typeParam) });
    this.CONSUME(Greater);
  });

  typeParam = this.RULE('typeParam', () => {
    this.OPTION(() => this.CONSUME(Ellipsis));
    this.CONSUME(Identifier);
  });

  // Name<Type, ...>(args) or Name<Type, ...>{field: value}
  genericNew = this.RULE('genericNew', () => {
    this.OPTION2(() => {
      this.CONSUME(Identifier);
      this.CONSUME(Dot);
    });
    this.CONSUME2(Identifier);
    this.CONSUME(Less);
    this.AT_LEAST_ONE_SEP({ SEP: Comma, DEF: () => this.SUBRULE(this.type) });
    this.CONSUME(Greater);
    this.OR([
      { ALT: () => {
        this.CONSUME(LParen);
        this.OPTION(() => this.SUBRULE(this.argList));
        this.CONSUME(RParen);
      }},
      { ALT: () => {
        this.CONSUME(LBrace);
        this.MANY_SEP({ SEP: Comma, DEF: () => this.SUBRULE(this.structField) });
        this.CONSUME(RBrace);
      }},
    ]);
  });

  functionDef = this.RULE('functionDef', () => {
    this.OR([
      { ALT: () => this.CONSUME(Function) },
      { ALT: () => this.CONSUME(Def) },
    ]);
    this.CONSUME(Identifier);
    this.OPTION(() => {
      this.CONSUME(LParen);
      this.OPTION2(() => this.SUBRULE(this.paramList));
      this.CONSUME(RParen);
    });
    this.OPTION3(() => {
      this.CONSUME(Arrow);
      this.SUBRULE(this.type);
    });
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
  });

  paramList = this.RULE('paramList', () => {
    this.SUBRULE(this.param);
    this.MANY(() => {
      this.CONSUME(Comma);
      this.SUBRULE2(this.param);
    });
  });

  param = this.RULE('param', () => {
    this.OR([
      { GATE: () => this.startsTypedName(), ALT: () => {
        this.SUBRULE(this.type);
        this.CONSUME(Identifier);
        this.OPTION(() => {
          this.CONSUME(Equals);
          this.SUBRULE(this.expression);
        });
      }},
      { ALT: () => this.CONSUME2(Identifier) },
    ]);
  });

  // Set when the block was closed by an explicit `end`. Such a block cannot be
  // followed by elif/else: that else belongs to an outer if.
  private blockEnded = false;

  block = this.RULE('block', () => {
    this.MANY(() => this.SUBRULE(this.statement));
    this.blockEnded = false;
    this.OPTION(() => {
      this.CONSUME(End);
      this.blockEnded = true;
    });
  });

  // True when the upcoming tokens are `Type name` rather than just `name`
  private startsTypedName(): boolean {
    const first = this.LA(1);
    const second = this.LA(2).tokenType;
    if ([LParen, Shared, Const, Unsafe, Integer, Int, String, Float, Boolean, None].includes(first.tokenType)) return true;
    return first.tokenType === Identifier && (second === Identifier || second === Dot || second === Less || second === Question || second === Pipe || first.image === 'cppType');
  }

  // tokens in the upcoming `Name` or `module.Name`
  private qualifiedLength(): number {
    return this.LA(2).tokenType === Dot && this.LA(3).tokenType === Identifier ? 3 : 1;
  }

  declaration = this.RULE('declaration', () => {
    this.OR([
      { ALT: () => this.CONSUME(Let) },
      { ALT: () => this.CONSUME(Shared) },
      { ALT: () => this.CONSUME(Restricted) },
      // `unsafe restricted`: restricted, without the thread safety warnings
      { ALT: () => { this.CONSUME(Unsafe); this.OPTION4(() => this.CONSUME2(Restricted)); } },
      { ALT: () => this.CONSUME(Const) },
    ]);
    this.OR2([
      // Type-before-name: let List<Integer> a = ...
      { GATE: () => this.startsTypedName(), ALT: () => {
        this.SUBRULE(this.type);
        this.CONSUME(Identifier);
      }},
      // Name-first: let a = ...  or  let a: Integer = ...
      { ALT: () => {
        this.CONSUME2(Identifier);
        this.OPTION(() => {
          this.CONSUME(Colon);
          this.SUBRULE2(this.type);
        });
      }},
    ]);
    this.OPTION2(() => {
      this.CONSUME(Equals);
      this.SUBRULE(this.expression);
    });
    this.OPTION3(() => this.SUBRULE(this.exposesClause));
  });

  // `exposes(get: getAge, update: updateAge)` on a class field: each pair is a field operation and the method that runs it.
  // A trailing comma is allowed, for a list wrapped over several lines
  exposesClause = this.RULE('exposesClause', () => {
    this.CONSUME(Exposes);
    this.CONSUME(LParen);
    this.CONSUME(Identifier);
    this.CONSUME(Colon);
    this.CONSUME2(Identifier);
    this.MANY({ GATE: () => this.LA(2).tokenType !== RParen, DEF: () => {
      this.CONSUME(Comma);
      this.CONSUME3(Identifier);
      this.CONSUME2(Colon);
      this.CONSUME4(Identifier);
    }});
    this.OPTION(() => this.CONSUME2(Comma));
    this.CONSUME(RParen);
  });

  returnStatement = this.RULE('returnStatement', () => {
    this.CONSUME(Return);
    this.OPTION(() => this.SUBRULE(this.expression));
  });

  typeDef = this.RULE('typeDef', () => {
    this.CONSUME(Type);
    this.CONSUME(Identifier);
    this.OPTION(() => this.SUBRULE(this.typeParamList));
    this.CONSUME(Equals);
    this.OR([
      { ALT: () => {
        this.CONSUME(LBrace);
        this.SUBRULE(this.typeField);
        this.MANY(() => {
          this.CONSUME(Comma);
          this.SUBRULE2(this.typeField);
        });
        this.CONSUME(RBrace);
      }},
      // `type Name = OtherType`, another name for it
      { ALT: () => this.SUBRULE(this.type) },
    ]);
  });

  typeField = this.RULE('typeField', () => {
    this.SUBRULE(this.type);
    this.CONSUME(Identifier);
  });

  whileStatement = this.RULE('whileStatement', () => {
    this.CONSUME(While);
    this.CONSUME(LParen);
    this.SUBRULE(this.ifCondition);
    this.CONSUME(RParen);
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
  });

  // `lock(x):` holds x's lock for the whole block (lock is only a keyword here)
  // `void x` discards a value; `void` stays usable as a name
  startsVoid(): boolean {
    return this.LA(1).image === cppName('void') && [Identifier, Spawn, Await].includes(this.LA(2).tokenType);
  }

  lockStatement = this.RULE('lockStatement', () => {
    this.CONSUME(Identifier);
    this.CONSUME(LParen);
    this.SUBRULE(this.expression);
    this.CONSUME(RParen);
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
  });

  // `lock(...)` followed by `:`, so a call to a function named lock still parses as a call
  private startsLock(): boolean {
    if (this.LA(1).image !== 'lock' || this.LA(2).tokenType !== LParen) return false;
    let depth = 0;
    for (let i = 2; ; i++) {
      const t = this.LA(i).tokenType;
      if (t === LParen) depth++;
      else if (t === RParen && --depth === 0) return this.LA(i + 1).tokenType === Colon;
      else if (t.name === 'EOF') return false;
    }
  }

  // repeat(let i = start, count): runs while i < count
  repeatStatement = this.RULE('repeatStatement', () => {
    this.CONSUME(Repeat);
    this.CONSUME(LParen);
    this.OR([
      { ALT: () => {
        this.CONSUME(Let);
        this.CONSUME(Identifier);
        this.CONSUME(Equals);
        this.SUBRULE(this.expression);
        this.CONSUME(Comma);
        this.SUBRULE2(this.expression);
      }},
      // `item of list`, `of` is only a word here
      { ALT: () => {
        this.CONSUME2(Identifier);
        this.CONSUME3(Identifier);
        this.SUBRULE3(this.expression);
      }},
    ]);
    this.CONSUME(RParen);
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
  });

  // `x > 0`, or `let n = x` / `const n = x`: enters the branch only if the optional x has a value, read once into n
  ifCondition = this.RULE('ifCondition', () => {
    this.OPTION(() => {
      this.OR([
        { ALT: () => this.CONSUME(Let) },
        { ALT: () => this.CONSUME(Const) },
      ]);
      this.CONSUME(Identifier);
      this.CONSUME(Equals);
    });
    this.SUBRULE(this.expression);
  });

  ifStatement = this.RULE('ifStatement', () => {
    this.CONSUME(If);
    this.CONSUME(LParen);
    this.SUBRULE(this.ifCondition);
    this.CONSUME(RParen);
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
    this.MANY({
      GATE: () => !this.blockEnded,
      DEF: () => {
        this.CONSUME(Elif);
        this.CONSUME2(LParen);
        this.SUBRULE2(this.ifCondition);
        this.CONSUME2(RParen);
        this.CONSUME2(Colon);
        this.SUBRULE2(this.block);
      },
    });
    this.OPTION({
      GATE: () => !this.blockEnded,
      DEF: () => {
        this.CONSUME(Else);
        this.CONSUME3(Colon);
        this.SUBRULE3(this.block);
      },
    });
  });

  tryStatement = this.RULE('tryStatement', () => {
    this.CONSUME(Try);
    this.CONSUME(Colon);
    this.SUBRULE(this.block);
    this.CONSUME(Catch);
    this.CONSUME(LParen);
    this.CONSUME(Identifier);
    this.CONSUME(RParen);
    this.CONSUME2(Colon);
    this.SUBRULE2(this.block);
  });

  // The comma form is only valid for `await a, b, c`
  expressionStatement = this.RULE('expressionStatement', () => {
    this.SUBRULE(this.expression);
    this.MANY(() => {
      this.CONSUME(Comma);
      this.SUBRULE2(this.expression);
    });
  });

  expression = this.RULE('expression', () => {
    this.SUBRULE(this.assignmentExpr);
  });

  assignmentExpr = this.RULE('assignmentExpr', () => {
    this.SUBRULE(this.conditionalExpr);
    this.OPTION(() => {
      this.OR([
        { ALT: () => this.CONSUME(Equals) },
        { ALT: () => this.CONSUME(PlusEquals) },
      ]);
      this.SUBRULE2(this.conditionalExpr);
    });
  });

  // `a if cond else b`. The `if` must be on the line of `a`: newlines are skipped, and an `if` statement on the
  // next line would otherwise be read as the start of one
  conditionalExpr = this.RULE('conditionalExpr', () => {
    this.SUBRULE(this.logicalOrExpr);
    this.OPTION({
      GATE: () => this.LA(1).startLine === this.LA(0).endLine,
      DEF: () => {
        this.CONSUME(If);
        this.SUBRULE2(this.logicalOrExpr);
        this.CONSUME(Else);
        this.SUBRULE(this.conditionalExpr);
      },
    });
  });

  logicalOrExpr = this.RULE('logicalOrExpr', () => {
    this.SUBRULE(this.logicalAndExpr);
    this.MANY(() => {
      this.CONSUME(OrOr);
      this.SUBRULE2(this.logicalAndExpr);
    });
  });

  logicalAndExpr = this.RULE('logicalAndExpr', () => {
    this.SUBRULE(this.comparisonExpr);
    this.MANY(() => {
      this.CONSUME(AndAnd);
      this.SUBRULE2(this.comparisonExpr);
    });
  });

  comparisonExpr = this.RULE('comparisonExpr', () => {
    this.SUBRULE(this.addExpr);
    this.MANY(() => {
      this.OR([
        { ALT: () => this.CONSUME(EqualEqual) },
        { ALT: () => this.CONSUME(NotEqual) },
        { ALT: () => this.CONSUME(LessEqual) },
        { ALT: () => this.CONSUME(GreaterEqual) },
        { ALT: () => this.CONSUME(Less) },
        { ALT: () => this.CONSUME(Greater) },
      ]);
      this.SUBRULE2(this.addExpr);
    });
    // `x is T`: which type a union holds
    this.OPTION(() => {
      this.CONSUME(Is);
      this.SUBRULE(this.type);
    });
  });

  addExpr = this.RULE('addExpr', () => {
    this.SUBRULE(this.mulExpr);
    this.MANY(() => {
      this.OR([
        { ALT: () => this.CONSUME(Plus) },
        { ALT: () => this.CONSUME(Minus) },
      ]);
      this.SUBRULE2(this.mulExpr);
    });
  });

  mulExpr = this.RULE('mulExpr', () => {
    this.SUBRULE(this.unaryExpr);
    this.MANY(() => {
      this.OR([
        { ALT: () => this.CONSUME(Star) },
        { ALT: () => this.CONSUME(Slash) },
        { ALT: () => this.CONSUME(Percent) },
      ]);
      this.SUBRULE2(this.unaryExpr);
    });
  });

  unaryExpr = this.RULE('unaryExpr', () => {
    this.OR([
      { GATE: () => this.startsVoid(), ALT: () => {
        this.CONSUME(Identifier);
        this.SUBRULE5(this.unaryExpr);
      }},
      { ALT: () => {
        this.CONSUME(Spawn);
        this.SUBRULE(this.unaryExpr);
      }},
      { ALT: () => {
        this.CONSUME(Await);
        this.SUBRULE2(this.unaryExpr);
      }},
      { ALT: () => {
        this.CONSUME(Bang);
        this.SUBRULE3(this.unaryExpr);
      }},
      { ALT: () => {
        this.CONSUME(Minus);
        this.SUBRULE4(this.unaryExpr);
      }},
      { ALT: () => this.SUBRULE(this.powerExpr) },
    ]);
  });

  // Right associative, and binds tighter than unary minus: -2 ** 2 == -4
  powerExpr = this.RULE('powerExpr', () => {
    this.SUBRULE(this.postfixExpr);
    this.OPTION(() => {
      this.CONSUME(Power);
      this.SUBRULE(this.unaryExpr);
    });
  });

  postfixExpr = this.RULE('postfixExpr', () => {
    this.SUBRULE(this.primary);
    this.MANY(() => this.SUBRULE(this.suffix));
  });

  suffix = this.RULE('suffix', () => {
    this.OR([
      // `f?.(args)` and `obj?.method(args)`: the call happens only when there is something to call it on
      { ALT: () => {
        this.CONSUME(QuestionDot);
        this.OPTION3(() => this.CONSUME3(Identifier));
        this.CONSUME3(LParen);
        this.OPTION4(() => this.SUBRULE3(this.argList));
        this.CONSUME3(RParen);
      }},
      { ALT: () => {
        this.CONSUME(Dot);
        // Field/method name can be identifier or keyword
        this.OR2([
          { ALT: () => this.CONSUME(Identifier) },
          { ALT: () => this.CONSUME(String) },
          { ALT: () => this.CONSUME(Int) },
          { ALT: () => this.CONSUME(Boolean) },
          { ALT: () => this.CONSUME(Float) },
        ]);
      }},
      { ALT: () => {
        this.CONSUME(LParen);
        this.OPTION(() => this.SUBRULE(this.argList));
        this.CONSUME(RParen);
      }},
      { ALT: () => {
        this.CONSUME(LBracket);
        this.SUBRULE(this.expression);
        this.CONSUME(RBracket);
      }},
      // x? has a value, x! is the value
      { ALT: () => this.CONSUME(Question) },
      { ALT: () => this.CONSUME(Bang) },
    ]);
  });

  argList = this.RULE('argList', () => {
    this.AT_LEAST_ONE_SEP({ SEP: Comma, DEF: () => this.SUBRULE(this.argument) });
  });

  // `f(x, size: 2)`: a name and `:` before an argument give it to that parameter
  argument = this.RULE('argument', () => {
    this.OPTION({ GATE: () => this.LA(2).tokenType === Colon, DEF: () => {
      this.CONSUME(Identifier);
      this.CONSUME(Colon);
    }});
    this.SUBRULE(this.expression);
  });

  structLiteral = this.RULE('structLiteral', () => {
    this.OPTION2(() => {
      this.CONSUME(Identifier);
      this.CONSUME(Dot);
    });
    this.CONSUME2(Identifier);
    this.CONSUME(LBrace);
    this.OPTION(() => {
      this.SUBRULE(this.structField);
      this.MANY(() => {
        this.CONSUME(Comma);
        this.SUBRULE2(this.structField);
      });
    });
    this.CONSUME(RBrace);
  });

  structField = this.RULE('structField', () => {
    this.CONSUME(Identifier);
    // `{text}` is `{text: text}`
    this.OPTION(() => {
      this.CONSUME(Colon);
      this.SUBRULE(this.expression);
    });
  });

  // genlist<Type>(size)
  genList = this.RULE('genList', () => {
    this.CONSUME(Identifier);
    this.CONSUME(Less);
    this.SUBRULE(this.type);
    this.CONSUME(Greater);
    this.CONSUME(LParen);
    this.SUBRULE(this.expression);
    this.CONSUME(RParen);
  });

  primary = this.RULE('primary', () => {
    this.OR([
      {
        GATE: () => this.LA(1).tokenType === Identifier && this.LA(this.qualifiedLength() + 1).tokenType === LBrace,
        ALT: () => this.SUBRULE(this.structLiteral),
      },
      {
        GATE: () => this.LA(1).image === 'genlist' && this.LA(2).tokenType === Less,
        ALT: () => this.SUBRULE(this.genList),
      },
      {
        GATE: () => {
          const n = this.qualifiedLength();
          const name = n === 1 ? this.LA(1).image : `${this.LA(1).image}.${this.LA(3).image}`;
          return this.genericNames.has(name) && this.LA(n + 1).tokenType === Less;
        },
        ALT: () => this.SUBRULE(this.genericNew),
      },
      { ALT: () => this.CONSUME(Identifier) },
      { ALT: () => this.CONSUME(IntegerLiteral) },
      { ALT: () => this.CONSUME(FloatLiteral) },
      { ALT: () => this.CONSUME(StringLiteral) },
      { ALT: () => this.CONSUME(True) },
      { ALT: () => this.CONSUME(False) },
      { ALT: () => this.CONSUME(None) },
      { ALT: () => this.CONSUME(Integer) },
      { ALT: () => this.CONSUME(Int) },
      { ALT: () => this.CONSUME(Float) },
      { ALT: () => this.CONSUME(Boolean) },
      { ALT: () => this.CONSUME(String) },
      { ALT: () => this.SUBRULE(this.lambda) },
      { ALT: () => this.SUBRULE(this.listLiteral) },
      { ALT: () => {
        this.CONSUME(LParen);
        this.SUBRULE(this.expression);
        this.CONSUME(RParen);
      }},
    ]);
  });

  listLiteral = this.RULE('listLiteral', () => {
    this.CONSUME(LBracket);
    this.OPTION(() => {
      this.SUBRULE(this.expression);
      this.MANY(() => {
        this.CONSUME(Comma);
        this.SUBRULE2(this.expression);
      });
    });
    this.CONSUME(RBracket);
  });

  lambda = this.RULE('lambda', () => {
    this.OR([
      { ALT: () => this.CONSUME(Lam) },
      { ALT: () => this.CONSUME(Lambda) },
    ]);
    this.CONSUME(LParen);
    this.OPTION(() => this.SUBRULE(this.paramList));
    this.CONSUME(RParen);
    this.OPTION2(() => {
      this.CONSUME(Arrow);
      this.SUBRULE(this.type);
    });
    this.CONSUME(Colon);
    this.SUBRULE(this.expression);
  });

  // `A`, or the union `A | B`, which may be wrapped in parentheses
  type = this.RULE('type', () => {
    this.OR([
      { GATE: () => this.LA(1).tokenType === LParen || (this.LA(1).tokenType === Const && this.LA(2).tokenType === LParen), ALT: () => {
        this.OPTION(() => this.CONSUME(Const));
        this.CONSUME(LParen);
        this.SUBRULE(this.type);
        this.CONSUME(RParen);
      }},
      { ALT: () => {
        this.SUBRULE(this.singleType);
        this.MANY(() => {
          this.CONSUME(Pipe);
          this.SUBRULE2(this.singleType);
        });
      }},
    ]);
  });

  singleType = this.RULE('singleType', () => {
    this.OPTION(() => this.OR2([
      { ALT: () => this.CONSUME(Shared) },
      { ALT: () => this.CONSUME(Const) },
      { ALT: () => this.CONSUME2(Unsafe) },
      { ALT: () => this.CONSUME(Ellipsis) },
    ]));
    this.OR([
      // cppType("SDL_Event")
      { GATE: () => this.LA(1).image === 'cppType' && this.LA(2).tokenType === LParen, ALT: () => {
        this.CONSUME2(Identifier);
        this.CONSUME(LParen);
        this.CONSUME(StringLiteral);
        this.CONSUME(RParen);
      }},
      { ALT: () => this.CONSUME(String) },
      { ALT: () => this.CONSUME(Integer) },
      { ALT: () => this.CONSUME(Int) },
      { ALT: () => this.CONSUME(Boolean) },
      { ALT: () => this.CONSUME(Float) },
      { ALT: () => this.CONSUME(None) },
      { ALT: () => { // Custom types, maybe `module.Name`
        this.CONSUME(Identifier);
        this.OPTION3(() => {
          this.CONSUME(Dot);
          this.CONSUME3(Identifier);
        });
      }},
    ]);
    // Optional generic parameter(s) e.g. List<Integer>, Function<None, Integer, String>
    this.OPTION2(() => {
      this.CONSUME(Less);
      this.SUBRULE(this.type);
      this.MANY(() => {
        this.CONSUME(Comma);
        this.SUBRULE2(this.type);
      });
      this.CONSUME(Greater);
    });
    // Int? is Optional<Int>
    this.OPTION4(() => this.CONSUME(Question));
  });
}

export const parser = new DaisyLangParser();
