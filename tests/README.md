# Headless tests for the app's own page

The page is the app: `app/src/main/assets/index.html` and its `js/`. These tests
run that page in Node with a very small DOM (`dom.js`) and no browser, stubbing
only the network and the site's parsers, because those are not what is under
test.

    node tests/run.js app/src/main/assets touch   # taps: posters and episodes
    node tests/run.js app/src/main/assets         # the same page without js/touch.js
    node tests/playback.js app/src/main/assets    # the tier order and the player
    node tests/diag.js app/src/main/assets        # the diagnostics report
    node tests/seasons.js app/src/main/assets     # seasons and the complete episode list
    node tests/search.js app/src/main/assets      # search: block, retry, site search
    node tests/origin.js app/src/main/assets      # the bridge: queue, reload, fallback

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

What `diag.js` proves (42 checks), against the same fixtures:

- the report opens with its version and the time, and closes with the run time;
- the home line carries the status, the byte count and the rows/cards the real
  parser found, and the search line its status and hit count;
- the episode and player lines name the fetches that were made, and an episode
  page with no player address reads `player: none` and still ends on the
  episode page as the site-player tier;
- `tiers: <n>` is the length of the ladder `App.tierEntries` builds - the same
  function the player uses, so a report cannot describe a different ladder
  than the one that plays - and every tier line is
  `<n> <tier> <url> -> HEAD <status> <content-type>`, numbered from 1, first
  tier a vid3rb source and last the site player;
- the ExoPlayer attempt is announced with its 8 s window and its verdict reads
  `exo: READY 1920x1080`, `exo: stall`, `exo: error <code> <reason>`, or
  `exo: no answer` when the shell said nothing;
- the request identity (UA and Referer), the app version, the build tag and the
  device are in the report, and so is the path of the written file;
- a refused home page, a page that never answers, and a run that outlives its
  budget all end with a report and a `done:` line instead of a hang;
- the تشخيص button is on the home header and the series header, and tapping it
  opens the pane and fills it with the same report.

What `seasons.js` proves (80 checks): the site's season model and the series
screen that shows it.

- A season on this site is a title of its own on its own `/titles/<slug>`, and
  the page names its siblings in the أعمال ذات صلة block. The season bar comes
  from that block, in season order, with the open season marked; Season 2, 2nd
  Season, Second Season, Season 3 Part 2, The Final Season and an Arabic
  «الموسم الثاني» are all read as seasons of one family.
- A movie, an OVA, a spin-off or another anime sharing the name is never a
  season, and a single-season title shows no bar at all.
- The episode list of one season is the complete one: every `المزيد` / `?page=`
  link is followed to the end with no page cap (eight chained pages, eight
  episodes), the grid grows while `جاري تحميل باقي الحلقات… n` counts it, and a
  page that adds nothing or a link already followed ends the walk.
- The six titles the owner named are read at the numbers their pages carried
  on 15 Dec 2026 - Naruto 220, Naruto: Shippuuden 500, One Piece 1180, Bleach
  366, Black Clover 170, Haikyuu!! 25 - each numbered 1..n, each with no episode
  behind a second link, and One Piece's full 1180 land in the grid.
- When the related block names no season, the title's base name is searched
  once (`/search?q=Gintama`) and only a title that names itself a season of the
  same series is added: season 2 and the sequel spelled `Gintama'` come in, the
  movie and an unrelated anime do not, and a title whose related block already
  named its seasons never pays for a search.
- The debug line reads `series <slug> seasons <n> (related <r>, search <s>) ·
  episodes <n>` on every open, so one photo says what the screen got.

What `origin.js` proves (41 checks): the hidden WebView at the site's own
address, which every page now travels through, against a stub of the two calls
the shell really makes (`originFetch(url, id)` and `originReload()`, answered
through `Origin.onFetch`):

- only `anime3rb.com` goes through the bridge; the video host and a bare path
  keep the native route, because a cross-origin fetch inside the bridge would
  be answered by CORS;
- a request made while the bridge is still loading waits - it is dispatched
  only after the shell says `ready` - and is never reported as blocked during
  that wait; if the bridge never becomes ready the request is handed back and
  the native path answers;
- requests go out one at a time, each answer reaches its own request, and a
  late answer for a request already given up on changes nothing;
- a 403 reloads the bridge once, writes `challenge solving`, and asks for the
  same page again; three reloads is the run's limit, and a page still refused
  after its reload comes back as a refusal instead of hanging the screen;
- on the app's own network layer a bridged page reports `fetch via bridge 200
  <size>`, a native answer reports `fallback native <status>`, and a page the
  bridge keeps refusing is retried twice as blocked, exactly as before.

Not covered here: the native shell (MainActivity.kt), which only a device runs:
the second WebView itself, the probe that declares the bridge ready, the
reload, and the cookie header on the media request.
