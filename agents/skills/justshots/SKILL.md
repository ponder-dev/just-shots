---
name: justshots
description: Take pictures of a web page or a list of pages at phone, tablet and desktop sizes, light and dark, with Just Shots (`justshots`), PonderDev's free command line and app. Use when the user wants screenshots of a site or a local page, to check how it looks on a phone, to see dark mode, to capture a whole long page, to make a set of images for a review or a launch, or to compare two versions of a page: "screenshot this page on a phone and desktop", "show me the dark version", "full page screenshot of every page in this list", "compare staging and production", "what did my change do to the layout". Opens each page in a sandboxed browser on the user's machine, waits for it to settle, and saves named PNGs plus a contact sheet. Loads only the address given and what that page itself loads. Covers checking it's installed, the one command, reading its JSON result, and reporting back.
---

# Page pictures with Just Shots

**Just Shots** (`justshots`) takes screenshots of a web page, a local HTML file
or a list of pages, at the sizes that matter, light and dark, first screen or
the whole page. It is PonderDev's free tool: page https://ponderdev.com/justshots.
Use it instead of writing a headless browser script.

Sizes: `phone` 390 by 844 at 3x, `tablet` 820 by 1180 at 2x, `desktop` 1440 by
900 at 1x, `wide` 1920 by 1080, or your own such as `1440x900@2`. Phone and
tablet are drawn as touch devices with a mobile viewport.

## Is it installed?

    command -v justshots && justshots --version

If not, the command line installs with `npm install -g @ponderdev/justshots`
(Node 22 or newer). The first run that takes a picture fetches its browser
(Electron, about 100 MB) once into the user's cache folder; `JUSTSHOTS_ELECTRON`
may name the Just Shots app or an Electron program instead. Ask before
installing anything.
`justshots --help`, `--describe` and `--dry-run` only print, so they are safe.

## The one command

    justshots https://example.com --sizes phone,desktop --both --json
    justshots ./site/index.html --full -o ./pics --json
    justshots pages.txt --sizes phone --dark --json
    justshots https://staging.example.com --compare https://example.com --slider --json

- Inputs: addresses, `.html` or `.svg` files, or a text file with one address or file
  per line (`#` comments allowed). `-` reads the lines from stdin.
- `--sizes a,b` (default `desktop`), `--dark` or `--both` (default light only),
  `--full` for the whole page (cut at 16000 pixels, and it says so).
- `--browser chromium,firefox,webkit` (alias `--browsers`, default `chromium`)
  picks the browsers; every picture is taken in each. With more than one the
  browser ends the name (`home_phone_dark_firefox.png`); with one, names are
  unchanged. Firefox and WebKit are fetched once the first time they are
  asked for (tens of megabytes: one stderr line says so, and it is a download,
  so tell the user before asking for them). Each `shot` result and each `error`
  carries `browser`; an `error` with code `no-browser` means that browser could not be made ready.
- `-o folder` (default `./shots`). Names look like `home_phone_dark.png`. It
  never overwrites: a name that is taken becomes `home_phone_dark 2.png`.
- `--compare other` pairs each input with another page: two shots, a side by
  side picture, and with `--slider` a single HTML page with a slider. The page
  you gave is Before (left) and the `--compare` page is After (right); the
  picture says so. `--labels "7 out,14 out"` renames the two sides.
- `--dry-run` lists the files it would make without loading anything. Use it
  first for a big list.
- `--offline` loads only local files and local servers. `--allow cdn.example.net,fonts.example.org`
  narrows a public page to its own host and those. `--folder-name family` names the folder
  `<page> (shots)` beside a local page when `-o` is not given. `--wait seconds`
  changes how long it waits for a page to settle (default 15).
