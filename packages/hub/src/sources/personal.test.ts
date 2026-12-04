/**
 * The personal-data check: what it counts (many emails or phone numbers, any ID, card or bank number with a valid
 * check digit), what it lets pass (a signature line, a date, a long id), and that it says counts, never values.
 */
import { describe, expect, it } from 'vitest';
import { findPersonalData, ibanValid, luhn } from './personal.ts';

describe('the personal-data check', () => {
  it('finds Social Security, card and bank account numbers at once', () => {
    expect(findPersonalData('Employee SSN: 123-45-6789.').summary).toBe('1 Social Security number');
    expect(findPersonalData('Card 4111 1111 1111 1111 exp 12/29').summary).toBe('1 card number');
    expect(findPersonalData('Pay to GB82 WEST 1234 5698 7654 32 by Friday.').summary).toBe('1 bank account number (IBAN)');
  });

  it('counts emails and phone numbers only when there are many', () => {
    expect(findPersonalData('Questions? Write to hr@example.com.').summary).toBeUndefined();
    const roster = ['ann@example.com', 'bo@example.com', 'cy@example.com'].join('\n');
    expect(findPersonalData(roster).summary).toBe('3 email addresses');
    const phones = 'Call 555-123-4567, 555-987-6543 or (212) 555-0199.';
    expect(findPersonalData(phones).summary).toBe('3 phone numbers');
  });

  it('lets ordinary text pass and never repeats a value', () => {
    expect(findPersonalData('Overtime is paid at 1.5x from 2026-01-01; order 1234567890123 shipped.').summary).toBeUndefined();
    expect(findPersonalData('Card 4111 1111 1111 1112 (not a real one)').summary).toBeUndefined();
    expect(findPersonalData('SSN 123-45-6789').summary).not.toContain('6789');
  });

  it('checks card and IBAN check digits', () => {
    expect(luhn('4111111111111111')).toBe(true);
    expect(luhn('4111111111111112')).toBe(false);
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('GB83 WEST 1234 5698 7654 32')).toBe(false);
  });
});
