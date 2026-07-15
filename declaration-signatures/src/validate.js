// Name validation: two filters only.
//   1. shape    — is this even name-shaped? (letters + a little punctuation)
//   2. blocklist — is it offensive?
// We do NOT try to verify the name is real or actually theirs — only that it's
// not junk and not offensive.

import { WORDS, ROOTS, SLURS } from "./blocklist.js";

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
    // Unambiguous roots, substring within the token: catches "fucking", "shitty".
    const ct = collapse(t);
    if (ROOTS.some((r) => t.includes(r) || ct.includes(r))) return true;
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

// ── Optional free-text title ("CEO of n8n", "Future Astronaut", "Mom of three") ──
// Same offensive filter as names, but a looser shape: numbers + a little more
// punctuation are allowed (a name is a name; a title can be a phrase).
const TITLE_MAX = 80;
// Letters, numbers, space, and . , ' & ( ) @ / -  (hyphen last so it's literal).
const TITLE_SHAPE = /^[\p{L}\p{N} .,'&()@/-]+$/u;

// Returns { ok: true, title } where title may be null (absent/blank is allowed),
// or { ok: false, reason } on rejection.
export function validateTitle(raw) {
  if (raw == null) return { ok: true, title: null };
  if (typeof raw !== "string") return { ok: false, reason: "title_type" };

  const title = raw.trim().replace(/\s+/g, " ");
  if (title === "") return { ok: true, title: null };

  if (title.length > TITLE_MAX) return { ok: false, reason: "title_length" };
  if (!TITLE_SHAPE.test(title)) return { ok: false, reason: "title_shape" };
  if (LINK.test(title)) return { ok: false, reason: "title_link" };

  // normalize() undoes leetspeak, so numbers can't be used to smuggle profanity
  // ("5h1t" -> "shit"). Whole-token matching keeps "Bass Player"/"Class of 99" safe.
  if (isBlocked(normalize(title))) return { ok: false, reason: "title_blocked" };

  return { ok: true, title };
}

// ── ZIP (US) — required at the worker level, stored nullable in D1 ──
// Internal-only field (never shown on the wall), so no blocklist — just shape.
const ZIP_SHAPE = /^\d{5}(-\d{4})?$/;

// Returns { ok: true, zip } or { ok: false, reason }. Unlike title/org this is
// REQUIRED, so a missing/blank value is a rejection.
export function validateZip(raw) {
  if (typeof raw !== "string") return { ok: false, reason: "zip_missing" };
  const zip = raw.trim();
  if (zip === "") return { ok: false, reason: "zip_missing" };
  if (!ZIP_SHAPE.test(zip)) return { ok: false, reason: "zip_shape" };
  return { ok: true, zip };
}

// ── Optional free-text organization ("Acme Inc", "PTA of Lincoln Elementary") ──
// Same filter/shape as a title; internal-only but still blocklist-checked to keep
// the stored data clean. Returns { ok: true, org } where org may be null.
const ORG_MAX = 80;

export function validateOrg(raw) {
  if (raw == null) return { ok: true, org: null };
  if (typeof raw !== "string") return { ok: false, reason: "org_type" };

  const org = raw.trim().replace(/\s+/g, " ");
  if (org === "") return { ok: true, org: null };

  if (org.length > ORG_MAX) return { ok: false, reason: "org_length" };
  if (!TITLE_SHAPE.test(org)) return { ok: false, reason: "org_shape" };
  if (LINK.test(org)) return { ok: false, reason: "org_link" };

  if (isBlocked(normalize(org))) return { ok: false, reason: "org_blocked" };

  return { ok: true, org };
}
