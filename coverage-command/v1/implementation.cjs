// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod']);
const {php} = require('./php-implementation.cjs');
const metadata = new Set(['loc', 'extra', 'start', 'end', 'comments', 'leadingComments', 'trailingComments',
    'innerComments', 'typeAnnotation', 'returnType', 'typeParameters', 'shorthand', 'directives']);

function walk(node, visit, parent) {
    if (!node?.type) return;
    visit(node, parent);
    for (const [key, child] of Object.entries(node)) {
        if (metadata.has(key)) continue;
        if (Array.isArray(child)) {
            for (const item of child) walk(item, visit, node);
        } else if (child?.type) walk(child, visit, node);
    }
}

// Parameters and locals may be renamed. Preserve API names, field names,
// operators and literal values, including the static parts of templates.
function bindingNames(fn) {
    const bindings = new Map();
    function bind(pattern) {
        if (!pattern) return;
        if (pattern.type === 'Identifier' && !bindings.has(pattern.name)) bindings.set(pattern.name, bindings.size);
        if (pattern.type === 'AssignmentPattern') bind(pattern.left);
        if (pattern.type === 'RestElement') bind(pattern.argument);
        if (pattern.type === 'ArrayPattern') pattern.elements.forEach(bind);
        if (pattern.type === 'ObjectPattern') pattern.properties.forEach(item => bind(item.value ?? item.argument));
    }
    walk(fn, node => {
        if (functions.has(node.type)) {
            if (node !== fn) bind(node.id);
            node.params.forEach(bind);
        }
        if (node.type === 'VariableDeclarator') bind(node.id);
        if (node.type === 'CatchClause') bind(node.param);
    });
    return bindings;
}

function normalize(node, names) {
    if (Array.isArray(node)) return node.map(child => normalize(child, names));
    if (!node || typeof node !== 'object') return node;
    if (node.type === 'Identifier') return names.has(node.name) ? ['local', names.get(node.name)] : ['name', node.name];
    if (node.type === 'MemberExpression' && node.object.type === 'CallExpression' &&
        node.object.callee.type === 'MemberExpression' && node.object.callee.object.type === 'Identifier' &&
        !names.has(node.object.callee.object.name) && !node.object.callee.computed) {
        // A chain can begin with either a qualified or imported factory call.
        node = {...node, object: {...node.object, callee: node.object.callee.property}};
    }
    if (node.type === 'BlockStatement') {
        const statements = node.body.filter(item => item.type !== 'EmptyStatement');
        return statements.length === 1 ? normalize(statements[0], names) : normalize(statements, names);
    }
    if (functions.has(node.type)) return ['fn', normalize(node.params, names), body(node, names)];
    const entries = [];
    for (const [key, value] of Object.entries(node)) {
        if (metadata.has(key) || key === 'kind' && node.type === 'VariableDeclaration') continue;
        const field = !node.computed && (key === 'property' || key === 'key') && value?.type === 'Identifier';
        entries.push(field ? value.name : normalize(value, names));
    }
    return entries;
}

function body(fn, names) {
    let source = fn.body;
    if (source.type === 'BlockStatement') {
        const [first, second, more] = source.body;
        if (first?.type === 'ReturnStatement' && !second) source = first.argument;
        if (first?.type === 'VariableDeclaration' && first.declarations.length === 1 &&
            second?.type === 'ReturnStatement' && !more && second.argument?.type === 'Identifier' &&
            first.declarations[0].id.name === second.argument.name) source = first.declarations[0].init;
    }
    return normalize(source, names);
}

// Buffer coercion in JSON.parse and readFileSync's UTF-8 argument implement
// the same read. Compare helpers that accept a path (or a path component).
// Reading a fixed settings file or decoding a protocol message isn't one.
function jsonFileReader(fn, readNames) {
    let value = fn.body;
    let temporary;
    if (value.type === 'BlockStatement') {
        const [first, second, more] = value.body;
        if (more || (second ?? first)?.type !== 'ReturnStatement') return false;
        if (second && first.type === 'VariableDeclaration' && first.declarations.length === 1)
            temporary = first.declarations[0];
        value = (second ?? first).argument;
        if (temporary && value?.type === 'Identifier' && value.name === temporary.id.name) value = temporary.init;
    }
    if (value?.type !== 'CallExpression' || value.callee.object?.name !== 'JSON' ||
        value.callee.property?.name !== 'parse' || value.arguments.length !== 1) return false;
    let [input] = value.arguments;
    if (temporary && input.type === 'Identifier' && input.name === temporary.id.name) input = temporary.init;
    if (!input) return false;
    if (input.type === 'CallExpression' && input.callee.property?.name === 'toString' &&
        utf8(input.arguments[0])) input = input.callee.object;
    if (input.type !== 'CallExpression' ||
        !(readNames.has(input.callee.name) || input.callee.property?.name === 'readFileSync') ||
        !utf8(input.arguments[1])) return false;
    const names = new Set(fn.params.map(arg => arg.name).filter(Boolean));
    let parameter = false;
    walk(input.arguments[0], node => {
        if (node.type === 'Identifier' && names.has(node.name)) parameter = true;
    });
    return parameter;
}

