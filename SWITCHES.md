# Just Shots: the switches

Every open choice is built to the default below and can be flipped without new code. The defaults live in
`src/switches.js`. A choice a person might really want either way is a window setting and a command line flag;
otherwise a flag; otherwise a constant. Numbered as in the build-out brief.

## 1. The network exception (first, for the owner)

**The question.** Shots has to load the page it is given, and that page loads its own things. How far may it
reach? The family's other tools never touch the network, so this is a declared exception, in one file
(`src/shoot-electron.cjs`), and `--describe` and `tool-check` say so.

**The options** (numbered as in PLAN.md):

1. Only the address given, nothing the page loads. Useless: pictureless, unstyled pages.
2. The address and any public resource it names; nothing local. A local dev page cannot reach its own API.
3. **The address and what that page itself loads, with the inward rule.** A public page may not reach a private
   or local address; the person's own localhost page may reach its own network; a local file reads its own folder
   and, unless `--allow-local`, nothing around it. No cookies kept, no telemetry, every permission refused.
4. Option 3 plus an allowlist of hosts. The narrowest honest form; a modern page uses a dozen hosts.
5. Option 3 and ask first in the window. The person typed the address, so it asks what they just answered.

**The default: option 3**, the brief's "(b) as built" (PLAN.md's recommendation). Why: 1 and 2 break the job, 5
asks what was answered, 4 is too much work to do every time.

**How to flip it, one step in either direction:**

- Narrower, window and command line: **Only pages on this computer** (setting `offline`) or `--offline`: no public
  address loads at all; local files and servers on this computer still do. The default start of the setting is
  `OFFLINE` in `src/switches.js`.
- Narrowest, command line only: `--allow cdn.example.net,fonts.example.org` is option 4. The page's own host
  (and a redirect of the page itself) is always allowed; any other public host not on the list, or under one that
  is, is refused and listed in the result. Not together with `--offline`.
- A local file loads no public host at all unless `--allow` names it (it has no host of its own). Covered by
  `test/plan.test.cjs` ("a local file loads a public host only when the person named it").
- Wider for local files: `--allow-local` (already there): a local file's page may reach localhost.
- The constant `NETWORK` names the built form (`inward-rule`); it is documentation, there is no option 1, 2 or 5
  to flip to, because none of them was built.

**Tests.** Default (option 3): `test/plan.test.cjs` ("a public page loads public things", "never reaches
inward", "the person's own local page") and `test/safety.test.cjs` (real browser against a local server: the
server saw only the page and what it loads; a local file cannot read its sibling folder or the network).
Offline: `test/plan.test.cjs`, `test/safety.test.cjs` (`--offline` refuses a public address, allows a local
server), `test/window.test.cjs` ("only pages on this computer" refuses an address in the window and says nothing
is fetched). Allowlist, both sides: `test/plan.test.cjs` ("switch network", with a list and without one),
`test/cli.test.cjs` ("--allow takes hosts, and does not go with --offline").

**The footer promise stays true.** Shots sends only a plain GET of the pages named and what they load (a page's
own scripts may send whatever they like to the hosts the rule lets them reach; that is the page, not this tool).
It uploads nothing and changes no file.

## 2. Where the pictures go when no folder is named

**The question.** A run makes a folder. What is it called, and where?

**Options.** `shots`: a folder called "shots" (default). `family`: the family's rule beside a local file:
`<page name> (shots)`, ` 2` if taken; an address still goes to `shots`.

**The default: `shots`**, in the folder the person picks (window: asked at the moment of taking; command line:
the current folder, `./shots`). Why: an address has no folder of its own to sit beside, so one name for every
input is the plainest rule. A run in the window always makes a new folder (`shots 2` if taken), so runs never mix.

**How to flip it.** Window: Where they go, "Name the folder after the page" (setting `folderNaming`). Command
line: `--folder-name family` (or `shots`); `-o` always wins. Default for both: `FOLDER_NAMING` in
`src/switches.js`.

**Tests.** `test/plan.test.cjs` ("switch folder name": both modes, a taken name, an address, `-`, an empty
input), `test/cli.test.cjs` ("switch: the folder name": dry runs of both, `-o`, a bad value),
`test/window.test.cjs` (`shots`, `shots 2`, then `home (shots)`, `home (shots) 2`, all by real runs).

## 3. The name is looked up twice (the DNS gap)

**The question.** The tool resolves a host name to check it is not a private address, then the browser resolves it
again to connect. A hostile name server that answers differently the second time could send a public page inward.

**Built: leave it, say so** (HOW-IT-WORKS.md says it in plain words). No constant: pinning the browser to the
first answer means Chromium's `--host-resolver-rules`, which is an application-wide command line switch set
before the app is ready, not something one shot's window can take. It would be a proxy or a restart of the
shooter per shot, which is not "a constant". If the owner wants it closed, option (c) in PLAN.md (a local proxy
that checks the connected address) is the real fix and is a build, not a switch.

**Tests.** None for the gap itself (it cannot be shown without a hostile name server). The inward rule it backs
is tested both ways in `test/plan.test.cjs` and `test/safety.test.cjs`.

## 4. One tool or two, with Preview

**Two.** Nothing to build and nothing to flip. They share the address input row, the same list file format
(one address per line, `#` comments) and a family hint each way; they do not share code, because each repo is an
island. Merging would make the light tool (Preview reads a head and never needs a browser) carry a browser and
the network exception it does not need.

## Other behaviour that is a constant, not a choice

- Wait limit for a page that never answers: the shot is given up on at the wait the person set (`--wait`, the
  window's Waiting for a page), as a failed shot, `load-failed`; a page that answers and never finishes is shot
  as it is and says `gave-up`. Not a switch: nobody wants to wait longer for nothing.
- What counts as a failed request, a page error and a strict exit: a request that answered 400 or more or never
  loaded, an uncaught error or a `console.error` line; `--strict` exits 4. Not switches: they are what the shot saw,
  and `--strict` is the one flag that makes them fail a run.
- Where on the page is one choice, not a switch: `--scroll` (a screen part way down) does not go with `--full` (the whole page) or `--selector` (one part), and the command line, the engine and the window all refuse the pair in words (`plan.checkWhere`). The window's stops for the slider are 0, 25, 50, 75 and 100 percent (the flag takes any number from 0 to 100). Tests: `test/plan.test.cjs`, `test/pagecheck.test.cjs` ("--scroll"), `test/window.test.cjs` (the Part tab).
- Reduced motion is on in every shot (PLAN.md): a constant in `shoot-electron.cjs`, not offered.
