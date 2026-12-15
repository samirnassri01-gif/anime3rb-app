# Headless tests for the app's own page

The page is the app: `app/src/main/assets/index.html` and its `js/`. These tests
run that page in Node with a very small DOM (`dom.js`) and no browser, stubbing
only the network and the site's parsers, because those are not what is under
test.

    node tests/run.js app/src/main/assets touch   # the Android build, with touch
    node tests/run.js app/src/main/assets         # the same page without js/touch.js

The second run is the bug that shipped in anime-apk-1..2: the page answered the
remote's keydown and nothing else, so on a phone a tap on a poster was a click
no listener heard. Ten of the seventeen checks fail there, and the page stays on home
with the debug line unchanged - exactly what the phone showed.

What the suite proves with `touch`:

- a tap on a poster card opens that series, with the title the site gave and
  its episode grid;
- a tap on an episode card opens the player and asks it to play;
- a tap that lands on nothing says so on the debug line rather than doing
  nothing;
- every tap writes `tap <n>: <kind> <slug>` to the debug line, and an error
  during activation writes the error instead;
- the overlay's retry button is tappable;
- the home rows can be scrolled vertically on a phone;
- the remote path is unchanged: Enter on the focused card still opens it.

Not covered here: the native shell (MainActivity.kt), which only a device runs.
