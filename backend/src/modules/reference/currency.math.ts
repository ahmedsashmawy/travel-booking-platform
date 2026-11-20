import { AppError } from '../../common/errors/app-error';

/** Minor-unit exponents per ISO 4217 code (e.g. JPY=0, KWD=3, USD=2). */
const EXPONENT_CACHE = new Map<string, number>();
const DEFAULT_EXPONENT = 2;
const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/;

export function exponentOf(code: string): number {
  const upper = code.toUpperCase();
  const cached = EXPONENT_CACHE.get(upper);
  if (cached !== undefined) return cached;

  let digits = DEFAULT_EXPONENT;
  if (/^[A-Z]{3}$/.test(upper)) {
    try {
      const resolved = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: upper,
      }).resolvedOptions().maximumFractionDigits;
      if (typeof resolved === 'number' && Number.isInteger(resolved)) {
        digits = resolved;
      }
    } catch {
      digits = DEFAULT_EXPONENT;
    }
  }
  EXPONENT_CACHE.set(upper, digits);
  return digits;
}

export function minorFactor(code: string): number {
  return 10 ** exponentOf(code);
}

/**
 * Exact decimal string in major units -> integer minor units (no floating point).
 * Rejects strings with more fractional digits than the currency supports.
 */
export function toMinor(amount: string, code: string): number {
  const exponent = exponentOf(code);
  const match = DECIMAL_PATTERN.exec(amount.trim());
  if (!match) {
    throw new AppError('VALIDATION_FAILED', 'Amount must be a decimal number.', [
      { field: 'amount', issue: 'must be a valid decimal number' },
    ]);
  }
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > exponent) {
    throw new AppError('VALIDATION_FAILED', 'Too many decimal places for that currency.', [
      { field: 'amount', issue: `at most ${exponent} decimal places allowed for ${code.toUpperCase()}` },
    ]);
  }
  const digits = `${whole}${fraction.padEnd(exponent, '0')}`;
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) {
    throw new AppError('VALIDATION_FAILED', 'Amount is out of range.', [
      { field: 'amount', issue: 'exceeds safe integer minor units' },
    ]);
  }
  return sign === '-' && value !== 0 ? -value : value;
}

/** Integer minor units -> fixed decimal string in major units. */
export function fromMinor(amountMinor: number, code: string): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new AppError('VALIDATION_FAILED', 'Minor amount must be an integer.', [
      { field: 'amountMinor', issue: 'must be a safe integer' },
    ]);
  }
  const exponent = exponentOf(code);
  const sign = amountMinor < 0 ? '-' : '';
  const digits = String(Math.abs(amountMinor));
  if (exponent === 0) return `${sign}${digits}`;
  const padded = digits.padStart(exponent + 1, '0');
  const split = padded.length - exponent;
  return `${sign}${padded.slice(0, split)}.${padded.slice(split)}`;
}

/** Human-readable amount using the per-currency minor-unit exponent (e.g. for PDFs). */
export function formatMinor(amountMinor: number, code: string): string {
  return `${code.toUpperCase()} ${fromMinor(amountMinor, code)}`;
}

/**
 * Convert an amount in minor units of one currency to another.
 * JPY -> USD: 1000 JPY is 1000 major units, not 10.
 */
export function convertMinorUnits(
  amountMinor: number,
  fromCode: string,
  toCode: string,
  rate: number,
): number {
  const from = fromCode.toUpperCase();
  const to = toCode.toUpperCase();
  if (from === to) return amountMinor;
  // Multiply before dividing: 1999 minor USD * 150 / 100 is exactly 2998.5,
  // while (1999 / 100) * 150 drifts to 2998.4999999999995.
  return Math.round((amountMinor * rate * minorFactor(to)) / minorFactor(from));
}
