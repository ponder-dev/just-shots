# Just Shots: the engine and command line contract

What `src/engine.cjs` and `src/cli.cjs` promise. `src/main.cjs` calls the engine; a script or an assistant
calls the command line. `src/plan.js` is pure (no Electron, no disk, no network, no `require`), so the window
and the command line plan identical shots from identical input. The window may load it in the renderer.

Anything marked **Open** is a disagreement or a gap, written down so both sides can carry on.

## 1. How a shot is taken

Chromium does it. Electron already carries one, so there is no browser download. All of it lives in one file,
`src/shoot-electron.cjs`, which only runs inside Electron:

- a hidden window per shot, `sandbox: true`, `contextIsolation: true`, no node integration, no preload, a
  private in-memory session (no cookies or cache kept), every permission refused, no pop-ups, no downloads;
- device metrics (width, height, pixel ratio, mobile or not) and `prefers-color-scheme` are emulated through
  the window's debugger; a first-screen shot is the viewport, a full-page shot measures the document and
  captures beyond the viewport (capped, see section 6);
- it waits for the page to settle: load, fonts, then no request in flight for 500 ms, up to a time limit
  (default 15 s). When the limit is hit it takes the shot anyway and says so (`settled.state: 'gave-up'`).

Two ways to reach it, both through a **shooter** (section 3):

- the window: `main.cjs` calls `shootElectron.create({ version })` in its own process;
- the command line: `src/shooter-proc.cjs` starts Electron running `src/shoot-main.cjs` and talks to it in
  JSON messages: lines over its stdin and stdout, but over the child-process message channel on Windows,
  where Electron's stdin is closed at once (`JUSTSHOTS_TRANSPORT=ipc` or `stdin` forces either) (`scripts/kit/electron.cjs` clears `ELECTRON_RUN_AS_NODE`). Electron is found through
  `JUSTSHOTS_ELECTRON` (an Electron program, or the installed app, which then runs its own shooter), then the checkout's `node_modules/electron`, then the copy the command line fetched earlier; with none of those, it fetches that copy once, at the first shot (`src/kit/own-electron.cjs`, checked against `src/electron-pins.json`). `JUSTSHOTS_ELECTRON` set to nothing that is there, or a fetch that fails: error `no-electron`, exit 1.

## 2. The network rule

