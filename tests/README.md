# Headless tests for the app's own page

The page is the app: `app/src/main/assets/index.html` and its `js/`. These tests
run that page in Node with a very small DOM (`dom.js`) and no browser, stubbing
only the network and the site's parsers, because those are not what is under
test.

    node tests/run.js app/src/main/assets touch   # taps: posters and episodes
    node tests/run.js app/src/main/assets         # the same page without js/touch.js
    node tests/playback.js app/src/main/assets    # the tier order and the player

The second run is the bug that shipped in anime-apk-1..2: the page answered the
remote's keydown and nothing else, so on a phone a tap on a poster was a click
no listener heard. Eighteen of the twenty-five checks fail there, and the page
stays on home with the debug line unchanged - exactly what the phone showed.

What `run.js` proves with `touch` (25 checks):

- a tap on a poster card opens that series, with the title the site gave and
  its episode grid;
- a tap on an episode card opens the player and asks it to play, for the
  episode under the finger: the third tile asks for `/episode/<slug>/3`, and a
  tile at the bottom of the grid asks for its own number after a scroll;
- the episode grid scrolls inside its own box instead of being clipped, which
  is what stopped him picking an episode past the first row;
- a tap that lands on nothing says so on the debug line rather than doing
  nothing;
- every tap writes `tap <n>: <kind> <slug>` (and `episode <slug> <number>`) to
  the debug line, and an error during activation writes the error instead;
- the overlay's retry button is tappable;
- the home rows can be scrolled vertically on a phone;
- the remote path is unchanged: Enter on the focused card still opens it.

What `playback.js` proves (19 checks), against `tests/fixtures/` built from the
site's real markup:

- the episode player's own sources on video.vid3rb.com are tried first, best
  quality first, and an empty 1080p Premium entry is dropped;
- every one of those comes before any `/download/` link, and the site player
  is the last tier - the order is fixed, never first-response-wins;
- a tier that has not reached ready is declared `exo stall` by the watchdog and
  the next tier starts;
- an `/download/` URL that answers HTML fails its tier at once instead of
  buffering forever, and the ladder still ends on the site player iframe;
- an episode page with no player address still ends on a live tier: the
  episode page itself in an iframe, never a dead end;
- a plain `/video/<uuid>` that is refused is retried once with `?speed=`.

Not covered here: the native shell (MainActivity.kt), which only a device runs.