function utf8(encoding) {
    if (encoding?.type === 'ObjectExpression' && encoding.properties.length === 1 &&
        encoding.properties[0].key?.name === 'encoding') encoding = encoding.properties[0].value;
    return !encoding || encoding.type === 'StringLiteral' && /^utf-?8$/i.test(encoding.value);
}

// Forwarding a value to an API or returning
// declarative configuration doesn't express a rule. Inspect the arguments
// too, e.g. a Boolean() call can enclose a substantial predicate.
function logic(node) {
    if (!node) return false;
    switch (node.type) {
        case 'BlockStatement':
            return node.body.length > 1 || logic(node.body[0]);
        case 'ReturnStatement':
        case 'AwaitExpression':
        case 'SpreadElement':
            return logic(node.argument);
        case 'ExpressionStatement':
            return logic(node.expression);
        case 'CallExpression':
        case 'OptionalCallExpression':
            return ['ArrayExpression', 'StringLiteral', 'ObjectExpression'].includes(node.callee.object?.type) ||
                logic(node.callee) || node.arguments.some(arg => logic(arg) ||
                    // Distinguish a helper transforming a call's result from
                    // forwarding simple API arguments between namespaces.
                    arg.type === 'CallExpression' && (node.callee.type === 'Identifier' ||
                        arg.callee.type === 'Identifier' || arg.arguments.some(input => input.type === 'CallExpression')));
        case 'MemberExpression':
        case 'OptionalMemberExpression':
            return (node.object.type === 'CallExpression' && node.object.callee.name !== 'require') ||
                logic(node.object) || node.computed && logic(node.property);
        case 'ObjectExpression':
            return node.properties.length > 1 && node.properties.some(prop => prop.type === 'SpreadElement') ||
                node.properties.some(prop => prop.computed || prop.value?.type === 'CallExpression' || logic(prop.value ?? prop.argument));
        case 'ArrayExpression':
            return node.elements.some(logic);
        case 'TemplateLiteral':
            return node.expressions.length > 0;
        case 'Identifier':
        case 'ThisExpression':
        case 'StringLiteral':
        case 'NumericLiteral':
        case 'BooleanLiteral':
        case 'NullLiteral':
            return false;
        default:
            return true;
    }
}

function implementsRule(fn) {
    if (logic(fn.body)) return true;
    // A method acting on input can implement a complete predicate, even
    // when the only policy is the argument to the method.
    let call = fn.body;
    if (call.type === 'BlockStatement') call = call.body[0]?.argument;
    return ['CallExpression', 'OptionalCallExpression'].includes(call?.type) &&
        fn.params.some(param => param.type === 'Identifier' && param.name === call.callee.object?.name) &&
        call.arguments.some(arg => arg.type.endsWith('Literal'));
}

function parseJavaScript(source) {
    // Bootstrap and fixture APIs also work with the verified source archive
    // alone. The architecture check requires the locked parser installation.
    const {parse} = require('@babel/parser');
    try {
        return parse(source, {sourceType: 'unambiguous', plugins: ['jsx', 'typescript'], errorRecovery: true,
            allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, attachComment: false});
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
    }
}

// Read balanced declarations embedded in other source languages, including
// the bodies of script tags and heredocs. Disjoint slices bound parser work.
function* embedded(source) {
    const tokens = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\*[^]*?\*\/|\/\/[^\n]*|\bfunction\s*[\w$]*\s*\(|[{}]/g;
    let start, depth = 0;
    let match;
    while ((match = tokens.exec(source))) {
        const token = match[0];
        if (start === undefined) {
            if (token.startsWith('function')) start = tokens.lastIndex - token.length;
        } else if (token === '{') {
            depth++;
        } else if (token === '}' && --depth === 0) {
            yield source.slice(start, tokens.lastIndex);
            start = undefined;
        }
    }
}

function javascript(source, result, generated = false) {
    const tree = parseJavaScript(source);
    if (!tree) {
        if (!generated) for (const fragment of embedded(source)) {
            javascript(fragment, result, true);
            php(fragment, result);
        }
        return;
    }
    const readNames = new Set(['readFileSync']);
    walk(tree.program, (node, parent) => {
        if (node.type === 'ImportSpecifier' && node.imported.name === 'readFileSync') readNames.add(node.local.name);
        if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern') {
            for (const prop of node.id.properties)
                if (prop.key?.name === 'readFileSync' && prop.value.name) readNames.add(prop.value.name);
        }
        if (functions.has(node.type) && jsonFileReader(node, readNames)) result.add('expression JSON file reader');
        if (functions.has(node.type) && implementsRule(node)) {
            const names = bindingNames(node);
            const inline = !node.id && ['CallExpression', 'OptionalCallExpression'].includes(parent?.type);
            result.add((inline ? 'fragment ' : 'expression ') + JSON.stringify(body(node, names)));
            // A standalone guard or expression can be inlined in a larger
            // body without creating a new function boundary.
            if (node.body.type === 'BlockStatement' && node.body.body.length > 1) {
                for (const statement of node.body.body) {
                    const value = statement.type === 'ReturnStatement' ? statement.argument : statement;
                    if (!logic(value)) continue;
                    // Constructing and populating a return object is a complete
                    // transformation even when both functions do other work.
                    const kind = value.type === 'ObjectExpression' ? 'expression ' : 'fragment ';
                    result.add(kind + JSON.stringify(normalize(value, names)));
                }
            }
        }
        if (!generated && (node.type === 'StringLiteral' || node.type === 'TemplateElement')) {
            const fragment = node.value.cooked ?? node.value.raw ?? node.value;
            if (/\bfunction\b|=>/.test(fragment)) javascript(fragment, result, true);
            php(node.value.raw ?? fragment, result);
        }
    });
}

