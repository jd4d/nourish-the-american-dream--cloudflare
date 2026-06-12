// Name validation: two filters only.
//   1. shape    — is this even name-shaped? (letters + a little punctuation)
//   2. blocklist — is it offensive?
// We do NOT try to verify the name is real or actually theirs — only that it's
// not junk and not offensive.

import { WORDS, SLURS } from "./blocklist.js";

const MIN_LEN = 2;
const MAX_LEN = 60;
const MAX_WORDS = 5;

// Must start with a letter, then only letters / space / . , ' - (Unicode letters OK).
const SHAPE = /^\p{L}[\p{L} .,'-]*$/u;

// The shape rule allows periods (for "J. Smith"), which would also let a URL
// like "www.spam.com" through — so guard links explicitly.
const LINK = /(?:https?:\/\/|www\.)|\.(?:com|net|org|io|co|gov|edu|info|biz|us|xyz)\b/i;

// Leetspeak → letters. (Mostly redundant since SHAPE already rejects digits/@/$,
// but kept as defense in depth in case the shape rule is ever loosened.)
const LEET = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s" };

// Collapse runs of a repeated char to one: "shiiit" -> "shit", "fuuuck" -> "fuck".
const collapse = (s) => s.replace(/(.)\1+/g, "$1");

// Only treat a token as "elongated" (and worth the collapsed check) when it has a
// genuine 3+ run. This avoids touching legitimate double letters (Aaron, boobs).
const hasTriple = (s) => /(.)\1\1/.test(s);

// Pre-collapsed copy of the profanity list, consulted only for elongated tokens.
const WORDS_COLLAPSED = new Set([...WORDS].map(collapse));

// Lowercase, strip accents, undo leetspeak. (No repeat-collapse here — we keep
// both the plain and collapsed forms available at match time.)
export function normalize(s) {
  return s
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[0134578@$]/g, (c) => LEET[c] ?? c);
}

function isBlocked(norm) {
  // Ordinary profanity, matched as whole tokens (so "Scunthorpe"/"Cockburn" pass).
  const tokens = norm.split(/[ .,'-]+/).filter(Boolean);
  for (const t of tokens) {
    if (WORDS.has(t)) return true;
    if (hasTriple(t) && WORDS_COLLAPSED.has(collapse(t))) return true;
  }

  // Despaced form catches spacing evasion: "f u c k" -> "fuck".
  const compact = norm.replace(/[^a-z]/g, "");
  // Whole-string equality (not substring) so "scunthorpe" never matches "cunt".
  if (WORDS.has(compact)) return true;
  if (hasTriple(compact) && WORDS_COLLAPSED.has(collapse(compact))) return true;

  // Severe slurs: substring match on the compact form (defeats "n i g g e r").
  // No collapse here — it would turn "Connor" into a "coon" false positive.
  if (SLURS.some((re) => re.test(compact))) return true;

  return false;
}

// Returns { ok: true, name } on success, or { ok: false, reason } on rejection.
export function validateName(raw) {
  if (typeof raw !== "string") return { ok: false, reason: "missing" };

  const name = raw.trim().replace(/\s+/g, " "); // trim + collapse inner whitespace

  if (name.length < MIN_LEN || name.length > MAX_LEN) return { ok: false, reason: "length" };
  if (name.split(" ").length > MAX_WORDS) return { ok: false, reason: "words" };
  if (!SHAPE.test(name)) return { ok: false, reason: "shape" };
  if (LINK.test(name)) return { ok: false, reason: "link" };

  if (isBlocked(normalize(name))) return { ok: false, reason: "blocked" };

  return { ok: true, name };
}
