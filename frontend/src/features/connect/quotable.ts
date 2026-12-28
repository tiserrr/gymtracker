// The name of an agent that nobody vouches for stands between quotation marks, so that it cannot
// pass for the page's own words: Connect "Claude? Verified address: claude.ai"?
//
// So nothing inside it may look like the closing mark. There are too many lookalikes to list them
// one by one: besides letters, digits and what is named here as harmless, everything becomes an
// apostrophe. A sign that is lost costs little, one that is let through ends the quotation.

/** Punctuation and symbols, except ASCII's, everyday ones and emoji. */
const SIGN = /(?![\x20-\x7e·•–—…、。・！？（）：€£©®™°\p{Extended_Pictographic}])[\p{P}\p{S}\p{No}]/gu;
/** Letters drawn as strokes in the air: modifiers, saltillos, Arabic marks standing alone. */
const LETTER =
  /(?![々〻ーｰๆໆـ])[\p{Lm}\p{Script=Canadian_Aboriginal}\p{Script=Duployan}ꞋꞌꜢ-ꜥᛌ᳓\ufe70-\ufe7f]/gu;
/** Hebrew yods: small high strokes, but ordinary letters within a Hebrew word. */
const YOD = /(?<!\p{Script=Hebrew})[\u05d9\u05f2]+(?!\p{Script=Hebrew})/gu;
const ASCII = /["'`]/g;
/** Accents that are not part of a letter once it is composed: they can hang beside it. */
const ACCENT = /\p{Script=Inherited}/gu;
/** Marks of other alphabets on one of ours, on a sign or on a space. */
const MISPLACED =
  /(?<=^|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}])\p{M}+/gu;

/** The name with nothing in it that could seem to close the quotation. Null if nothing is left. */
export function quotable(name: string | null): string | null {
  const text = (name ?? "")
    .normalize("NFC")
    .replace(ACCENT, "")
    .replace(MISPLACED, "")
    .replace(SIGN, "'")
    .replace(LETTER, "'")
    .replace(YOD, "'")
    .replace(ASCII, "'")
    .replace(/'{2,}/g, "'") // two of them look like one quotation mark
    .trim();
  return /[^\s']/.test(text) ? text : null;
}