- `--selector '.card'` shoots one element (the first match's box; nothing matching fails that shot and says so).
  `--wait-for 'window.appReady'` shoots once a JavaScript expression is true (bounded by `--wait`).
  `--storage keys.json` sets `localStorage` keys before the page's scripts run;
  for a site with its own theme switch use `--both --storage-light l.json --storage-dark d.json`
  (files are named by the theme the page showed). Under `--selector`, lazy pictures in the element are loaded first. `--session session.json` signs
  in from a file of cookies and/or storage (a Playwright `storageState` file works). `--mark "Before"` puts a
  label in the picture's corner; `--mark-at '#hero'` puts it at an element. `--strict` exits 4 on page errors or
  failed requests.

## Before the shot

Use these instead of writing a browser script.

- `--hide '.dev-badge'` (repeatable) hides matches: dev badges, feedback buttons, cookie bars.
- `--click css`, `--fill css=text`, `--press Enter` (repeatable, in the order written), or `--steps steps.json`
  (`[{"click": css}, {"tap": css}, {"fill": css, "text": "..."}, {"press": key}]`). A step waits up to `--wait` for
  its element; if it never appears the shot fails (`no-match` or `step-failed`). Focus is cleared afterwards.
- `--login login.json` signs in first: `{"url", "fields": {"email": "...", "password": "..."}, "submit": css,
  "waitFor": css}`. Never put a password in `--fill` or on the command line. Failure is `login-failed`.
- `--touch` (touch screen at any size), `--reduced-motion` (already on for every shot), `--phone-frame` (a status
  bar above phone sizes; the picture stays the size of the screen).
- A `.svg` file is an input too: at its own size, or fitted to `--sizes`.

Each `shot` result carries `hide`, `steps` (never the typed text), `signedIn`, `touch`, `reducedMotion` and
`phoneFrame`.

In a Linux container with no screen Chromium runs headless by itself. A folder installed on a Mac holds the Mac
Electron, which cannot run there; the Linux one is fetched once. If Chromium cannot start, use `--browser firefox`.

## The network

It loads the address you give and whatever that page loads (its pictures,
styles, scripts), and a browser it does not have yet, once: its own, and Firefox or WebKit if asked for. Nothing else is loaded: no cookies kept (only a `--session` file's, for that one shot), no telemetry, no update
check. A public page is never allowed to reach a private or local address. A
local file loads offline and reads only its own folder (`--root` widens it,
`--allow-local` lets it reach localhost). Running it against a live address is
a request to that site, so say so. Pages run sandboxed and every permission is
refused. Never put a secret in an address or on the command line: a sign-in goes in a `--session` file (its contents
are never printed or put in a result; do not print or paste the file yourself either, and do not commit it).

## Read the result

With `--json`, stdout is JSON lines: a `result` for each picture
(`action: "shot"`, with `file`, `path`, `size`, `scheme`, `pxWidth`,
`pxHeight`, `settled`, `requests`, `warnings`), then one for each
`compare`, `slider` and `sheet`, an `error` for each page that failed, and a
final `done` with the `folder` and the keys the other site tools share (`tool`, `version`, `input`, `fetched`,
`outputs`, `warnings`, `ok`). `settled.state` is `gave-up` when the page
never went quiet and it shot what was there: tell the user, the picture may be
missing late content. `requests.blocked` lists what the rule refused.

A good picture of a broken page is not a good page. Read `pageErrors` (`[{message}]`: uncaught errors and
`console.error` lines) and `requests.failed` (`[{url, status}]` or `[{url, reason}]`: a style, picture or script
that answered 400 or more or never loaded) on every shot, and the `page-errors` and `failed-requests` warnings.
Say what they are. With `--strict` the run exits 4 when any shot has either, which a check script can rely on.

Exit codes: 0 done; 1 nothing could be shot, or no browser; 2 usage; 3 partly
done (some pages failed, or a side by side or contact sheet could not be
made); 4 only with `--strict` (page errors or failed requests); 129, 130, 143 stopped by a
signal.

## Report back

Give the folder in full and name the files that matter, grouped by page. Open
no image yourself unless asked; look at one or two when the user wants you to
judge the layout. Say plainly what failed and why (a page that answered 404, a
site that was down). For how a link will look when shared, point to Just
Preview if the user has it. Nothing is uploaded by Just Shots; do not post,
send or upload anything unless the user asks.
