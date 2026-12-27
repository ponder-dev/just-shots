/* PonderDev kit 1.9.0, built from kit/src. Do not edit: run bin/kit-sync. */
'use strict';
/*
 * kit, for a tool that repeats an address (in a message, a result line or a
 * picture): the same address with a name and password in it, and the value of
 * anything called a token, password, secret, session, signature, auth or API
 * key, written as ***. A plain "key" has ordinary meanings and is shown, unless
 * its value looks like a real key, which is hidden whatever it is called.
 *
 * For an address, not for a file's path: a tool that also takes files asks
 * first which one it has.
 */
const SECRET = /([?&#;](?:[\w.-]*(?:token|secret|password|passwd|signature)|(?:[\w.-]*[_.-])?(?:api_?key|access_?key|pwd|pass|auth|jwt|sig|sid|session(?:_?id)?))=)[^&#;]+/gi;
// The keys of Google, OpenAI and Anthropic, Stripe, GitHub and Slack. The [u] is only
// there so that this line is not itself taken for a key by a search for them.
const KEY = /([?&#;][^=&#;]*=)(?:AIza[\w-]{35}|sk-[\w-]{16,}|[sprw]k_(?:live|test)_\w{10,}|gh[a-z]_\w{20,}|gith[u]b_pat_\w{20,}|xox[a-z]-[\w-]{10,})(?=$|[&#;])/g;

function hideSecrets(address) {
  return String(address)
    // Up to the @ before the page's path, with a space or a # in the password too.
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*:[^/]*@(?=[^/?#@]+(?:[/?#]|$))/i, '$1***@')
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/?#:]+@/i, '$1***@')
    .replace(/^[^/?#:\s]+:[^/\s]+@(?=[^/?#@]+(?:[/?#]|$))/, '***@')
    .replace(SECRET, '$1***')
    .replace(KEY, '$1***');
}

module.exports = { hideSecrets };
