import { AppError } from '../../../src/common/errors/app-error';
import { CLOCK_TIME, assertValidTiers, sortTiers } from '../../../src/modules/hotels/hotel-policy';

function failure(fn: () => void): AppError {
  try {
    fn();
  } catch (error) {
    return error as AppError;
  }
  throw new Error('expected a failure');
}

describe('hotel cancellation policy (HTL-09, HTL-10)', () => {
  describe('CLOCK_TIME', () => {
    it.each(['00:00', '09:30', '12:00', '14:00', '23:59'])('accepts %s', (value) => {
      expect(CLOCK_TIME.test(value)).toBe(true);
    });
    it.each(['24:00', '12:60', '9:30', '12:0', '1200', '12:00:00', '', 'noon', '7pm'])('rejects %p', (value) => {
      expect(CLOCK_TIME.test(value)).toBe(false);
    });
  });

  describe('assertValidTiers', () => {
    it('accepts unique thresholds with 0-100 refunds, and an empty list', () => {
      expect(() =>
        assertValidTiers([
          { daysBefore: 14, refundPercent: 100 },
          { daysBefore: 7, refundPercent: 50 },
          { daysBefore: 0, refundPercent: 0 },
        ]),
      ).not.toThrow();
      expect(() => assertValidTiers([])).not.toThrow();
    });

    it('rejects a duplicate daysBefore with VALIDATION_FAILED naming it', () => {
      const error = failure(() =>
        assertValidTiers([
          { daysBefore: 7, refundPercent: 50 },
          { daysBefore: 7, refundPercent: 25 },
        ]),
      );
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.statusCode).toBe(400);
      expect(error.details).toEqual([
        { field: 'cancellationTiers[1].daysBefore', issue: '7 is used by another tier' },
      ]);
    });

    it.each([-1, 1.5, Number.NaN])('rejects daysBefore %p', (daysBefore) => {
      const error = failure(() => assertValidTiers([{ daysBefore, refundPercent: 50 }]));
      expect(error.details).toEqual([
        { field: 'cancellationTiers[0].daysBefore', issue: 'must be an integer of 0 or more' },
      ]);
    });

    it.each([-1, 101, 50.5])('rejects refundPercent %p', (refundPercent) => {
      const error = failure(() => assertValidTiers([{ daysBefore: 3, refundPercent }]));
      expect(error.details).toEqual([
        { field: 'cancellationTiers[0].refundPercent', issue: 'must be an integer from 0 to 100' },
      ]);
    });

    it('accepts the inclusive bounds 0 and 100', () => {
      expect(() =>
        assertValidTiers([
          { daysBefore: 0, refundPercent: 0 },
          { daysBefore: 1, refundPercent: 100 },
        ]),
      ).not.toThrow();
    });

    it('reports every problem at once', () => {
      const error = failure(() =>
        assertValidTiers([
          { daysBefore: 5, refundPercent: 150 },
          { daysBefore: 5, refundPercent: 10 },
          { daysBefore: -2, refundPercent: 10 },
        ]),
      );
      expect(error.details).toHaveLength(3);
    });
  });

  it('sortTiers puts the longest notice first and leaves the input alone', () => {
    const input = [
      { daysBefore: 1, refundPercent: 0 },
      { daysBefore: 14, refundPercent: 100 },
      { daysBefore: 7, refundPercent: 50 },
    ];
    expect(sortTiers(input).map((tier) => tier.daysBefore)).toEqual([14, 7, 1]);
    expect(input[0].daysBefore).toBe(1);
  });
});
