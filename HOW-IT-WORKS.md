# How Just Shots works

**In.** An address (type or paste), a local HTML file or a site folder (drop or Choose), or a list: several
lines, or a `.txt` with one address or file per line and `#` comments. The command line takes the same three
(`justshots <address|file|list>`), `-` for lines on standard input. Up to 500 pages.

**What it does.**
1. Reads the input into pages and names each one (`example-com_pricing`, or the file's own name).
2. Plans every file it will make: pages, times sizes (phone 390x844 at 3x, tablet 820x1180 at 2x, desktop 1440x900,
   wide 1920x1080, or your own `1280x720@2`), times light and dark. The right pane shows that plan before
   anything is loaded; `--dry-run` prints it.
3. For each picture, opens the page in a hidden browser window of its own (the Chromium inside Electron: no
   download), sandboxed, with the size, the touch screen and `prefers-color-scheme` set, and waits for it to
   settle: loaded, fonts ready, 500 ms with nothing still loading, up to the wait (15 s). Past the wait it
   shoots what is there and says it stopped waiting. An address that never answers at all is a failed shot at the
   wait. A page that answers 400 or more is a failed shot, not a picture of an error page.
4. First screen, a screen part way down (`--scroll`: scrolled to that share of how far the page goes, then shot), or the whole page (cut at 16,000 pixels, and it says so). One part (`--selector`) is the other choice; a scroll does not go with the whole page or one part.
   Before the page's own scripts run it sets the `--storage` keys (and `--storage-light` or `--storage-dark` on top, for that theme) and the `--session` cookies and storage, if you
   gave files. While the page runs it listens for what goes wrong: an uncaught error or a `console.error` line is
   a page error, and a request the page made that answered 400 or more, or never loaded, is a failed request.
   Both are kept on the shot and become notes (`page-errors`, `failed-requests`). Once settled, it waits for
   `--wait-for` to be true if asked, takes the box of `--selector` instead of the screen if asked (first scrolling the element into view and through it, and waiting for the pictures in it, so lazy ones load), and draws a
   `--mark` label on the page.
   **Picking a part in the window.** No live page is shown. The window asks for a picture of the first page at the first size, shows it, and a click on it is scaled back to page pixels and sent to the engine, which loads the page in its hidden window, scrolls the point on screen, asks `document.elementFromPoint`, and builds a short unique selector (`src/pick.js`: an id, else the tag and steadier classes, with `:nth-of-type` where look-alikes are, up through the parents until it matches exactly one thing). The selector is put in a text box and the element outlined on the picture; a selector typed instead is checked the same way, and the window says plainly when it matches nothing. "Wait for something to appear" is `--wait-for` with `document.querySelector(css) !== null`.
5. Draws the contact sheet, and for a compare the side-by-side picture (and a slider page), with the same browser.

**Out.** PNGs named `page_size_scheme[_full].png`, `contact-sheet.png`, `name_..._compare.png` (the page you gave is Before, on the left; `--labels` renames the sides; padding follows the theme; with a storage file the scheme in a name is what the page showed), in a new folder:
`shots` (`shots 2` if taken) in the folder you choose, or in `./shots`. Nothing is overwritten, ever (a taken name
becomes `name 2.png`). The window ends with the family's done line: what was written, Show me the folder, Start
again. The command line's `--json` ends with a line carrying `tool`, `version`, `input`, `fetched`, `outputs`,
`warnings`, `ok`, the keys Preview and Icons share. Exit 0 all done, 1 nothing shot, 2 usage, 3 partly done, 4 (`--strict` only) a page with errors or failed requests.

**What it fetches.** Only the address you name and what that page itself loads (its pictures, styles, scripts,
fonts), all plain reads. A public page may not reach a private or local address; your own `localhost` page may
reach your own network; a local file reads only its own folder and nothing on the network. No cookies kept (except the ones in a `--session` file you name, set for that one shot and dropped with it), no
accounts, no telemetry, no update check, every permission refused. The input row says what happened: "Fetched ...
and N things it loads, from N hosts, 11:42", or "Read from this computer. Nothing was fetched." It never uploads,
never changes a file you gave it, never clicks, and signs in or sends a cookie only from a session file you name, never from the command line. It adds no new kind of request for any of it: the same plain reads of the page you named.

**One gap, said plainly.** The host name is looked up twice: once by the tool to check it is not a private address,
and once by the browser to connect. A hostile name server that answers differently the second time could send a
public page inward. It is left open (SWITCHES.md, 3). Pages shot over the internet are the person's own to name,
and a page's own scripts may talk to whatever hosts the rule lets it reach.

**How it fits with Preview and Icons.** Same address input row, same list file format, so one site list works in
both Preview and Shots. When pictures are done, a line points to "Share cards with Just Preview" (how a link looks
when shared). Hints only point; nothing is launched or handed between the apps. Preview points here for whole-page
pictures.

**The switches** (SWITCHES.md): the network exception (the built form, "Only pages on this computer", `--offline`,
`--allow hosts`), the name of the folder (`shots`, or `<page> (shots)` with `--folder-name family` and a window box),
the double name lookup (left open), one tool or two (two).
