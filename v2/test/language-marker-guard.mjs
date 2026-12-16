// L2a source guard for natural-language markers in the host.
// It uses the installed Prettier TypeScript parser (the pinned TypeScript 7
// package does not expose the classic compiler API) and fingerprints every
// reviewed protocol site or temporary violation by file, symbol and exact
// expression source. No word lists or file-level exemptions are accepted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as prettierTs from 'prettier/plugins/typescript';

// Reviewed protocol fields whose typed values are enums, statuses, IDs, or
// schema keys. Equality/switch on these fields is protocol, not prose parsing.
// A free-text variable is never accepted merely because it has a nearby name.
export const protocolFields = new Set([
  'action',
  'api',
  'args',
  'category',
  'cause',
  'channel',
  'code',
  'collection',
  'command',
  'contentType',
  'cutoff',
  'field',
  'kind',
  'marker',
  'mode',
  'operation',
  'outcome',
  'phase',
  'placement',
  'profile',
  'protocol',
  'provider',
  'reason',
  'relation',
  'role',
  'scope',
  'status',
  'stopReason',
  'store',
  'surface',
  'target',
  'tier',
  'tool',
  'toolName',
  'type',
]);

function unwrapExpr(node) {
  let cur = node;
  while (
    cur &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'ParenthesizedExpression',
    ].includes(cur.type)
  ) {
    cur = cur.expression ?? cur.argument;
  }
  return cur;
}

function normalizeText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// Structural Unicode/ASCII patterns are protocol boundaries and schema formats,
// not prose rules. Reject script selectors, non-ASCII literals, and literal
// letters/digits outside explicit ASCII character-class ranges. This keeps
// patterns such as /[\p{L}\p{N}]+/u or /^[a-f0-9]{64}$/u accepted while a new
// word, phrase, or different-script literal is a reviewed candidate.
export function isStructuralRegex(pattern) {
  let i = 0;
  let inClass = false;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next === 'p' || next === 'P') {
        const open = pattern[i + 2];
        if (open !== '{') return false;
        const end = pattern.indexOf('}', i + 3);
        if (end < 0) return false;
        const prop = pattern.slice(i + 3, end);
        if (/Script|Script_Extensions|scx?=/u.test(prop)) return false;
        i = end + 1;
        continue;
      }
      if (next === 'u' && pattern[i + 2] === '{') {
        const end = pattern.indexOf('}', i + 3);
        if (end < 0) return false;
        i = end + 1;
        continue;
      }
      i += 2;
      continue;
    }
    if (inClass) {
      if (ch === ']') {
        inClass = false;
        i++;
        continue;
      }
      if (ch === '[') return false;
      if (/[A-Za-z0-9]/.test(ch)) {
        if (
          i + 2 < pattern.length &&
          pattern[i + 1] === '-' &&
          /[A-Za-z0-9]/.test(pattern[i + 2]) &&
          ch.codePointAt(0) < pattern.charCodeAt(i + 2)
        ) {
          i += 3;
          continue;
        }
        return false;
      }
      if (ch.codePointAt(0) > 0x7f) return false;
      i++;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      i++;
      continue;
    }
    if ('^$.*+?()|{}/,:;-=!<>_&#%@~ \t\r\n'.includes(ch)) {
      i++;
      continue;
    }
    return false;
  }
  return !inClass;
}

function collectModuleExports(text, ast) {
  const exports = new Map();
  for (const statement of ast.body ?? []) {
    if (
      statement.type !== 'ExportNamedDeclaration' ||
      statement.declaration?.type !== 'VariableDeclaration' ||
      statement.declaration.kind !== 'const'
    )
      continue;
    for (const declarator of statement.declaration.declarations) {
      if (declarator.id?.type !== 'Identifier' || !declarator.init) continue;
      const init = unwrapExpr(declarator.init);
      if (
        (init.type === 'Literal' &&
          (typeof init.value === 'string' || init.regex)) ||
        init.type === 'TemplateLiteral'
      )
        exports.set(declarator.id.name, {
          node: init,
          text,
        });
    }
  }
  return exports;
}

function parseFile(text, fileName) {
  return prettierTs.parsers.typescript.parse(text, { filepath: fileName });
}