// The same export or thin adapter can legitimately be the entire file.
function delegationOnly(source) {
    const tree = parseJavaScript(source);
    function binding(node) {
        return functions.has(node?.type) ? !implementsRule(node) : !logic(node);
    }
    function declaration(node) {
        switch (node.type) {
            case 'ImportDeclaration':
                return true;
            case 'ExportNamedDeclaration':
            case 'ExportDefaultDeclaration':
                return !node.declaration || declaration(node.declaration);
            case 'VariableDeclaration':
                return node.declarations.every(item => binding(item.init));
            case 'ExpressionStatement': {
                const {expression} = node;
                return expression.type === 'AssignmentExpression' && expression.operator === '=' &&
                    /^(?:module\.exports|exports\.)/.test(source.slice(expression.start)) && binding(expression.right);
            }
            default:
                return binding(node);
        }
    }
    return tree?.program.body.every(declaration);
}

// Compare adjacent external commands. Shell directives, control structures
// and variable declarations in embedded scripts are not build commands.
function commandPairs(source, result) {
    const syntax = /^(?:if|elif|then|else|while|for|do|done|case|esac|in|fi|return|exit|source|\.|cd|exec|set|unset|export|local|declare|trap|shift|read|break|continue|const|let|var|import)\s/;
    let previous;
    for (const step of source.replace(/\\\r?\n/g, ' ').split(/\n|&&|;\s/)) {
        const command = step.trim().replace(/^RUN\s+/, '').replace(/\s+/g, ' ');
        if (!command || command.startsWith('#')) continue;
        if (!/^[\w./-]+ /.test(command) || syntax.test(command) || /\s['"]$/.test(command)) {
            previous = undefined;
            continue;
        }
        if (previous) result.add('steps ' + previous + ' && ' + command);
        previous = command;
    }
}

// Shell blocks use balanced, standalone braces. Quoted tokens, parameter
// expansions and continuations must not terminate a procedure.
function shell(source, file, result) {
    if (/\.(?:ba)?sh$/.test(file) || /^#!.*sh|^\s*RUN\s|^\w+\s*\(\s*\)\s*\{/m.test(source)) commandPairs(source, result);
    const header = /(?:^|[\s;])(?:function\s+([\w-]+)\s*(?:\(\s*\))?|([\w-]+)\s*\(\s*\))\s*\{/gm;
    const tokens = /"(?:\\.|[^"\\])*"|'[^']*'|(?:^|[\t ])#[^\n]*|\$\{[\w-]+\}|[\w-]+|[^\s]|\n/gm;
    source = source.replace(/\\\r?\n/g, ' ');
    let match;
    while ((match = header.exec(source))) {
        const words = [], names = new Map();
        let depth = 1, local = false, token;
        tokens.lastIndex = header.lastIndex;
        while ((token = tokens.exec(source))) {
            const word = token[0];
            if (word.trimStart().startsWith('#')) continue;
            if (word === '\n' || word === ';') {
                local = false;
                if (words.length && words.at(-1) !== ';') words.push(';');
                continue;
            }
            if (word === '}' && words.at(-1) === ';' && --depth === 0) break;
            if (word === '{' && /\s/.test(source[tokens.lastIndex]) && source[token.index - 1] !== '$') depth++;
            if (local && /^\w+$/.test(word) && !names.has(word)) names.set(word, names.size);
            if (word === 'local') local = true;
            if (word === '=') local = false;
            words.push(word);
        }
        if (!token) break;
        header.lastIndex = tokens.lastIndex;
        // A no-argument JavaScript declaration can also parse as shell.
        if (match[1] && delegationOnly(source.slice(match.index, tokens.lastIndex))) continue;
        if (words.at(-1) === ';') words.pop();
        if (!words.some(word => [';', '[', '=', '|', '&', 'if', 'case', 'return', 'exit', 'printf'].includes(word))) continue;
        const key = words.map(word => word.replace(/\w+/g, name => names.has(name) ? '@' + names.get(name) : name));
        result.add('shell ' + key.join(' '));
    }
}

module.exports = {javascript, shell, delegationOnly};
