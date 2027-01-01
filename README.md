# Just Shots

Pictures of a web page, or a list of pages, at phone, tablet and desktop sizes, light and dark, and before and after.

Built with kit 1.9.0, the PonderDev kit.

<!-- app:begin (app part) -->
## The window

Type or paste web addresses (one on each line), or drop pages from your computer (`.html` and `.svg` files, a site folder
that has an `index.html`, or a text file with one address on each line), or choose them. Then:

Two panes. On the left, the page or pages (one row, with Change, and one quiet line saying what was fetched
and from where, or that nothing was), the choices in tabs (Sizes, Look, Part, Compare, Page, Save) so none sits under a
scroll, and at the foot the one main button, always in view. While a run works and once it is done the run has
the first tab, open, and its card stands where a panel would; opening Sizes, Look, Compare or Save puts the
card away, and the run's tab brings it back. On a window under 700 high the
column is wider and the sentences under the choices become tooltips, so every choice still fits. On the right, the pictures: before a run,
what will be made, dimmed; after it, one picture large and a thumbnail of each. Under 900 wide it stacks, with
the button sticking to the window's foot.

- **Sizes.** Phone, tablet, desktop and wide desktop, any of them at once, and sizes of your own
  (`1280x720@2`: width, height, pixel ratio) that are remembered and checked in plain words.
- **Look.** Light or dark, or both.
- **Page.** A box for a touch screen at every size (`--touch`), and parts to hide, one CSS selector on each line
  (`--hide`).
- **Part.** Where on the page the picture is taken (the whole page, the screen part way down, or one part you click), and whether to wait for something to appear first.
- **Waiting and network.** How long to wait for a page, and a box for "Only pages on this computer".
- **Where they go.** A new folder called `shots` in the folder you choose when you take them (`shots 2` if
  taken); or, with the box ticked, `<page name> (shots)` for a page on this computer. Nothing is overwritten.
- **The pictures** come up as a contact sheet and a thumbnail of each. Click one to see it large on the right,
  or Full size. A page that never settled, a whole page cut at the height limit, a request that was refused,
  an error from the server, **errors the page itself raised** and **things it asked for that did not load**
  (a missing style, picture or script) are said in words under the picture and in the notes.
- **Where on the page, in the window.** The **Part** tab: the whole page (`--full`); the screen part way down, a slider from Top to
  Bottom with stops at 0, 25, 50, 75 and 100 percent (`--scroll`); or one part of the page (`--selector`), picked by clicking it in a
  picture of the page, or typed as CSS. A box for **Wait for something to appear** (`--wait-for`, as
  `document.querySelector("...") !== null`) takes the same picking. The window shows the picture it takes of the page for this, and each
  click or typed selector loads the page again to ask it; nothing is saved.
- **Command line only.** The window has no controls for waiting on a script's own sign (a `--wait-for` expression), state and sign-in from a file (`--storage`, `--storage-light`, `--storage-dark`, `--session`), a label on the picture (`--mark`,
  `--mark-at`), steps and signing in (`--click`, `--fill`, `--press`, `--steps`, `--login`), `--phone-frame` or `--strict`: each needs a file or an expression, which a script supplies and a
  settings tab would only crowd, and the window has no exit code to give. The window does look for page errors and
  failed requests in every shot and says so.
- **Compare.** Tick "Set each page beside another version of it" and give the other addresses (or pick a
  list), one for each page. Each pair comes out as two pictures and one side by side, which opens full size and
  can be slid between. The pages you gave first are Before, on the left; the others are After, on the right, and the
  picture says so over each side with its address. Two small boxes rename them (for example "7 out" and "14 out").
  The padding round the pictures follows the theme, so a dark pair has no light grey.
- **Take them again and compare** takes the same pages and sizes again, later, and sets each new picture
  beside the first: the same address at two times.
- A hint at the foot points to Just Peek, for how a link looks when it is shared.

### The network, exactly