function collectDeclarations(ast, text, nodes, bindings) {
  const nameOf = (node, parent) =>
    node.id?.name ||
    node.key?.name ||
    (parent?.type === 'VariableDeclarator' && parent.id?.name) ||
    (parent?.type === 'Property' && parent.key?.name) ||
    (parent?.type === 'AssignmentExpression' &&
      text.slice(parent.left.range[0], parent.left.range[1])) ||
    'anonymous';

  function visit(node, parent, symbolPath) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent, symbolPath);
      return;
    }
    if (!node.type || typeof node.range?.[0] !== 'number') return;
    let sym = symbolPath;
    if (parent === null) sym = '<module>';
    if (
      [
        'FunctionDeclaration',
        'FunctionExpression',
        'ArrowFunctionExpression',
        'ClassMethod',
        'ClassPrivateMethod',
        'ObjectMethod',
      ].includes(node.type)
    ) {
      const name = nameOf(node, parent);
      sym = symbolPath ? `${symbolPath}.${name}` : name;
    }
    if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      sym = node.id?.name || symbolPath;
    }
    node._symbol = sym || '<module>';
    nodes.push(node);
    if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'Identifier' &&
      node.init
    ) {
      const declaration = parent;
      if (
        declaration?.type === 'VariableDeclaration' &&
        declaration.kind === 'const'
      ) {
        const key = sym || '<module>';
        if (!bindings.has(key)) bindings.set(key, new Map());
        const init = unwrapExpr(node.init);
        if (
          init &&
          [
            'Literal',
            'TemplateLiteral',
            'ArrayExpression',
            'ObjectExpression',
            'NewExpression',
            'Identifier',
          ].includes(init.type)
        ) {
          bindings.get(key).set(node.id.name, { node: init, symbol: sym });
        }
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (
        [
          'loc',
          'range',
          'parent',
          'tokens',
          'comments',
          'extra',
          '_symbol',
        ].includes(k)
      )
        continue;
      if (Array.isArray(v)) {
        for (const child of v)
          if (child && typeof child === 'object' && child.type)
            visit(child, node, sym);
      } else if (v && typeof v === 'object' && v.type) {
        visit(v, node, sym);
      }
    }
  }
  visit(ast, null, '');
  return nodes;
}

function literalInfo(node, text, resolveIdentifier, depth = 0) {
  if (!node || depth > 4) return undefined;
  node = unwrapExpr(node);
  if (node.type === 'Literal') {
    if (node.regex)
      return {
        kind: 'regex',
        value: node.regex.pattern,
        flags: node.regex.flags,
        node,
      };
    if (typeof node.value === 'string')
      return { kind: 'string', value: node.value, node };
    return undefined;
  }
  if (node.type === 'TemplateLiteral') {
    return {
      kind: 'template',
      value: node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('${}'),
      node,
    };
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = literalInfo(node.left, text, resolveIdentifier, depth + 1);
    const right = literalInfo(node.right, text, resolveIdentifier, depth + 1);
    if (left && right && left.kind === 'string' && right.kind === 'string')
      return { kind: 'string', value: left.value + right.value, node };
    return undefined;
  }
  if (node.type === 'Identifier') {
    const resolved = resolveIdentifier(node.name, node);
    if (resolved?.node && resolved.node !== node)
      return literalInfo(resolved.node, text, resolveIdentifier, depth + 1);
    return undefined;
  }
  return undefined;
}

function arrayLiterals(node, text, resolveIdentifier, depth = 0) {
  if (!node || depth > 4) return undefined;
  node = unwrapExpr(node);
  if (node.type === 'ArrayExpression') {
    const items = [];
    for (const el of node.elements) {
      if (!el) return undefined;
      const info = literalInfo(el, text, resolveIdentifier, depth + 1);
      if (!info || !['string', 'template'].includes(info.kind))
        return undefined;
      items.push(info.value);
    }
    return items.length ? { items, node } : undefined;
  }
  if (node.type === 'Identifier') {
    const resolved = resolveIdentifier(node.name, node);
    if (resolved?.node && resolved.node !== node)
      return arrayLiterals(resolved.node, text, resolveIdentifier, depth + 1);
  }
  return undefined;
}

