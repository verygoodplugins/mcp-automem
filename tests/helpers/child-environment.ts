import ts from 'typescript';

// Reads the source of a script, and says where a process that it starts could get the whole
// environment of the developer. In Node.js that is also what happens without an `env`.

/** The modules that start a process. */
const STARTS = new Set(['child_process', 'node:child_process', 'node-pty']);
/** Others that lead to one: `cluster.fork`, and `createRequire` of `node:module`. */
const LEADS_TO_START = new Set(['cluster', 'node:cluster', 'module', 'node:module']);

const text = (node: ts.Node | undefined) =>
  node && ts.isStringLiteralLike(node) ? node.text : undefined;

/** The module that `await import('x')`, `import('x')` or `require('x')` loads. */
function loaded(node: ts.Expression | undefined): string | undefined {
  while (node && (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node))) {
    node = node.expression;
  }
  if (!node || !ts.isCallExpression(node)) return undefined;
  const { expression: called } = node;
  const loads =
    called.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(called) && called.text === 'require');
  return loads ? text(node.arguments[0]) : undefined;
}

export function findWholeEnvironment(source: string): string[] {
  const file = ts.createSourceFile('script.mjs', source, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const report = (node: ts.Node, problem: string) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    problems.push(`line ${line + 1}: ${problem}`);
  };
  const visit = (node: ts.Node, look: (node: ts.Node) => void): void => {
    look(node);
    node.forEachChild((child) => visit(child, look));
  };

  // The local names of what starts a process, and of whole modules that can.
  const functions = new Set<string>();
  const modules = new Set<string>();
  const known = new Set<ts.Node>();
  /** `target` is what the module is bound to: a name, or names in braces. */
  const bind = (target: ts.Node): void => {
    if (ts.isIdentifier(target)) modules.add(target.text);
    else if (ts.isObjectBindingPattern(target)) {
      for (const { name } of target.elements) functions.add(name.getText(file));
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        const name = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (name) functions.add(name.getText(file));
      }
    }
  };
  visit(file, (node) => {
    if (ts.isImportDeclaration(node) && STARTS.has(text(node.moduleSpecifier)!)) {
      const { name, namedBindings } = node.importClause ?? {};
      if (name) modules.add(name.text);
      if (namedBindings && ts.isNamespaceImport(namedBindings))
        modules.add(namedBindings.name.text);
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const { name } of namedBindings.elements) functions.add(name.text);
      }
    }
    const [target, value] = ts.isVariableDeclaration(node)
      ? [node.name, node.initializer]
      : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? [node.left, node.right]
        : [];
    if (!target || !value) return;
    if (STARTS.has(loaded(value)!)) {
      bind(target);
      visit(value, (inner) => known.add(inner));
      visit(target, (inner) => known.add(inner));
    }
  });

  const starts = (node: ts.Expression): boolean =>
    (ts.isIdentifier(node) && functions.has(node.text)) ||
    ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      modules.has(node.expression.text));
  const promisified = (node: ts.Expression): boolean =>
    ts.isCallExpression(node) &&
    node.expression.getText(file).endsWith('promisify') &&
    node.arguments.some(starts);
  // Other names for them, such as `const run = promisify(execFile)`.
  for (let before = -1; before !== functions.size;) {
    before = functions.size;
    visit(file, (node) => {
      if (!ts.isVariableDeclaration(node) || !node.initializer) return;
      const { initializer: value, name } = node;
      if (starts(value) || promisified(value)) functions.add(name.getText(file));
      if (ts.isIdentifier(value) && modules.has(value.text)) bind(name);
    });
  }

  /** Whether the name is only declared here, or is that of a property of something else. */
  const isNoUse = (name: ts.Identifier): boolean => {
    const { parent } = name;
    return (
      known.has(name) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isBindingElement(parent) ||
      ((ts.isVariableDeclaration(parent) ||
        ts.isPropertyAccessExpression(parent) ||
        ts.isPropertyAssignment(parent)) &&
        parent.name === name)
    );
  };
  /** Whether the loop above, or the look at each call below, follows this use of a starter. */
  const isFollowed = (use: ts.Expression): boolean => {
    let { parent } = use;
    if (ts.isCallExpression(parent) && parent.expression === use) return true;
    if (ts.isCallExpression(parent) && promisified(parent)) parent = parent.parent;
    return ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name);
  };

  visit(file, (node) => {
    if (ts.isIdentifier(node) && !isNoUse(node)) {
      const { parent } = node;
      const member =
        modules.has(node.text) &&
        (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === node;
      const renamed =
        modules.has(node.text) && ts.isVariableDeclaration(parent) && parent.initializer === node;
      const isStarter = functions.has(node.text) || modules.has(node.text);
      if (isStarter && !renamed && !isFollowed(member ? parent : node)) {
        report(node, 'uses what starts a process other than in a direct call');
      }
    }
    const from =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? text(node.moduleSpecifier)
        : ts.isCallExpression(node)
          ? loaded(node)
          : undefined;
    if (from && (LEADS_TO_START.has(from) || (ts.isExportDeclaration(node) && STARTS.has(from)))) {
      report(node, 'loads a module that starts processes in a way this check cannot follow');
    }
    if (ts.isImportDeclaration(node) && /^(node:)?process$/.test(text(node.moduleSpecifier)!)) {
      report(node, 'imports `process`, whose environment this check then cannot follow');
    }
    if (ts.isIdentifier(node) && node.text === 'process') {
      const use = node.parent;
      if (!ts.isPropertyAccessExpression(use) || use.name === node) {
        report(use, 'uses `process` as a whole');
      } else if (use.name.text === 'env') {
        const read = use.parent;
        const oneName = ts.isPropertyAccessExpression(read) && read.expression === use;
        if (!oneName) report(use, 'uses `process.env` as a whole');
      }
    }
    if (!ts.isCallExpression(node)) return;
    if (STARTS.has(loaded(node)!) && !known.has(node)) {
      report(node, 'loads a module that starts processes in a way this check cannot follow');
    }
    if (!starts(node.expression)) return;
    const env = node.arguments
      .filter(ts.isObjectLiteralExpression)
      .flatMap((options) => [...options.properties])
      .find((property) => property.name?.getText(file) === 'env');
    const value =
      env && ts.isPropertyAssignment(env) ? env.initializer.getText(file) : env && 'env';
    if (!value || value === 'undefined') report(node, 'starts a process without an `env`');
  });
  return problems;
}