The window itself never makes a request. It gives what you typed to the engine, which loads each page in a
hidden window of its own (no node, no cookies kept beyond a session file you name, every permission refused) and only the page you named and
what that page loads itself. The one exception is a browser it does not have yet: Firefox or WebKit if you choose one, and the command line's own. Each is downloaded once, the first time. A line typed into the window is only taken if it is plainly a web address, so a
path on your computer typed there is refused rather than read; pages on your computer go in by dropping or
choosing them. See CONTRACT.md for the full rule.
<!-- app:end -->

<!-- command-line:begin (engine part: edit CONTRACT.md first) -->
## The command line

```
justshots <address|file|list>... [--sizes phone,tablet,desktop,1440x900@2] [--browser chromium,firefox,webkit] [--dark | --both] [--full]
          [-o folder] [--compare <page> [--labels a,b]] [--slider] [--no-sheet] [--wait seconds] [--delay ms]
          [--offline] [--allow hosts] [--allow-local] [--root folder] [--folder-name shots|family]
          [--selector css] [--scroll percent] [--wait-for js] [--storage file.json] [--storage-light file.json] [--storage-dark file.json] [--session file.json] [--mark text [--mark-at css]]
          [--hide css]... [--click css | --fill css=text | --press key | --steps file.json]... [--login file.json]
          [--touch] [--reduced-motion] [--phone-frame] [--strict] [--dry-run] [--json]
```

```
justshots https://example.com --sizes phone,desktop --both -o ./pics
justshots ./site/index.html --full
justshots pages.txt --sizes phone --dark
justshots https://staging.example.com --compare https://example.com --slider
```

- **Sizes.** `phone` is 390 by 844 at 3x, `tablet` 820 by 1180 at 2x, `desktop` 1440 by 900 at 1x, `wide`
  1920 by 1080. Your own: `1440x900`, `1440x900@2`, or just a width. Phone and tablet are touch devices with a
  mobile viewport.
- **Browsers.** Chromium by default. `--browser firefox` takes the pictures in Firefox instead, and
  `--browser chromium,firefox,webkit` (`--browsers` works too) takes every picture in each of them. With more than
  one browser the browser ends the file name, after the scheme: `home_phone_dark_firefox.png`,
  `home_phone_dark_webkit_full.png`; with one browser the names are as they always were, even for Firefox. A
  before and after compares each browser with itself. Firefox and WebKit are not part of the download: the first time
  one is asked for it is fetched once (a plain line on stderr says what and about how big, and where it goes), checked
  against a known hash, and kept for every run after. Every result and JSON line says which `browser` took the picture.
- **Light and dark.** Light by default; `--dark`, or `--both` for each. The page is asked for its dark
  styles (`prefers-color-scheme`), the way a browser set to dark would.
- **First screen, part way down, or the whole page.** By default the first screen. `--scroll 50` takes the screen half way down (below), `--full` captures the whole page (cut at 16000 pixels, and it says so); the two do not go together.
- **The folder.** `./shots` in the current folder, or with `--folder-name family` a folder named
  `<page name> (shots)` beside a local page (` 2` if taken). `-o` always wins.
- **Lists.** A text file with one address or file per line (`#` for comments), or `-` to read lines from
  standard input.
- **Names.** `home_phone_dark.png`, `home_desktop_light_full.png`. A name that is taken becomes
  `home_phone_dark 2.png`; nothing is ever overwritten. With more than one picture a `contact-sheet.png` is
  made too (`--no-sheet` to skip it).
- **Before and after.** `--compare` pairs each input with another page, writes both shots and a side by side
  picture, and with `--slider` one HTML page with a slider between them. **The page you gave is Before and sits on
  the left; the `--compare` page is After and sits on the right.** The picture says so over each side, with that
  side's address. `--labels "7 out,14 out"` calls them something else (first is the left, second the right; 40
  characters each, no comma inside); the labels are written on the picture and in the file names. Each shot is
  named after its own page and its label: `site_before_desktop_light.png` and `other_after_desktop_light.png`, or
  `site_7-out_desktop_light.png` and `site_14-out_desktop_light.png`, and the picture
  `site_7-out-vs-14-out_desktop_light_compare.png` (just `site_desktop_light_compare.png` with Before and After).
  The padding under the shorter picture, the strip and the page round them follow the theme of the shots: dark
  shots get dark padding, not light grey.
