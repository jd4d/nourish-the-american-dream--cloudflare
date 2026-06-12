// Offensive-content blocklist for signature names.
//
// Two lists, matched differently (see validate.js):
//
//   WORDS  — matched as WHOLE normalized tokens. Safe for innocent names that
//            merely *contain* an unlucky substring (Scunthorpe, Cockburn, Dick).
//            Put ordinary profanity here.
//
//   SLURS  — matched as substrings against a compacted (despaced, letters-only)
//            form, to defeat spacing/punctuation evasion ("n i g g e r").
//            Reserve this for severe slurs where aggressive matching is worth
//            the small false-positive risk. Keep it tight.
//
// These are STARTER lists — expand from a maintained word list before launch.
// Everything here is already lowercased + accent-stripped to match normalize().

export const WORDS = new Set([
  "fuck", "fuk", "fck", "shit", "shyt", "bitch", "bastard", "asshole",
  "ass", "arse", "cock", "prick", "pussy", "cunt", "twat",
  "wanker", "bollocks", "damn", "crap", "douche", "slut", "whore",
  "piss", "tit", "tits", "boob", "boobs", "penis", "vagina", "sex",
  "porn", "nazi", "hitler", "rape", "rapist",
]);

export const SLURS = [
  // Severe slurs (substring match on the compacted form). Expand as needed.
  /nigger/, /nigga/, /faggot/, /retard/, /spic/, /chink/, /kike/,
  /wetback/, /tranny/, /coon/, /gook/, /paki/,
];
