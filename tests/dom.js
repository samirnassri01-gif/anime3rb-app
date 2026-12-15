'use strict';

/* A very small DOM: enough of the browser surface that app.js and touch.js
 * use, and nothing more. Text nodes, attribute selectors, className, bubbling
 * events so a click on a poster reaches a listener on document. */

var VOID = { area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, source: 1, track: 1, wbr: 1 };

function TextNode(text) {
    this.nodeType = 3;
    this.data = String(text);
    this.parentNode = null;
    this.children = [];
}

function El(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.className = '';
    this.id = '';
    this.style = {};
    this.listeners = {};
    this._text = null;
}

El.prototype.appendChild = function (node) {
    node.parentNode = this;
    this.children.push(node);
    this._text = null;
    return node;
};

El.prototype.removeChild = function (node) {
    var i = this.children.indexOf(node);
    if (i !== -1) { this.children.splice(i, 1); node.parentNode = null; }
    return node;
};

El.prototype.insertBefore = function (node, before) {
    var i = before ? this.children.indexOf(before) : -1;
    node.parentNode = this;
    if (i === -1) { this.children.push(node); } else { this.children.splice(i, 0, node); }
    this._text = null;
    return node;
};

Object.defineProperty(El.prototype, 'firstChild', {
    get: function () { return this._text !== null ? null : (this.children[0] || null); }
});

Object.defineProperty(El.prototype, 'textContent', {
    get: function () {
        if (this._text !== null) { return this._text; }
        var out = '';
        for (var i = 0; i < this.children.length; i++) {
            var c = this.children[i];
            out += c.nodeType === 3 ? c.data : c.textContent;
        }
        return out;
    },
    set: function (value) {
        this.children = [];
        this._text = value === undefined || value === null ? '' : String(value);
    }
});

El.prototype.setAttribute = function (name, value) {
    var v = value === undefined || value === null ? '' : String(value);
    this.attributes[name] = v;
    if (name === 'class') { this.className = v; }
    if (name === 'id') { this.id = v; }
};

El.prototype.getAttribute = function (name) {
    if (name === 'class') { return this.className; }
    if (name === 'id') { return this.id; }
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
};

El.prototype.hasAttribute = function (name) {
    return this.getAttribute(name) !== null;
};

El.prototype.matches = function (selector) {
    return matchesCompound(this, splitSelector(selector));
};

El.prototype.closest = function (selector) {
    var parts = splitSelector(selector);
    var node = this;
    while (node && node.nodeType === 1) {
        if (matchesCompound(node, parts)) { return node; }
        node = node.parentNode;
    }
    return null;
};

El.prototype.querySelectorAll = function (selector) {
    var parts = splitSelector(selector);
    var out = [];
    walk(this, function (node) {
        if (matchesCompound(node, parts)) { out.push(node); }
    });
    return out;
};

El.prototype.querySelector = function (selector) {
    var list = this.querySelectorAll(selector);
    return list.length ? list[0] : null;
};

El.prototype.getElementsByClassName = function (cls) {
    var out = [];
    walk(this, function (node) {
        if (hasClass(node, cls)) { out.push(node); }
    });
    return out;
};

El.prototype.getElementsByTagName = function (tag) {
    var want = String(tag).toUpperCase();
    var out = [];
    walk(this, function (node) {
        if (node.tagName === want) { out.push(node); }
    });
    return out;
};

El.prototype.addEventListener = function (type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
};

El.prototype.removeEventListener = function (type, fn) {
    var list = this.listeners[type] || [];
    var i = list.indexOf(fn);
    if (i !== -1) { list.splice(i, 1); }
};

El.prototype.dispatchEvent = function (event) {
    if (!event.target) { event.target = this; }
    event.bubbles = event.bubbles !== false;
    var node = this;
    while (node) {
        event.currentTarget = node;
        var list = (node.listeners && node.listeners[event.type]) || [];
        for (var i = 0; i < list.length; i++) { list[i].call(node, event); }
        if (!event.bubbles) { break; }
        node = node.parentNode;
    }
    return !event.defaultPrevented;
};

El.prototype.scrollIntoView = function () {};

El.prototype.focus = function () {};
El.prototype.blur = function () {};

/* ---------- selector bits ---------- */

