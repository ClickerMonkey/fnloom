/**
 * The personal-data check a context source runs on each file's text before importing it: a cheap detector (no model)
 * for what most often should not become shared context: email addresses, phone numbers, US Social Security numbers,
 * payment card numbers (with their check digit) and IBANs. It says what it found in words ("2 email addresses, 1 card
 * number"), never the values. A source set to `hold` keeps such a file out until a person lets it in or excludes it;
 * `flag` imports it and marks it.
 *
 * It errs toward a few findings that matter rather than many that don't: one email address in a long document is how
 * documents are signed, so emails and phone numbers count only from `MANY` of them; ID and card numbers count at once.
 */

/** How many emails or phone numbers make a finding (a signature line has one or two). */
const MANY = 3;
/** The most text the check reads (characters): a huge file is judged by its start. */
const READ_MAX = 2_000_000;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// a phone number: an optional country code, then 9 to 12 digits in groups (not a date, not a long id)
const PHONE = /(?<![\d-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?)?\d{3,4}[ .-]\d{3,4}(?:[ .-]\d{2,4})?(?![\d-])/g;
const SSN = /(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)/g;
const CARD = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g;

/** Whether a run of digits passes the Luhn check (payment cards). */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

/** Whether an IBAN's check digits are right (mod 97). */
export function ibanValid(text: string): boolean {
  const iban = text.replace(/ /g, '');
  const moved = `${iban.slice(4)}${iban.slice(0, 4)}`;
  let rest = 0;
  for (const c of moved) {
    const value = /[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c;
    for (const digit of value) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** What the check found: counts by kind, and the line a person reads. */
export interface PersonalFindings {
  readonly emails: number;
  readonly phones: number;
  readonly ids: number;
  readonly cards: number;
  readonly ibans: number;
  /** In words, or undefined when nothing counts. */
  readonly summary: string | undefined;
}

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** Look for personal data in a text. */
export function findPersonalData(input: string): PersonalFindings {
  const text = input.length > READ_MAX ? input.slice(0, READ_MAX) : input;
  const emails = new Set((text.match(EMAIL) ?? []).map((one) => one.toLowerCase())).size;
  const phones = new Set((text.match(PHONE) ?? []).map((one) => one.replace(/\D/g, '')).filter((digits) => digits.length >= 9 && digits.length <= 13)).size;
  const ids = new Set(text.match(SSN) ?? []).size;
  const cards = new Set((text.match(CARD) ?? []).map((one) => one.replace(/\D/g, '')).filter(luhn)).size;
  const ibans = new Set((text.match(IBAN) ?? []).filter(ibanValid)).size;
  const parts = [
    emails >= MANY ? plural(emails, 'email address', 'email addresses') : '',
    phones >= MANY ? plural(phones, 'phone number', 'phone numbers') : '',
    ids > 0 ? plural(ids, 'Social Security number', 'Social Security numbers') : '',
    cards > 0 ? plural(cards, 'card number', 'card numbers') : '',
    ibans > 0 ? plural(ibans, 'bank account number (IBAN)', 'bank account numbers (IBAN)') : '',
  ].filter((part) => part !== '');
  return { emails, phones, ids, cards, ibans, summary: parts.length === 0 ? undefined : parts.join(', ') };
}