- **Waiting.** It waits for the page to load, its fonts, and 500 ms with nothing still loading, up to
  `--wait` seconds (15). If the page never settles, or a server never answers, it shoots what is there and says `gave-up`.
  "Settled" means loaded, quiet on the network and fonts ready. Content that a script changes on a timer
  (a banner after two seconds, an animation) is not waited for: add `--delay ms` to wait longer.
- **A broken page is not a good one.** Each shot's result has `pageErrors: [{ message }]` (uncaught errors and
  `console.error` lines) and `requests.failed: [{ url, status }]` or `[{ url, reason }]` (a request that answered 400
  or more, or never loaded), with the warnings `page-errors` and `failed-requests`. `--strict` turns them into exit
  code 4, so a script can rely on it; the pictures are still written.
- **One element.** `--selector '.card'` shoots the box of the first match. First it scrolls the element into
  view and down through it, then waits for the pictures in it, so a `loading="lazy"` picture (or one a script
  loads when it is seen) is there instead of blank. Nothing matching fails that shot and says "Nothing on this page
  matches .card."
- **Part way down.** `--scroll 50` shoots the screen half way down the page: 0 is the top, 100 as far down as the page scrolls (stops at 0, 25, 50, 75 and 100 are the ones the window offers). It is the share of how far the page can scroll, so a long page and a short one both land where you mean. Not with `--full` or `--selector`: where on the page is one choice, and the command says so. A page that does not scroll is shot at its top and says so.
- **A page that draws late.** `--wait-for 'window.appReady'` shoots once the expression is true, checked every
  100 ms, up to `--wait`; if it never is, the shot is taken anyway and says so (`gave-up`, reason `wait-for`).
- **State and sign-in.** `--storage keys.json` (`{"theme": "dark"}`) sets `localStorage` keys before the page's
  scripts run. `--session session.json` (`{"cookies": [{"name", "value", "domain", "path", ...}], "storage": {..}}`;
  a Playwright `storageState` file works as it is) signs in from a file. Never put a secret on the command line:
  these files are the way in. They are secret: read in memory, never printed, logged or put in a result, and kept
  only for that one shot.
- **A site with its own theme switch.** A site that keeps its theme in `localStorage` ignores `--dark`, so give
  it a file for each theme: `--both --storage-light light.json --storage-dark dark.json` (`{"theme": "light"}`
  and `{"theme": "dark"}`). `--storage` sets keys for every shot, and the one for the theme goes on top. (One
  file per theme, not one file holding both: the simplest thing that works with a flag you already know.) When a
  storage or session file is given, each shot is judged light or dark by what the page shows (the first solid
  background under a few points on the screen) and the file is named so: `site_desktop_dark.png` is dark,
  whatever was asked, and a note (`theme-differs`) says when the two differ. Each shot's result carries `scheme`
  (what it showed) and `asked`. Without those files the name is the scheme asked for, as before. `--dry-run`
  cannot know what a page will show, so it lists the names for the schemes asked for.
- **Hide what should not be in the picture.** `--hide '.dev-badge'` (repeat for more) hides every match, also
  ones that appear later: a dev badge, a feedback button, a cookie bar. A selector that matches nothing is not an
  error.
- **Steps before the shot.** `--click css`, `--fill css=text` and `--press key` (repeatable, done in the order
  written, after the page has loaded), or the same from a file, `--steps steps.json`:
  `[{"click": "#menu"}, {"fill": "#search", "text": "socks"}, {"press": "Enter"}, {"tap": "#first"}]`. Each step
  waits, up to `--wait`, for something it can act on: the first match that can be seen, and for a click or tap one
  that is not disabled and has nothing on top of it (`--hide` can take that away). If there is none the shot fails
  and says which step. Afterwards focus is cleared, so no focus ring shows, the pointer is moved off the page and
  the page is scrolled back to its top (`--scroll` then applies as usual). Something that closes when it loses
  focus will have closed.
