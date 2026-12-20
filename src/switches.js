'use strict';

/*
 * The open choices of Just Shots, each in one place (SWITCHES.md says what
 * each one asks and how to flip it). Pure data, no require: the window loads
 * this file as a plain script, and the command line and main require it.
 *
 * A choice a person might really want either way is also a window setting and
 * a command line flag; this file holds the default those start from.
 */

const switches = {
  // The network exception: how far a page may reach once it is loaded.
  //   'inward-rule'  the address given and what that page loads; a public page
  //                  may not reach a private address (built, the default)
  // Narrower forms are per-run switches on top of it: --offline (window:
  // "Only pages on this computer") and --allow <hosts> (command line only).
  NETWORK: 'inward-rule',
  OFFLINE: false,

  // Where the pictures go when the person did not name a folder.
  //   'shots'   a folder called "shots" (built, the default): in the folder
  //             the person picks (window), or in the current folder (command line)
  //   'family'  the family's rule beside a local file: "<page name> (shots)",
  //             " 2" if taken. An address still goes to "shots".
  FOLDER_NAMING: 'shots',
  FOLDER_WORD: 'shots',
  FOLDER_NAMINGS: ['shots', 'family'],
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = switches;
} else if (typeof window !== 'undefined') {
  window.justshotsSwitches = switches;
}