export function scanSource({ file, text }, context = {}) {
  const ast = parseFile(text, file);
  const nodes = [];
  const bindings = new Map();
  const imports = new Map();
  (function setParents(node, parent) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) setParents(child, parent);
      return;
    }
    if (!node.type) return;
    node.parent = parent;
    for (const [k, v] of Object.entries(node)) {
      if (
        [
          'loc',
          'range',
          'parent',
          'tokens',
          'comments',
          'extra',
          '_symbol',
        ].includes(k)
      )
        continue;
      if (Array.isArray(v)) {
        for (const child of v)
          if (child && typeof child === 'object') setParents(child, node);
      } else if (v && typeof v === 'object' && v.type) {
        setParents(v, node);
      }
    }
  })(ast, null);
  collectDeclarations(ast, text, nodes, bindings);
  for (const statement of ast.body ?? []) {
    if (statement.type !== 'ImportDeclaration') continue;
    for (const specifier of statement.specifiers ?? []) {
      if (
        specifier.local?.type === 'Identifier' &&
        specifier.imported?.type === 'Identifier'
      )
        imports.set(specifier.local.name, {
          source: statement.source.value,
          imported: specifier.imported.name,
        });
    }
  }

  const resolveImported = (name) => {
    const entry = imports.get(name);
    if (!entry || !entry.source.startsWith('.')) return undefined;
    const target = path.posix.normalize(
      path.posix.join(
        path.posix.dirname(file),
        entry.source.replace(/\.js$/u, '.ts'),
      ),
    );
    const found = context.moduleExports?.get(target)?.get(entry.imported);
    if (!found) return undefined;
    const resolvedNode = found.node;
    if (
      resolvedNode.type === 'Literal' &&
      typeof resolvedNode.value === 'string'
    )
      return {
        node: resolvedNode,
        importedFile: target,
        importedText: found.text,
      };
    if (resolvedNode.type === 'Literal' && resolvedNode.regex)
      return {
        node: resolvedNode,
        importedFile: target,
        importedText: found.text,
      };
    if (resolvedNode.type === 'TemplateLiteral')
      return {
        node: resolvedNode,
        importedFile: target,
        importedText: found.text,
      };
    return undefined;
  };

  const resolveIdentifier = (name, node) => {
    let pathParts = (node._symbol ?? '<module>').split('.');
    while (pathParts.length) {
      const key = pathParts.join('.') || '<module>';
      const map = bindings.get(key);
      if (map?.has(name)) {
        const binding = map.get(name);
        if (binding.node.type === 'Identifier' && binding.node.name === name)
          return undefined;
        if (binding.node.type === 'Identifier') {
          const resolved = resolveIdentifier(binding.node.name, binding.node);
          if (resolved) return resolved;
        }
        return binding;
      }
      if (pathParts.length === 1) break;
      pathParts.pop();
    }
    return resolveImported(name);
  };

  const candidates = [];
  const fingerprint = (kind, operation, symbol, code) =>
    crypto
      .createHash('sha256')
      .update([kind, operation, file, symbol, code].join('\n'))
      .digest('hex')
      .slice(0, 16);
  const src = (node) => text.slice(node.range[0], node.range[1]);
  const lineOf = (node) =>
    node.loc?.start?.line ?? text.slice(0, node.range[0]).split('\n').length;

  const subjectInfo = (expr) => {
    if (!expr) return {};
    if (expr.type === 'Identifier')
      return {
        subjectText: expr.name,
        field: expr.name,
        subjectKind: 'identifier',
      };
    if (expr.type === 'MemberExpression') {
      let name;
      if (!expr.computed && expr.property?.type === 'Identifier')
        name = expr.property.name;
      else if (
        expr.computed &&
        expr.property?.type === 'Literal' &&
        typeof expr.property.value === 'string'
      )
        name = expr.property.value;
      const objectText =
        expr.object?.type === 'Identifier' ? expr.object.name : undefined;
      if (
        objectText === 'args' &&
        expr.computed &&
        !(
          expr.property?.type === 'Literal' &&
          typeof expr.property.value === 'string'
        )
      )
        return {
          subjectText: 'args[...]',
          field: 'args',
          subjectKind: 'cli-arg',
        };
      return {
        subjectText: normalizeText(src(expr)),
        field: name,
        subjectKind: 'member',
        objectText,
      };
    }
    return { subjectText: normalizeText(src(expr)), subjectKind: 'expression' };
  };

  const add = (kind, operation, node, extra = {}) => {
    const symbol = node._symbol || '<module>';
    const code = src(node);
    candidates.push({
      file,
      line: lineOf(node),
      symbol,
      kind,
      operation,
      fingerprint: fingerprint(kind, operation, symbol, code),
      code,
      preview: normalizeText(code).slice(0, 220),
      ...extra,
    });
  };

  for (const node of nodes) {
    if (!node.type) continue;
    if (
      (node.type === 'NewExpression' || node.type === 'CallExpression') &&
      node.callee?.type === 'Identifier' &&
      node.callee.name === 'RegExp'
    ) {
      add('regex-constructor', 'RegExp', node, { dynamic: true });
    }
    if (node.type === 'Literal' && node.regex) {
      const structural = isStructuralRegex(node.regex.pattern);
      add('regex-literal', 'regex', node, {
        pattern: node.regex.pattern,
        flags: node.regex.flags,
        autoProtocol: structural
          ? 'structural-unicode-or-ascii-pattern'
          : undefined,
      });
    }
    if (
      node.type === 'BinaryExpression' &&
      ['===', '!==', '==', '!='].includes(node.operator)
    ) {
      const leftLit = literalInfo(node.left, text, resolveIdentifier);
      const rightLit = literalInfo(node.right, text, resolveIdentifier);
      const lit = leftLit || rightLit;
      if (lit) {
        const subjectNode = leftLit ? node.right : node.left;
        const subject = subjectInfo(subjectNode);
        const other = leftLit ? node.right : node.left;
        const isTypeof =
          other?.type === 'UnaryExpression' && other.operator === 'typeof';
        const jsType =
          lit.kind === 'string' &&
          [
            'undefined',
            'object',
            'boolean',
            'number',
            'bigint',
            'string',
            'symbol',
            'function',
          ].includes(lit.value);
        let autoProtocol;
        if (isTypeof && jsType) autoProtocol = 'typeof-js-type';
        else if (
          subject.field &&
          protocolFields.has(subject.field) &&
          subject.subjectKind !== 'cli-arg'
        )
          autoProtocol = `protocol-field:${subject.field}:${node.operator}`;
        else if (subject.subjectKind === 'cli-arg' && subject.field === 'args')
          autoProtocol = `protocol-field:args:${node.operator}`;
        else if (
          lit.kind === 'string' &&
          /^\/[a-z0-9][a-z0-9_-]*$/u.test(lit.value)
        )
          autoProtocol = 'slash-command-literal';
        else if (
          lit.kind === 'string' &&
          /^--?[a-z0-9][a-z0-9-]*$/u.test(lit.value)
        )
          autoProtocol = 'cli-flag-literal';
        add('equality', node.operator, node, {
          ...subject,
          literalKind: lit.kind,
          literalValue: lit.value,
          autoProtocol,
        });
      }
    }
    if (node.type === 'SwitchStatement') {
      const cases = (node.cases ?? []).filter((c) => {
        if (!c.test) return false;
        const info = literalInfo(c.test, text, resolveIdentifier);
        return info && ['string', 'template'].includes(info.kind);
      });
      if (cases.length) {
        const subject = subjectInfo(node.discriminant);
        let autoProtocol;
        if (subject.field && protocolFields.has(subject.field))
          autoProtocol = `protocol-field:${subject.field}:switch`;
        add('switch', 'switch', node, { ...subject, autoProtocol });
      }
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee;
      let prop;
      if (callee?.type === 'MemberExpression' && !callee.computed)
        prop = callee.property?.name;
      else if (callee?.type === 'Identifier') prop = callee.name;
      const firstArg = node.arguments?.[0];
      const opsPattern = new Set([
        'test',
        'exec',
        'match',
        'matchAll',
        'search',
        'replace',
        'replaceAll',
        'split',
      ]);
      const opsMembership = new Set([
        'includes',
        'startsWith',
        'endsWith',
        'indexOf',
        'lastIndexOf',
        'has',
        'get',
      ]);
      if (
        prop &&
        (opsPattern.has(prop) || opsMembership.has(prop)) &&
        firstArg
      ) {
        const argLit = literalInfo(firstArg, text, resolveIdentifier);
        if (argLit && argLit.kind !== 'regex') {
          const receiver =
            callee.type === 'MemberExpression'
              ? subjectInfo(callee.object)
              : {};
          add('call', prop, node, {
            ...receiver,
            literalKind: argLit.kind,
            literalValue: argLit.value,
          });
        }
      }
      if (
        callee?.type === 'MemberExpression' &&
        !callee.computed &&
        ['includes', 'indexOf', 'has'].includes(callee.property?.name)
      ) {
        const receiver = unwrapExpr(callee.object);
        if (receiver?.type === 'ArrayExpression') {
          const arr = arrayLiterals(receiver, text, resolveIdentifier);
          if (arr) {
            add('lookup-array-inline', callee.property.name, node, {
              valuesCount: arr.items.length,
            });
          }
        }
        if (receiver?.type === 'Identifier') {
          const bind = resolveIdentifier(receiver.name, receiver);
          if (bind?.node?.type === 'ArrayExpression' && !bind.importedFile) {
            const arr = arrayLiterals(bind.node, text, resolveIdentifier);
            if (arr) {
              add('lookup-array-declaration', 'array-literal', bind.node, {
                declared: receiver.name,
                valuesCount: arr.items.length,
              });
            }
          }
        }
      }
      if (
        callee?.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object?.name === 'Object' &&
        callee.property?.name === 'hasOwn' &&
        node.arguments?.[0]?.type === 'Identifier'
      ) {
        const bind = resolveIdentifier(
          node.arguments[0].name,
          node.arguments[0],
        );
        if (bind?.node?.type === 'ObjectExpression') {
          const props = bind.node.properties.filter(
            (p) => p.type === 'Property',
          );
          add('lookup-object', 'object-literal', bind.node, {
            declared: node.arguments[0].name,
            propCount: props.length,
          });
        }
      }
    }
    if (
      node.type === 'NewExpression' &&
      node.callee?.type === 'Identifier' &&
      ['Set', 'Map'].includes(node.callee.name) &&
      node.arguments?.[0]?.type === 'ArrayExpression'
    ) {
      const arr = node.arguments[0];
      const allStringOrNumber =
        arr.elements.length > 0 &&
        arr.elements.every((el) => {
          if (!el) return false;
          if (el.type === 'Literal')
            return typeof el.value === 'string' || typeof el.value === 'number';
          if (el.type === 'TemplateLiteral') return el.expressions.length === 0;
          if (el.type === 'ArrayExpression')
            return el.elements.every(
              (x) =>
                x &&
                x.type === 'Literal' &&
                (typeof x.value === 'string' || typeof x.value === 'number'),
            );
          return false;
        });
      if (allStringOrNumber)
        add('lookup-collection', node.callee.name.toLowerCase(), node, {
          valuesCount: arr.elements.length,
        });
    }
    if (node.type === 'ArrayExpression') {
      let p = node.parent;
      while (
        p &&
        [
          'TSAsExpression',
          'TSSatisfiesExpression',
          'TSNonNullExpression',
          'ParenthesizedExpression',
        ].includes(p.type)
      )
        p = p.parent;
      if (
        p?.type === 'VariableDeclarator' &&
        p.id?.type === 'Identifier' &&
        p.parent?.type === 'VariableDeclaration' &&
        p.parent.kind === 'const' &&
        p.parent.parent?.type === 'ExportNamedDeclaration'
      ) {
        const arr = arrayLiterals(node, text, resolveIdentifier);
        if (arr) {
          add('lookup-array-declaration', 'array-literal', node, {
            declared: p.id.name,
            valuesCount: arr.items.length,
          });
        }
      }
    }
    if (node.type === 'ObjectExpression') {
      let p = node.parent;
      while (
        p &&
        [
          'TSAsExpression',
          'TSSatisfiesExpression',
          'TSNonNullExpression',
          'ParenthesizedExpression',
        ].includes(p.type)
      )
        p = p.parent;
      if (p?.type === 'VariableDeclarator' && p.id?.type === 'Identifier') {
        const objName = p.id.name;
        let usedLookup = false;
        for (const o of nodes) {
          if (
            o.type !== 'MemberExpression' ||
            !o.computed ||
            o.object?.type !== 'Identifier'
          )
            continue;
          const resolved = resolveIdentifier(o.object.name, o.object);
          if (o.object.name === objName || resolved?.node === node) {
            usedLookup = true;
            break;
          }
        }
        if (usedLookup) {
          const props = node.properties.filter((x) => x.type === 'Property');
          add('lookup-object', 'object-literal', node, {
            declared: objName,
            propCount: props.length,
          });
        }
      }
    }
  }

  const seen = new Map();
  const deduped = [];
  for (const c of candidates) {
    const key = [c.kind, c.operation, c.file, c.symbol, c.fingerprint].join(
      '|',
    );
    if (c.kind === 'lookup-array-declaration' && seen.has(key)) continue;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    c.occurrence = count;
    deduped.push(c);
  }
  return deduped;
}

