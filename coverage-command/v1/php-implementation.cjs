// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const functions = new Set(['function', 'method', 'closure', 'arrowfunc']);
const syntax = new Set(['raw', 'parenthesizedExpression', 'isDoubleQuote', 'shortForm', 'attrGroups']);

function parse(source, file) {
    // Keep source archive users independent of the architecture dependencies.
    // Parse mixed templates and generated source as data, never with a PHP runtime.
    const Engine = require('php-parser');
    const parser = new Engine({parser: {version: '8.5'}});
    try {
        return /<\?(?:php|=)/i.test(source) ? parser.parseCode(source) : parser.parseEval(source);
    } catch (error) {
        // A generator can contain unrelated syntax around a PHP fragment.
        // A PHP source file itself must be inspectable.
        if (!(error instanceof SyntaxError) || /\.(?:php|phtml)$/i.test(file)) throw error;
    }
}

function walk(node, visit, parent) {
    if (!node?.kind) return;
    visit(node, parent);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(item => walk(item, visit, node));
        else if (value?.kind) walk(value, visit, node);
    }
}

function body(node) {
    if (node?.kind === 'block') {
        const [first, second, more] = node.children;
        if (!second) return body(first);
        const assignment = first.expression;
        if (!more && assignment?.kind === 'assign' && assignment.operator === '=' &&
            assignment.left.kind === 'variable' && second.kind === 'return' && second.expr?.kind === 'variable' &&
            assignment.left.name === second.expr.name) return assignment.right;
    }
    if (node?.kind === 'return') return node.expr;
    if (node?.kind === 'expressionstatement') return node.expression;
    return node;
}

function normalize(node, variables = new Map()) {
    if (Array.isArray(node)) return node.map(child => normalize(child, variables));
    if (!node?.kind) return node;
    if (node.kind === 'variable' && typeof node.name === 'string') {
        if (/^(?:this|GLOBALS|_[A-Z]+)$/.test(node.name)) return ['global', node.name];
        if (!variables.has(node.name)) variables.set(node.name, variables.size);
        return ['variable', variables.get(node.name)];
    }
    if (functions.has(node.kind)) return ['function', normalize(body(node.body), variables)];
    if (node.kind === 'name') return ['name', node.name.replace(/^\\/, '')];
    if (node.kind === 'block' && node.children.length === 1) return normalize(node.children[0], variables);
    return Object.entries(node).filter(([key]) => !syntax.has(key))
        .map(([key, value]) => [key, normalize(value, variables)]);
}

// Matching a literal pattern is a rule in its own right. Recognize it in
// negated guards, too. Equivalent PCRE delimiters and the order of plain
// character ranges don't change the matched set.
function matcher(node) {
    if (node.kind !== 'call' || node.what.kind !== 'name' || !/^\\?preg_match$/i.test(node.what.name)) return;
    const pattern = node.arguments[0];
    if (pattern?.kind !== 'string') return;
    const text = pattern.value;
    const end = text.lastIndexOf(text[0]);
    if (end <= 0) return text;
    const source = text.slice(1, end).replace(/\[(?:[a-zA-Z0-9]-[a-zA-Z0-9])+\]/g,
        ranges => '[' + ranges.slice(1, -1).match(/.../g).sort().join('') + ']');
    return JSON.stringify([source, text.slice(end + 1)]);
}

// Primitive reads, property projections, configuration and simple forwarding
// calls aren't implementations. Keep nested operations and control flow.
function logic(node, standalone = false) {
    if (!node?.kind) return false;
    switch (node.kind) {
        case 'variable': case 'string': case 'number': case 'boolean': case 'nullkeyword':
        case 'name': case 'identifier': case 'classconstant': case 'noop':
        case 'selfreference': case 'parentreference': case 'staticreference': return false;
        case 'array': return node.items.some(item => logic(item?.value) || logic(item?.key));
        case 'offsetlookup': case 'propertylookup': case 'staticlookup': case 'nullsafepropertylookup':
            return node.what.kind === 'call' || logic(node.what) || logic(node.offset);
        case 'namedargument': return logic(node.value);
        case 'call':
            // Two helpers choosing the same literal algorithm can implement
            // the same operation. An isolated use of that primitive in an
            // unrelated procedure or map callback isn't another such helper.
            return matcher(node) !== undefined || logic(node.what) ||
                node.arguments.some(arg => arg.kind === 'call' || logic(arg)) ||
                (standalone && node.what.kind === 'name' && /^\\?\w+$/.test(node.what.name) &&
                    node.arguments.some(arg => arg.kind === 'variable') &&
                    node.arguments.some(arg => ['string', 'number'].includes(arg.kind)));
        default: return true;
    }
}

function php(source, result, file, generated = false) {
    if (!/<\?(?:php|=)|\b(?:function\s*\w*|fn)\s*\([^)]*\$\w/i.test(source)) return;
    const tree = parse(source, file);
    if (!tree) {
        for (const match of source.matchAll(/<<-?\s*['"]?(\w+)['"]?\s*\n([^]*?)^\s*\1\s*$/gm)) php(match[2], result);
        return;
    }
    walk(tree, (node, parent) => {
        if (!generated && (node.kind === 'string' || node.kind === 'nowdoc')) {
            php(node.value, result, '', true);
        }
        const pattern = matcher(node);
        if (pattern !== undefined) result.add('fragment php-pattern ' + pattern);
        if (functions.has(node.kind)) {
            const value = body(node.body);
            if (!logic(value, parent?.kind !== 'call')) return;
            // A callback such as x > 0 matches a named helper, but two
            // snippets inside unrelated callbacks do not establish ownership.
            const role = parent?.kind === 'call' && value.kind !== 'block' ? 'fragment ' : 'expression ';
            result.add(role + 'php ' + JSON.stringify(normalize(value)));
            if (value.kind !== 'block') walk(value, candidate => {
                const predicate = matcher(candidate);
                if (predicate !== undefined) result.add('expression php-pattern ' + predicate);
            });
        } else if (node.kind === 'if' && body(node.body)?.kind === 'throw') {
            result.add('fragment php ' + JSON.stringify(normalize(node)));
        } else if (node.kind === 'return' && logic(node.expr)) {
            result.add('fragment php ' + JSON.stringify(normalize(node.expr)));
        }
    });
}

function phpDelegationOnly(source) {
    if (!/^\s*<\?php\b/i.test(source)) return false;
    const tree = parse(source);
    if (!tree) return false;
    function forwarding(node) {
        if (node.kind === 'usegroup' || node.kind === 'noop') return true;
        if (node.kind === 'namespace' || node.kind === 'declare') return node.children.every(forwarding);
        if (node.kind === 'function') return !logic(body(node.body), true);
        const value = body(node);
        return value?.kind === 'include' || (value?.kind === 'call' && !logic(value));
    }
    return !tree.errors.length && tree.children.every(forwarding);
}

module.exports = {php, phpDelegationOnly};