- **Signing in from a form.** `--login login.json` signs in, then shoots:
  `{"url": "https://example.com/login", "fields": {"email": "me@example.com", "password": "..."}, "submit": "button[type=submit]", "waitFor": "#account"}`.
  A field is found by its name or id, or by a CSS selector. `waitFor` is optional and worth giving: without it a
  wrong password is only seen in the picture. The values are read from the file only, never from the command line,
  and are never printed, logged or put in a result. A
  signed-in shot reports addresses up to the path, leaving off what follows `?` or `#`. Each shot signs in on its own, in its private session. A
  `--compare` page on another origin is not signed in.
- **Touch and motion.** Phone and tablet sizes are touch screens already; `--touch` makes any size one (for
  example `--sizes 1180x820@2 --touch` for a tablet held sideways). Every shot asks the page for reduced motion;
  `--reduced-motion` says so in a script.
- **A phone that looks like a phone.** `--phone-frame` draws a plain status bar above the page at sizes 500 wide
  or less. The page is shot 47 pixels shorter, so the picture is the size of the whole screen.
- **SVG files.** `justshots logo.svg` shoots it at its own size (from its width and height or its viewBox); with
  `--sizes` it is fitted, whole and in the middle, to each size. `--mark` draws no label on an SVG, and says so.
- **A label on the picture.** `--mark "Before"` draws a short label in the top left corner; `--mark-at '#hero'`
  puts it at that element and outlines it.
- **`--json`** gives JSON lines: a `result` for each picture and composite, an `error` for each page that
  failed, then `done`, which carries the keys the other site tools share (`tool`, `version`, `input`,
  `fetched`, `outputs`, `warnings`, `ok`). `--dry-run` lists what it would make and loads nothing. `--describe` says what it
  accepts and promises. Exit codes: 0 done, 1 nothing shot or no browser, 2 usage, 3 partly done, 4 (`--strict`) page errors or
  failed requests, 129/130/143 stopped. The result shapes are in CONTRACT.md.

### In a Linux container or on a server

No screen and no system D-Bus are needed: with no display, Chromium is started headless. The messages about the
system bus that Chromium prints there are harmless.

A container that mounts a folder where `npm install` ran on a Mac holds the **Mac** Electron in
`node_modules`. It cannot run there, so Just Shots passes it over and fetches the Linux one (once, into the
cache folder). If it cannot be fetched or cannot start, the error says so: use `--browser firefox`, or set
`JUSTSHOTS_ELECTRON` to a Linux Electron.

### The network, exactly

It loads the address you give and whatever that page itself loads. The one exception is a browser it does not
have yet: Firefox or WebKit if you ask for one, and the command line's own. Each is downloaded once, the first time. Nothing else is loaded: no cookies kept (the ones in a `--session` file you name are set for that one shot only), no
accounts, no telemetry, no update check. A public page cannot send it to a private or local address, however
it asks; the person's own `localhost` page can reach its own network. A local file loads offline and may read
only its own folder (`--root` widens that, `--allow-local` lets it reach localhost). `--offline` refuses every
public address, and `--allow cdn.example.net,fonts.example.org` is the narrowest form: the page's own host and
those, nothing else public. Pages run in a sandbox with no node access and a private in-memory session, and every
permission (camera, location, notifications and the rest) is refused. All of it is in
`src/shoot-electron.cjs`, with the rule itself in `src/plan.js` (`requestVerdict`).

The command line gets its own browser: the first time it takes a picture it fetches Electron once (about 100 MB),
checks it, and keeps it in your cache folder. To use the installed Just Shots app or another Electron program
instead, name it in `JUSTSHOTS_ELECTRON`.
<!-- command-line:end -->