function hasClass(el, cls) {
    if (el.nodeType !== 1) { return false; }
    return (' ' + (el.className || '') + ' ').indexOf(' ' + cls + ' ') !== -1;
}

function splitSelector(selector) {
    return String(selector).trim().split(/\s+/).filter(Boolean);
}

function matchSimple(el, part) {
    if (!el || el.nodeType !== 1) { return false; }
    var m = /^([a-zA-Z][\w-]*)?(#[\w-]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/.exec(part);
    if (!m) { return false; }
    if (m[1] && el.tagName !== m[1].toUpperCase()) { return false; }
    if (m[2] && el.id !== m[2].slice(1)) { return false; }
    if (m[3]) {
        var classes = m[3].split('.').filter(Boolean);
        for (var i = 0; i < classes.length; i++) {
            if (!hasClass(el, classes[i])) { return false; }
        }
    }
    if (m[4]) {
        var attrs = m[4].match(/\[[^\]]+\]/g) || [];
        for (var j = 0; j < attrs.length; j++) {
            var body = attrs[j].slice(1, -1);
            var eq = body.indexOf('=');
            if (eq === -1) {
                if (!el.hasAttribute(body)) { return false; }
            } else {
                var name = body.slice(0, eq);
                var value = body.slice(eq + 1).replace(/^["']|["']$/g, '');
                if (el.getAttribute(name) !== value) { return false; }
            }
        }
    }
    return true;
}

function matchesCompound(el, parts) {
    if (!parts.length) { return false; }
    if (!matchSimple(el, parts[parts.length - 1])) { return false; }
    var idx = parts.length - 2;
    var node = el.parentNode;
    while (idx >= 0 && node && node.nodeType === 1) {
        if (matchSimple(node, parts[idx])) { idx--; }
        node = node.parentNode;
    }
    return idx < 0;
}

function walk(node, fn) {
    for (var i = 0; i < node.children.length; i++) {
        var child = node.children[i];
        if (child.nodeType === 1) {
            fn(child);
            walk(child, fn);
        }
    }
}

/* ---------- document ---------- */

function Document() {
    this.nodeType = 9;
    this.children = [];
    this.listeners = {};
    this.readyState = 'complete';
    this.title = '';
}
Document.prototype = Object.create(El.prototype);
Document.prototype.constructor = Document;

Document.prototype.createElement = function (tag) { return new El(tag); };
Document.prototype.createTextNode = function (text) { return new TextNode(text); };

Document.prototype.getElementById = function (id) {
    var found = null;
    walk(this, function (node) {
        if (!found && node.id === id) { found = node; }
    });
    return found;
};

Document.prototype.getElementsByClassName = El.prototype.getElementsByClassName;
Document.prototype.querySelectorAll = El.prototype.querySelectorAll;

/* ---------- html ---------- */

function parseHtml(source) {
    var doc = new Document();
    var root = new El('html');
    doc.appendChild(root);
    var stack = [root];
    var re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*"[^"]*"|\s*=\s*'[^']*'|\s*=\s*[^\s"'>]+)?)*)\s*\/?>|[^<]+/g;
    var m;
    while ((m = re.exec(source)) !== null) {
        var token = m[0];
        var parent = stack[stack.length - 1];
        if (token.slice(0, 4) === '<!--') { continue; }
        if (m[1]) {
            var closeTag = m[1].toUpperCase();
            for (var i = stack.length - 1; i > 0; i--) {
                if (stack[i].tagName === closeTag) { stack.length = i; break; }
            }
            continue;
        }
        if (m[2]) {
            var node = new El(m[2]);
            var attrText = m[3] || '';
            var attrRe = /([^\s=>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
            var a;
            while ((a = attrRe.exec(attrText)) !== null) {
                var value = a[2] === undefined ? '' : a[2].replace(/^["']|["']$/g, '');
                node.setAttribute(a[1], value);
            }
            parent.appendChild(node);
            if (!VOID[m[2].toLowerCase()] && !/\/\s*>$/.test(token)) { stack.push(node); }
            continue;
        }
        var text = token.trim();
        if (text) { parent.appendChild(new TextNode(text)); }
    }
    return doc;
}

module.exports = { parse: parseHtml, El: El, TextNode: TextNode, Document: Document };
