'use strict';

/* The tap path: a finger on a poster card must open that series, exactly as
 * Enter does on the TV. Run: node run.js <assets dir> [touch] */

var env = require('./harness.js').createEnv({
    assets: process.argv[2],
    touch: process.argv[3] === 'touch'
});

var failures = 0;
var checks = 0;

function ok(name, cond, detail) {
    checks++;
    if (cond) {
        console.log('  ok   ' + name);
    } else {
        failures++;
        console.log('  FAIL ' + name + (detail ? '  -> ' + detail : ''));
    }
}

function screenActive(env, name) {
    var node = env.$('screen-' + name);
    return node && (' ' + node.className + ' ').indexOf(' active ') !== -1;
}

console.log('home');

ok('home screen is the active screen', screenActive(env, 'home'), env.$('screen-home').className);
ok('the stub copy of the site rendered 3 poster cards',
    env.cards().length === 3, 'cards=' + env.cards().length);
ok('the debug line says what loaded',
    /home 2 rows \/ 3 items/.test(env.$('dbg').textContent), env.$('dbg').textContent);
ok('the first card is a series card for one-piece',
    /one-piece/.test(env.cards()[0].getAttribute('data-payload') || ''));

console.log('a tap on a poster');

var tapped = env.tap(env.cards()[0]);

ok('the tap reached a node inside the card',
    !!tapped && tapped !== env.cards()[0], tapped && tapped.tagName);
ok('the series screen becomes the active screen',
    screenActive(env, 'series'), 'screen=' + env.App.state.screen + ' home=' + env.$('screen-home').className);
ok('the series screen shows the title the site gave',
    env.$('series-title').textContent === 'One Piece', env.$('series-title').textContent);
ok('the episode grid is filled',
    env.$('series-rows').getElementsByClassName('ep-card').length === 2,
    'eps=' + env.$('series-rows').getElementsByClassName('ep-card').length);
ok('the debug line records the tap',
    /tap/.test(env.$('dbg').textContent) && /one-piece/.test(env.$('dbg').textContent),
    env.$('dbg').textContent);

ok('on a phone the home rows can be scrolled vertically',
    (function () { var st = env.$('home-rows').style; return st && st.overflowY === 'auto'; })(),
    JSON.stringify(env.$('home-rows').style));

ok('the last tap is remembered for the debug line',
    typeof global.__a3lastTap === 'function' && /one-piece/.test(global.__a3lastTap()), String(global.__a3lastTap && global.__a3lastTap()));

console.log('a tap on empty space');

env.App._test.loadHome(false);
env.tap(env.$('home-status'));
ok('a tap that lands on nothing says so and stays on home',
    /nothing here/.test(env.$('dbg').textContent) && screenActive(env, 'home'),
    env.$('dbg').textContent);

console.log('a tap on an episode');

env.tap(env.$('series-rows').getElementsByClassName('ep-card')[0]);
ok('the player screen becomes the active screen',
    screenActive(env, 'player'), 'screen=' + env.App.state.screen);
ok('playback was asked to start',
    env.playerCalls.indexOf('playList') !== -1, env.playerCalls.join(','));

console.log('the keyboard path still works (the TV build)');

env.App._test.loadHome(true);
env.key(13);
ok('Enter on the focused card still opens the series',
    screenActive(env, 'series'), 'screen=' + env.App.state.screen);

console.log('the overlay retry button is tappable');

env.App._test.loadHome(true);
env.net.fail = true;
env.App._test.loadHome(true);
ok('a failed load shows the overlay', (function () {
    return (' ' + env.$('overlay').className + ' ').indexOf(' active ') !== -1;
})(), env.$('overlay').className);
env.net.fail = false;
env.tap(env.$('overlay-btn'));
ok('tapping جرب مرة أخرى reloads and closes the overlay',
    (' ' + env.$('overlay').className + ' ').indexOf(' active ') === -1 &&
    env.cards().length === 3,
    'overlay=' + env.$('overlay').className + ' cards=' + env.cards().length);

console.log('');
console.log(failures + ' failed of ' + checks + ' checks');
process.exit(failures ? 1 : 0);
