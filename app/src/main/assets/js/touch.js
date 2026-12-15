/* touch.js - a phone has no D-pad.
 *
 * The page was written for a Samsung remote: the arrows move a focus ring and
 * Enter activates whatever the ring is on, through __a3key. A finger never
 * sends a key, so a tap on a poster was a click no listener heard: the cards
 * drew, the ring sat on the first one, and nothing else happened.
 *
 * Here a tap becomes exactly what Enter does on the element under the finger:
 * the ring moves to it, then the page's own activation runs - the same
 * activate() the remote uses, so the routes are one path, not two.
 *
 * Only the Android shell loads this file. The Tizen build does not, so the TV
 * keeps its remote as it was. */

(function (global) {
    'use strict';

    var doc = global.document;
    if (!doc || !doc.addEventListener) { return; }

    var TAPPABLE = '[data-action],[data-payload]';
    var taps = 0;
    var last = '';

    /* ---------- the debug line ---------- */

    function writeLine(text, isError) {
        var node = doc.getElementById('dbg');
        if (node) {
            node.textContent = text || '';
            node.className = isError ? 'dbg err' : 'dbg';
        }
        if (typeof AndroidPlayer !== 'undefined' && AndroidPlayer && AndroidPlayer.debug) {
            try { AndroidPlayer.debug(text || ''); } catch (e) { /* no shell */ }
        }
    }

    /* ---------- what the finger landed on ---------- */

    function closestTappable(node) {
        while (node && node.nodeType === 1) {
            if (node.hasAttribute('data-action') || node.hasAttribute('data-payload')) { return node; }
            node = node.parentNode;
        }
        return null;
    }

    /* The debug line names exactly what was tapped, so a photo of the screen
     * says which episode was asked for: 'tap 3: episode one-piece 12'. */
    function nameOf(node) {
        var payload = node.getAttribute('data-payload');
        if (payload) {
            try {
                var p = JSON.parse(payload);
                if (p.kind === 'episode') {
                    return 'episode ' + (p.slug || '') + ' ' + (p.num === undefined || p.num === null ? '?' : p.num);
                }
                if (p.kind === 'series') { return 'series ' + (p.slug || p.url || p.title || ''); }
                return (p.kind || 'card') + ' ' + (p.slug || p.url || p.title || '');
            } catch (e) {
                return 'card (bad payload)';
            }
        }
        var action = node.getAttribute('data-action');
        if (action === 'key') { return 'key ' + node.getAttribute('data-key'); }
        return 'action ' + action;
    }

    /* ---------- moving the ring, then activating ---------- */

    function placeRing(app, node) {
        var screen = app.state && app.state.screen;
        var rows = [];
        var r = 0;
        var c = 0;
        var found = false;

        if (screen === 'home' && app._test && app._test.buildHomeFocusRows) {
            rows = app._test.buildHomeFocusRows();
            for (var i = 0; i < rows.length && !found; i++) {
                var at = rows[i].indexOf(node);
                if (at !== -1) { r = i; c = at; found = true; }
            }
        }
        if (!found) {
            /* every other screen: its tappable things in the order they sit,
             * as one row, which is all activate() needs */
            var host = doc.getElementById('screen-' + screen);
            var nodes = host ? host.querySelectorAll(TAPPABLE) : [];
            var list = [];
            for (var k = 0; k < nodes.length; k++) { list.push(nodes[k]); }
            var index = list.indexOf(node);
            if (index === -1) { list = [node]; index = 0; }
            rows = [list];
            r = 0;
            c = index;
        }

        if (app.focus.el && app.focus.el !== node) {
            app.focus.el.className = app.focus.el.className.replace(/\s*focused/g, '');
        }
        app.focus.rows = rows;
        app.focus.r = r;
        app.focus.c = c;
        app.focus.el = node;
        node.className = (node.className + ' focused').replace(/\s+/g, ' ').replace(/^\s+/, '');
    }

    function onTap(event) {
        var node = closestTappable(event && event.target);
        taps++;
        if (!node) {
            last = 'miss ' + taps;
            writeLine('tap ' + taps + ': nothing here', false);
            return;
        }
        var name = nameOf(node);
        last = name;

        var app = global.App;
        if (!app || !app._test || !app._test.activate) {
            writeLine('tap ' + taps + ': ' + name + ' - no app', true);
            return;
        }

        try {
            placeRing(app, node);
            app._test.activate();
        } catch (e) {
            writeLine('tap ' + taps + ': ' + name + ' - ' + ((e && e.message) || e), true);
            return;
        }
        /* written after the activation, so the line that stays on screen when
         * nothing opened is the one that names what was tapped */
        writeLine('tap ' + taps + ': ' + name, false);
    }

    /* ---------- a phone screen scrolls what it cannot fit ---------- */

    /* A phone screen scrolls the rows and the episode grid it cannot fit.
     * The grid is the one that bit him: a series with 100+ episodes is taller
     * than the screen, and a tile outside a clipped box cannot be tapped. */
    function allowRowScroll() {
        var ids = ['home-rows', 'series-rows'];
        for (var i = 0; i < ids.length; i++) {
            var rows = doc.getElementById(ids[i]);
            if (!rows || !rows.style) { continue; }
            try {
                rows.style.overflowY = 'auto';
                rows.style.webkitOverflowScrolling = 'touch';
            } catch (e) { /* an engine without inline styles */ }
        }
        try {
            var strips = doc.querySelectorAll('#series-rows .strip');
            for (var k = 0; k < strips.length; k++) {
                strips[k].style.overflowY = 'visible';
                strips[k].style.overflowX = 'hidden';
            }
        } catch (e2) { /* older engine */ }
    }

    function touchCapable() {
        try {
            return ('ontouchstart' in global) || (global.navigator && global.navigator.maxTouchPoints > 0);
        } catch (e) {
            return false;
        }
    }

    function install() {
        if (touchCapable()) { allowRowScroll(); }
        /* one listener on document: every card, episode, button and key is
         * covered without touching how any of them is built */
        doc.addEventListener('click', onTap, false);
    }

    global.__a3lastTap = function () { return last; };

    if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', install, false);
    } else {
        install();
    }
}(typeof window !== 'undefined' ? window : this));