export function scanTree(srcDir) {
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.ts')) files.push(full);
    }
  }
  walk(srcDir);
  files.sort();
  const parsed = files.map((full) => {
    const file = path
      .relative(path.dirname(srcDir), full)
      .split(path.sep)
      .join('/');
    const text = fs.readFileSync(full, 'utf8');
    return { file, text, ast: parseFile(text, file) };
  });
  const moduleExports = new Map(
    parsed.map(({ file, text, ast }) => [
      file,
      collectModuleExports(text, ast),
    ]),
  );
  const candidates = [];
  for (const { file, text } of parsed) {
    candidates.push(...scanSource({ file, text }, { moduleExports }));
  }
  return candidates;
}

export const siteKey = (candidate) =>
  [
    candidate.file,
    candidate.symbol,
    candidate.kind,
    candidate.operation,
    candidate.fingerprint,
    candidate.occurrence ?? 1,
  ].join('|');

export function evaluatePolicy(candidates, policy) {
  const protocol = new Map();
  const violations = new Map();
  const errors = [];
  for (const entry of policy.protocol ?? []) {
    const key = siteKey(entry);
    if (protocol.has(key) || violations.has(key))
      errors.push(`duplicate protocol entry: ${key}`);
    protocol.set(key, { ...entry, matched: false });
  }
  for (const entry of policy.violations ?? []) {
    const key = siteKey(entry);
    if (protocol.has(key) || violations.has(key))
      errors.push(`duplicate violation entry: ${key}`);
    violations.set(key, { ...entry, matched: false });
  }
  const unexpected = [];
  const reviewedProtocol = [];
  const reviewedViolations = [];
  const autoProtocol = [];
  for (const candidate of candidates) {
    const key = siteKey(candidate);
    if (violations.has(key)) {
      violations.get(key).matched = true;
      reviewedViolations.push(candidate);
    } else if (protocol.has(key)) {
      protocol.get(key).matched = true;
      reviewedProtocol.push(candidate);
    } else if (candidate.autoProtocol) {
      autoProtocol.push(candidate);
    } else {
      unexpected.push(candidate);
    }
  }
  for (const [key, entry] of protocol)
    if (!entry.matched)
      errors.push(
        `protocol entry changed, moved, or removed: ${entry.file}:${entry.symbol} ${entry.kind}:${entry.operation} ${key}`,
      );
  for (const [key, entry] of violations)
    if (!entry.matched)
      errors.push(
        `violation entry changed, moved, or fixed; update the ledger: ${entry.file}:${entry.symbol} ${entry.kind}:${entry.operation} ${key}`,
      );
  for (const candidate of unexpected)
    errors.push(
      `unregistered language-marker site: ${candidate.file}:${candidate.line} ${candidate.symbol} ${candidate.kind}:${candidate.operation} ${candidate.preview}`,
    );
  return {
    ok: errors.length === 0 && unexpected.length === 0,
    errors,
    unexpected,
    reviewedProtocol,
    reviewedViolations,
    autoProtocol,
  };
}