Everything that loads a page lives in `src/shoot-electron.cjs` (Chromium) and `src/shoot-playwright.cjs` (Firefox and
WebKit, which asks the same `plan.requestVerdict` for every request; a local file is shown from a small server on
127.0.0.1 that gives out only the page's folder, because those two browsers do not hand file: requests to the rule).
Nothing else in `src/` loads a page. The one other file that
reaches the network is `src/kit/own-electron.cjs`, which fetches the browser itself, once, from Electron's release
page (or, for Firefox and WebKit through `src/playwright-browsers.cjs`, from the Playwright download servers),
only when none is installed, and refuses any file that does not match the SHA-256 pinned in
`src/electron-pins.json` (`src/browser-pins.json` for those two). It never loads a page and sends nothing about the person. The
rule itself, `plan.requestVerdict(url, ctx)`, is pure and tested without a browser.

It loads only the address the person gave, and what that page itself loads. No cookies kept (the ones a person's own `--session` file names are set for that one shot and dropped with it), no referrer of
ours, no accounts, no telemetry, no update check, no third party of ours. A local file loads fully offline.
Per request:

- `data:`, `blob:` and `about:blank` are the page's own: allowed. `ws` and `wss` follow `http` and `https`.
  Everything else (`ftp:`, `chrome:`, `devtools:`, `javascript:` and the rest) is refused.
- `file:` is allowed only for a page that is itself a local file, and only inside its folder (or `root`).
- An address with `user:pass@` is refused.
- A page on a public host may not reach a private address (loopback, 10/8, 172.16/12, 192.168/16,
  link-local, 100.64/10, unique-local IPv6), however it asks. The person's own `localhost` page may reach its
  own localhost and network. A local file's page may reach private addresses only with `allowLocal`.
- `offline: true` (`--offline`): only local files and private addresses load; every public address is refused.
- Host names are resolved in the engine and checked on what they resolve to. A page cannot name its way
  inward. (There is a small gap between that check and the connection; see PLAN.md.)

Every refused request is reported (`requests.blocked`, with a reason); every host loaded from is listed
(`requests.hosts`), so the window can say "loaded from example.com and cdn.example.net".

## 3. The shooter

An object with three calls. The engine uses only these, so tests give it a stand-in and the window and the
command line each give it the real one.

| Call | Returns |
| --- | --- |
| `shoot(job, { ctl })` | `{ png: Buffer, pxWidth, pxHeight, cssWidth, cssHeight, status, finalUrl, title, settled: { state: 'settled' \| 'gave-up', reason: null \| 'network' \| 'load' \| 'fonts' \| 'wait-for', waitedMs }, requests: { total, hosts: [..], blocked: [{ url, reason }], failed: [{ url, status } \| { url, reason }] }, pageErrors: [{ message }], crop: null \| { x, y, width, height }, markMissed: bool, truncated: bool }`. Rejects with `err.code`: `load-failed`, `http-status` (the page answered 400 or more; `err.status`), `blocked` (the page itself was refused), `no-match` and `bad-selector` (`selector`), `session-failed` (a cookie could not be set), `capture-failed`, `cancelled`. |
| `draw({ svg, width, height })` | `Buffer` (PNG): an SVG drawn at its size. Used for compare images and contact sheets. |
| `close()` | nothing; stops what it started. Always safe to call twice. |

A `job` is plain data (it crosses a process boundary):
`{ id, target: { kind: 'url'|'file', url, file, root }, size: { id, width, height, ratio, mobile }, scheme: 'light'|'dark', full: bool, waitMs, delayMs, offline: bool, allowLocal: bool, selector, scroll, waitFor, storage, session, mark, inspect }`.
A job may also carry `hide` (selectors), `steps` (`[{ do: 'click'|'tap'|'fill'|'press', selector, text, key }]`), `login` (`{ url, fields: [{ selector, value }], submit, waitFor }`, secret like `session`), `touch`, `phoneFrame` (the answer then has `topColor`; `size` is already shorter by the bar, which the engine draws with `draw`) and `svg` (fit the SVG document to the size). What is done to the page for these is `src/steps.cjs`, shared by both shooters. They add the codes `step-failed` and `login-failed`, and `no-match` and `bad-selector` apply to them too.
The last seven are optional and null when not asked for: `selector` a CSS selector (shoot its first match's box); `scroll` a number 0 to 100, the share of how far the page scrolls to scroll to before a screen is shot (not with `full` or `selector`); `inspect` is the window's, not the command line's: `{ kind: 'preview' }` shoots as usual, `{ kind: 'point', x, y }` (page pixels) or `{ kind: 'selector', css }` return `{ inspect, cssWidth, cssHeight }` instead of a picture, where `inspect` is `{ selector, count, rect }` for a point (the short unique selector of the element there, how many things it matches, its box in page pixels), `{ count, rect }` or `{ bad: true }` for a selector, or `{ none: true }`; `waitFor` a JavaScript expression (shoot once it is true, up to `waitMs`); `storage` `{ key: 'value' }` set in `localStorage` before the page's scripts run; `session` `{ cookies: [{ name, value, domain?, path?, secure?, httpOnly?, sameSite?, expires? }], storage: { key: 'value' }, origins: [{ origin, storage }] }`, the cookies set for this shot's private session (a cookie with no `domain` is for the page's own address) and the storage as above (`origins` only where the page's origin matches); `mark` `{ text, at }`, a label drawn on the page, in its top left corner or at the first match of the selector `at` (which is then outlined). `storage` and `session` are secret: they cross to the browser in memory, are never traced, and are not in any result.

## 4. Engine calls (`require('./engine.cjs')`, all async unless noted)

Progress: every call that takes `onProgress` calls it with `{ stage, fraction, name, index, total }`, `stage`
one of `'load' | 'settle' | 'capture' | 'compose' | 'write'`, `fraction` 0 to 1 over the whole run (not the
stage), `name` the file or address in hand, `index` and `total` counting shots. Calls take `ctl` from
`control()`; `ctl.cancel()` stops cleanly (the browser is closed, the part file removed) and the call rejects
with `err.cancelled === true`. Shots already written stay; no part file is ever left.

| Call | Returns |
| --- | --- |
| `control()` | `{ cancelled, cancel(), on(fn), off(fn) }` |
| `resolveInputs(inputs, { cwd, stdin })` (sync) | `{ targets: [{ kind, input, url, file, name, from }], errors: [{ input, code, message }] }`. Each input is an address, an HTML file, or a list file (`.txt`, `.list`, `.urls`, or any non-HTML file: one address or path per line, `#` comments, blank lines skipped, paths relative to the list's folder). `'-'` reads `stdin` (a string the caller supplies). A bare `example.com/x` becomes `https://example.com/x`; `localhost:3000` becomes `http://`. Names are unique across the result. Up to 500 targets. |
| `parseList(text, { base, errors })` (sync) | the `targets` array for pasted lines (no `name` yet; errors are pushed onto `errors`). For names that stay unique across typed lines and files, use `resolveInputs(['-'], { stdin })`. |
| `writeNew(folder, name, bytes)` (sync) | the name written: never overwrites (`name 2.png`), part file then link. For pictures the window makes itself. |
| `planShots(targets, options)` (sync) | `{ shots: [<shot plan>], compares: [..], warnings: [..] }`, the dry run: every file the run would write, in order. Same as `plan.planShots`. |
| `run(targets, options)` | the run result (section 5). Never throws for one page failing: that goes to `failed`. Rejects for `cancelled`, `no-electron`, `usage`, `export-failed` (the folder cannot be written). |
| `composeCompare({ before, after, labels, mode }, { shooter })` | `{ png: Buffer, width, height }` for `mode: 'side'` or `{ html: string }` for `mode: 'slider'` (one self-contained page, two embedded pictures, one range control, no network). `before` and `after` are PNG buffers (any two, so the window can compare shots from two times). |
| `contactSheet(shots, { shooter, columns, title })` | `{ sheets: [{ png, width, height, count }] }`; `shots` is `[{ png, label }]`. 24 to a sheet. |
| `readPngSize(buffer)` (sync) | `{ width, height } \| null`, from the header only. |
| `presets()` (sync) | the size presets, same as `plan.SIZES`. |
| `findShooter()` | `{ create(opts) -> shooter } \| null`: the command line's own (section 1). The window passes its own shooter instead. |

`options` for `run` and `planShots`:
`{ sizes: ['phone', 'tablet', '1440x900@2', ..] (default ['desktop']), schemes: 'light' | 'dark' | 'both' (default 'light'), full: bool, folder: string (default cwd + '/shots'), compare: [targets] | null, sheet: bool (default true when more than one shot), slider: bool, waitMs (default 15000), delayMs (default 0), offline: bool, allowLocal: bool, root: string | null, selector, waitFor, storage, session, mark (as in the job, section 3), shooter, onProgress, ctl, dryRun: bool }`.

Pure calls (`plan.js`, loadable in the renderer; `src/plan.js` exports them all):

| Call | Returns |
| --- | --- |
| `SIZES` | `[{ id, label, width, height, ratio, mobile }]`: `phone` 390 by 844 at 3, mobile; `tablet` 820 by 1180 at 2, mobile; `desktop` 1440 by 900 at 1; `wide` 1920 by 1080 at 1. |
| `parseSize(text)` | a size from a preset id or `WxH`, `WxH@R`, or `W` (height 900): `{ id, width, height, ratio, mobile }`, or throws `err.code = 'usage'` with a plain sentence. Width and height 200 to 4000, ratio 1 to 4, at most 40 million device pixels. |
| `parseSizes(list)` | an array of the above, no duplicates. |
| `classifyInput(text)` | `'url' \| 'bare' \| 'path' \| 'other-scheme'`. |
| `normaliseUrl(text)` | an absolute `http(s)` URL or `null`. |
| `slug(text)` | a file name part: lower case, letters, digits and dashes, 60 characters at most. |
| `nameFor(target)` | the page-name part (`example-com_pricing`, or the file's own name). |
| `shotName({ name, size, scheme, full })` | `home_phone_dark.png`, `home_desktop_light_full.png`, `home_1440x900@2_light.png`. |
| `planShots(targets, options)` | see above. File names are unique within the run; a name already used gets `-2`. (The engine also never overwrites a file on disk: section 6.) |
| `requestVerdict(url, ctx, isPrivateHost, info)` | `{ allow: bool, reason }`; the rule of section 2. `ctx` is `{ page: { kind: 'local-file'\|'private'\|'public', dir }, offline, allowLocal, allow, pageHost }`; `info` is `{ mainFrame }`. A non-empty `ctx.allow` refuses any public host that is not the page's own or on the list. |
| `isPrivateAddress(ip)` | true for loopback, private, link-local, unspecified, multicast and mapped forms. |
| `pageKind(url)` | `'private'` for a literal private address or `localhost`, else `'public'`, from the text alone. |
| `compareSvg({ before, after, labels, width, height })`, `contactSheetSvg(cells, opts)` | SVG text for the shooter's `draw`. Plain labels, no brand art. |
| `sliderHtml({ before, after, labels })` | the slider page text. |
| `shownText(text)` | text with control characters made visible, for a terminal. |

## 5. The run result

`file` on a shot or composite is a base name relative to `folder`, never a path; join them. `of` on a `compare` or `slider` is the two shots' `file` values; on a `sheet` it is base names too.

```
{
  schema: 'justshots.run/1',
  folder,                      // absolute
  shots: [{
    file, name, input, finalUrl, title, status,
    size, width, height, ratio,         // the size asked for (css px, pixel ratio)
    scheme, full,
    pxWidth, pxHeight, bytes,           // the picture
    settled: { state, reason, waitedMs },
    truncated,                          // a full page cut at the height limit
    requests: { total, hosts, blocked, failed },
    pageErrors,                         // [{ message }]: uncaught errors and console.error lines
    crop,                               // null, or the element's { x, y, width, height } for --selector
    scroll,                             // null, or the percent given with --scroll
    pair: null | 'before' | 'after'     // set in a compare run
  }],
  composites: [{ kind: 'compare' | 'slider' | 'sheet', file, bytes, of: [files] }],
  failed:  [{ input, size, scheme, code, message }],
  skipped: [{ input, size, scheme, reason }],     // a compare pair whose other half failed
  warnings: [{ id, message, input?, file? }]     // 'gave-up', 'truncated', 'blocked-requests', 'redirected', 'page-errors', 'failed-requests', 'mark-missed', 'state-not-used', 'state-not-set', 'compare-not-made', 'sheet-not-made'
  startedAt, tookMs
}
```

Ids: `gave-up` (it stopped waiting and took the shot), `truncated`, `blocked-requests`, `redirected`,
`http-error`, `page-errors`, `failed-requests`, `mark-missed`, `mark-not-drawn` (`--mark` on an SVG file), `state-not-used` (a session, or storage for another origin, was not used for the page to compare with), `state-not-set` (the page went to another origin, so storage and session storage were not set there), `compare-not-made` and `sheet-not-made` (a side by side, a slider or a contact sheet could not be drawn or written; the pictures taken are kept and the exit is 3).

What a shot says about the page it took:

- `pageErrors: [{ message }]`: each uncaught error and each `console.error` line the page produced while it was
  loaded, settled and shot, first line only, 300 characters at most, the same message once, 50 at most. Warning
  `page-errors`. `[]` for a page that raised none.
- `requests.failed: [{ url, status }]` or `[{ url, reason }]`: each request the page made that answered 400 or
  more (`status`) or never loaded (`reason`, such as `ERR_FILE_NOT_FOUND` or `ERR_CONNECTION_REFUSED`), 100 at
  most, each once. Warning `failed-requests`. Not in it: the page's own address (that is the failed shot
  `http-status` or `load-failed`), requests this tool refused (those are in `blocked`), and requests the page
  itself cancelled (`ERR_ABORTED`). `[]` for a page whose every request loaded.
- `crop`: with `--selector`, the first match's box in page pixels, else `null`. The picture is that box (at most
  16 000 device pixels either way, and then `truncated`).
- `scroll`: with `--scroll`, the percent asked for, else `null`.
- Waiting: `settled.reason` is `wait-for` when `--wait-for` was never true within the wait.
- Nothing the person supplied with `--storage` or `--session` is in a result, a warning or a message.

## 6. Safety limits (each has a test)

- Nothing is written outside the output folder; the folder is made if missing. A file that exists is never
  overwritten: the new one becomes `name 2.png`. A part file (`.part`) is written then renamed, and removed on
  failure or cancel.
- A full page is capped at 16 000 device pixels high; past that it is cut and `truncated` is true.
- Time: 15 s to settle (`waitMs`), 45 s per shot at most; both stop cleanly and say so.
- One main-frame address only is loaded per shot; the window never follows a link on its own.
- The page runs sandboxed with no node, no preload, no access to files beyond section 2, every permission
  (camera, location, notifications, clipboard, and so on) refused, pop-ups and downloads cancelled.
- A page's own text (title, address) never reaches a terminal as control characters.
- No telemetry, no update check, and the command line never prompts and never reads stdin unless an input is `-`.
- Nothing the person did not name is loaded by the tool itself. A `--session` or `--storage` file is secret: read in
  memory, never printed, logged, traced or written into a result or an error, and its cookies and storage live only
  in the one shot's private session. Neither adds a request of a new kind: the same plain reads of the same page.

## 7. Command line (`justshots`)

```
justshots <address|file|list>... [--sizes phone,tablet,desktop,1440x900@2] [--dark | --both] [--full]
          [-o folder] [--compare <address|file|list> [--labels a,b]] [--slider] [--no-sheet] [--wait seconds] [--delay ms]
          [--offline] [--allow hosts] [--allow-local] [--root folder] [--folder-name shots|family]
          [--selector css] [--scroll percent] [--wait-for js] [--storage file.json] [--storage-light file.json] [--storage-dark file.json] [--session file.json] [--mark text [--mark-at css]]
          [--hide css] [--click css] [--fill css=text] [--press key] [--steps file.json] [--login file.json] [--touch] [--reduced-motion] [--phone-frame]
          [--strict] [--dry-run] [--json] [--progress] [--quiet]
justshots --describe | --help | --version
```

- Inputs: any number of addresses, HTML files or list files; `-` reads lines from stdin.
- `--sizes` comma separated (default `desktop`); `--dark` dark only; `--both` light and dark; neither: light.
- `--full` the whole page, not just the first screen.
- `-o, --out <folder>` (default `./shots` in the current folder). `--folder-name family` names the folder, when
  `-o` is not given, `<page name> (shots)` beside a local page or list file (` 2` if taken); an address still
  goes to `shots` (SWITCHES.md).
- `--compare <x>`: another address, file or list, matched one to one with the inputs (`before` is the input,
  `after` is the compare; an unequal count is a usage error). Each pair gives two shots and a side-by-side
  picture `name_size_scheme_compare.png`; `--slider` adds `name_size_scheme_slider.html`. The input is
  Before and sits on the left, the compare page is After and sits on the right; the picture writes that over each
  side with the side's address. Each side's file is named after its own page and label
  (`name_before_...`, `othername_after_...`).
- `--labels <a,b>`: with `--compare`, the two labels for Before and After, in that order (40 characters each, no
  comma inside; without `--compare`, or not exactly two, is a usage error). They are written on the picture and
  in the file names (`name_a_...`, `name_b_...`, and the picture `name_a-vs-b_size_scheme_compare.png`).
- The padding, the strip and the page round the pictures of a side by side, a contact sheet and a slider follow
  the theme of the shots: dark when every shot in it is dark, light otherwise.
- A contact sheet `contact-sheet.png` is written when there is more than one shot; `--no-sheet` skips it.
- `--wait` seconds to wait for the page to settle (1 to 120, default 15); `--delay` extra milliseconds after.
- `--offline`: only local files and local servers; any public address is refused.
- `--allow <hosts>`: the narrowest network. Comma separated hosts, the flag may repeat; a host takes its
  subdomains. A public page then loads only from its own host and these; every other public host is refused and
  listed in `requests.blocked`. The page's own redirects are not refused. Not with `--offline` (usage).
- `--allow-local`: let a local file's page reach localhost and the local network.
- `--root`: the folder a local file's page may read from (default its own folder).
- `--selector <css>`: shoot one element. The picture is the box of the first match, wherever it is on the page, at
  the size's pixel ratio. The element is scrolled into view and walked through first, and the pictures in it are
  waited for (up to `--wait`), so lazily loaded pictures are in the shot. Nothing matching fails that shot with `no-match` and "Nothing on this page matches
  <selector>."; a match with no size (hidden) is `no-match` too; CSS that does not parse is `bad-selector`.
- `--scroll <percent>`: shoot the screen part way down the page. A number from 0 to 100 (a trailing `%` is fine), the share of how far the page can scroll: 0 is the top, where it opens (the same as not asking), 50 half way, 100 as far down as it goes. The screen is the size's own, taken after what that part shows has loaded. Anything else is a usage error (exit 2) before anything starts. **Not with `--full`** (a whole page has no part way down) **or `--selector`** (one part is that part, wherever it is): those are usage errors too, naming both flags; where on the page is one choice. A page that does not scroll is shot at its top, with the warning `no-scroll`. `--mark` is drawn on the screen shown.
- `--wait-for <js>`: after the page has settled, check this JavaScript expression every 100 ms and shoot once it
  is true. It is bounded by `--wait`: if it is never true the shot is taken anyway, `settled.state` is
  `gave-up` with reason `wait-for`, and a `gave-up` warning says so. An expression that throws is "not yet", not
  a failure. A syntax error is a usage error (exit 2) before anything starts.
- `--storage <file.json>`: a file of `localStorage` keys, `{ "key": "value" }` (a value that is not text is
  written as JSON), set in the page's own address before its scripts run. Only in the page itself, not in frames.
- `--storage-light <file.json>`, `--storage-dark <file.json>`: the same, for the light shots only or the dark
  shots only, applied after `--storage` so a key set in both takes this one. For a site that keeps its own theme
  in storage. `--storage-dark` needs `--dark` or `--both`, `--storage-light` needs light shots (a usage error
  otherwise). When any of `--storage`, `--storage-light`, `--storage-dark` or `--session` is given, each shot is
  judged light or dark by what the page shows (the first solid background under three points on the screen; a
  page with none has its canvas, which follows `color-scheme`), and the file name's scheme, the result's `scheme`
  and the contact sheet follow that. The theme asked for is the result's `asked`, and a `theme-differs` warning
  says when they differ. Otherwise the scheme is the one asked for.
- `--hide`, `--click`, `--fill`, `--press`, `--steps`, `--login`, `--touch`, `--reduced-motion`, `--phone-frame`: what
  is done before the shot (README). Steps keep the order written. Each result carries `hide`, `steps` (what was done
  to which selector, never the text), `signedIn`, `touch`, `reducedMotion` (always true) and `phoneFrame`. The values
  in a `--login` file are typed only while the page is still on the origin of its `url`, and are taken out of
  anything reported, however they are encoded. A shot that signed in reports addresses up to the path: what
  follows `?` or `#` is left off.
- An `.svg` file is an input; with no `--sizes` it is shot at its own size.
- `--session <file.json>`: sign in from a file, never from the command line. The file is
  `{ "cookies": [{ "name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "expires" }], "storage": { "key": "value" } }`
  with each part optional (but one at least). `name` and `value` are text; `expires` is seconds since 1970 (or
  `-1` for a session cookie); a cookie with no `domain` is set for the page's own address. A Playwright
  `storageState` file (`cookies`, `origins: [{ origin, localStorage: [{ name, value }] }]`) is read as it is, and
  an `origins` entry applies only on that origin. The cookies and storage live in that one shot's private
  session and are dropped with it: nothing is kept, and a cookie goes only where its own rules send it. The file
  is secret. It is read in memory, handed to the browser, and never printed, logged, traced or written into a
  result, and an error about it never quotes it (not even a piece of bad JSON). 1 MB at most; a file that
  cannot be read or does not fit the format is a usage error (exit 2). Keep it readable by you alone. A cookie
  that cannot be set for a page (a local file has no address to hold one) fails that shot with `session-failed`.
- `--mark <text>`: a label of at most 80 characters, drawn on the page in the top left corner of the picture (of
  the element's box with `--selector`). `--mark-at <css>`: with `--mark`, put it at the first match of that selector
  and outline that element instead; if nothing visible matches, it goes in the corner and the `mark-missed`
  warning says so. The label is part of the page when it is shot, so it is at the picture's own scale.
- `--strict`: exit 4 when every shot was taken but any has page errors or failed requests (the pictures are still
  written, and `done` carries `strict: { flagged }`, the number of such shots). Without it they are warnings and
  the exit is 0. A failed shot (exit 3, or 1) wins over 4.
- `--dry-run`: print the files it would write, load nothing, write nothing.
- Options with a value take `--opt value` or `--opt=value`; a name starting with a dash goes after `--`.

With `--json` stdout is JSON lines only. One line per finished piece, as it finishes:
`{type:'result', ok:true, action:'shot', file, input, finalUrl, title, status, size:{id,width,height,ratio}, scheme, full, pxWidth, pxHeight, bytes, settled, truncated, requests, pageErrors, crop, warnings:[..]}`,
then `{type:'result', ok:true, action:'compare'|'slider'|'sheet', file, bytes, of:[..]}` for each composite,
then `{type:'done', ok, results, skipped, failed, exit, folder, tool, version, input, fetched, outputs, warnings}`.
The last six are the keys every tool of the family shares: `tool` is `justshots`; `input` the one input as given
(an array when there are several); `fetched` `[{url, bytes, status, requests, hosts}]`, one for each address
loaded from the network, empty for a local page (`bytes` is `null`: the browser does not count them);
`outputs` `[{path, kind: 'shot'|'compare'|'slider'|'sheet', bytes, ...}]` with absolute paths (`planned: true`
on a dry run); `warnings` `[{code, message}]`, the `code` one of the ids in section 5. A failed shot is
`{type:'error', ok:false, code, message, input, size, scheme}`; a usage error has no `input`. `--dry-run`
gives one `{type:'result', action:'plan', file, input, size, scheme, full}` per file.
`--progress` adds `{type:'progress', stage, percent, name}` on stderr. Without `--json` stdout is a short
human report and stderr has progress.

Error codes: `usage`, `missing`, `unreadable`, `no-electron`, `load-failed`, `http-status`, `blocked`,
`no-match`, `bad-selector`, `session-failed`, `capture-failed`, `cancelled`, `export-failed`, `failed`.

Exit codes: 0 every shot done (a shot that gave up waiting, or whose page errored, is still done, and says so); 1 nothing could be
shot, or no Electron; 2 usage (a bad option, no input, a size that is wrong, `-o` that is a file, unequal
`--compare`, a state file that does not fit); 3 partly done (some shots failed, or a side by side or contact sheet could not be made, and the others are written); 4 with
`--strict` only: every shot was taken, but one has page errors or failed requests; 129, 130, 143 stopped by hang-up, Ctrl-C,
terminate (no part file left).

The window and the command line start from the defaults in `src/switches.js`.

`--describe` answers first (before any work, no browser started), schema `ponderdev.cli-describe/1`. Its
`network` is an object: `{ fetches: true, scope: 'the address you give, and what that page itself loads', local: 'a local file loads offline; --offline refuses any public address', file: 'src/shoot-electron.cjs' }`.

## 8. Family hints

`--describe` carries `related: [{ name: 'justpeek', why: 'how the link looks when shared' }]`; the
window shows it as the hint to Just Peek. Peek's own hint to Shots is its side.

## 9. Open

- The shooter's hidden windows (`src/shoot-electron.cjs`) do not use the kit's frame, so `tool-check` checks 11
  and 20 name that file. They are never shown. A declared exception is needed, like the network one (PLAN.md).
- Compare of "the same address at two times" has no command line form yet, only `composeCompare` on two
  pictures (PLAN.md, decision 4).
- From the window: `parseList(text, opts)` returns the targets array itself, with no `name` yet, not
  `{ targets, errors }` (errors go into `opts.errors`). `resolveInputs` names. The window passes typed lines through
  `resolveInputs(['-'], { stdin })` so names stay unique across typed lines and files.
- From the window: in a run result, `file` on a shot or composite is a base name relative to `folder`, not an
  absolute path; `of` on a `sheet` is base names, on a `compare` it is the shots' `file` values. The window joins
  them with `folder`. Section 5 should say so.
- From the window: `engine.writeNew(folder, name, bytes)` is exported and used for the side by side pictures made
  when the same pages are taken again. Worth listing in section 4.
