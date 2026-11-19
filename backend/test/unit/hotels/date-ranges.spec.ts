import {
  anyRangeContainsNight,
  expandNights,
  findOverlap,
  findSelfOverlap,
  isCalendarDate,
  isOpenOn,
  isValidRange,
  nightCount,
  rangeContainsNight,
  rangesOverlap,
  sortRanges,
} from '../../../src/modules/hotels/date-ranges';

const r = (from: string, to: string) => ({ from, to });

describe('hotel date ranges: [from, to), from inclusive, to exclusive (HTL-04, OQ-9)', () => {
  describe('isCalendarDate', () => {
    it.each(['2026-12-01', '2028-02-29', '2026-01-31'])('accepts %s', (value) => {
      expect(isCalendarDate(value)).toBe(true);
    });
    it.each(['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '26-12-01', '2026-1-1', '', 'tomorrow'])(
      'rejects %p (a real calendar date only; 30 February is not rolled into March)',
      (value) => {
        expect(isCalendarDate(value)).toBe(false);
      },
    );
    it('rejects non-strings', () => {
      expect(isCalendarDate(undefined)).toBe(false);
      expect(isCalendarDate(20261201)).toBe(false);
    });
  });

  describe('isValidRange', () => {
    it('needs real dates with from strictly before to', () => {
      expect(isValidRange(r('2026-12-01', '2026-12-02'))).toBe(true);
      expect(isValidRange(r('2026-12-01', '2026-12-01'))).toBe(false); // zero nights
      expect(isValidRange(r('2026-12-05', '2026-12-01'))).toBe(false);
      expect(isValidRange(r('2026-02-30', '2026-03-05'))).toBe(false);
    });
  });

  describe('rangesOverlap', () => {
    it('detects partial, contained and identical overlaps', () => {
      expect(rangesOverlap(r('2026-12-01', '2026-12-10'), r('2026-12-05', '2026-12-15'))).toBe(true);
      expect(rangesOverlap(r('2026-12-01', '2026-12-31'), r('2026-12-10', '2026-12-12'))).toBe(true);
      expect(rangesOverlap(r('2026-12-01', '2026-12-10'), r('2026-12-01', '2026-12-10'))).toBe(true);
    });
    it('ranges that merely touch do not overlap: to is exclusive', () => {
      expect(rangesOverlap(r('2026-12-01', '2026-12-05'), r('2026-12-05', '2026-12-09'))).toBe(false);
      expect(rangesOverlap(r('2026-12-05', '2026-12-09'), r('2026-12-01', '2026-12-05'))).toBe(false);
    });
    it('a one night range overlaps only itself', () => {
      expect(rangesOverlap(r('2026-12-05', '2026-12-06'), r('2026-12-05', '2026-12-06'))).toBe(true);
      expect(rangesOverlap(r('2026-12-05', '2026-12-06'), r('2026-12-06', '2026-12-07'))).toBe(false);
      expect(rangesOverlap(r('2026-12-05', '2026-12-06'), r('2026-12-04', '2026-12-05'))).toBe(false);
    });
    it('disjoint ranges do not overlap', () => {
      expect(rangesOverlap(r('2026-12-01', '2026-12-03'), r('2026-12-20', '2026-12-25'))).toBe(false);
    });
    it('is symmetric', () => {
      const a = r('2026-12-01', '2026-12-10');
      const b = r('2026-12-09', '2026-12-20');
      expect(rangesOverlap(a, b)).toBe(rangesOverlap(b, a));
    });
  });

  describe('findOverlap / findSelfOverlap', () => {
    const existing = [r('2026-12-01', '2026-12-10'), r('2026-12-20', '2026-12-31')];
    it('returns the clashing range', () => {
      expect(findOverlap(r('2026-12-08', '2026-12-12'), existing)).toEqual(existing[0]);
      expect(findOverlap(r('2026-12-10', '2026-12-20'), existing)).toBeUndefined(); // fills the gap exactly
    });
    it('finds a pair inside one list', () => {
      expect(findSelfOverlap([r('2026-12-01', '2026-12-10'), r('2026-12-10', '2026-12-12')])).toBeUndefined();
      expect(
        findSelfOverlap([r('2026-12-01', '2026-12-10'), r('2026-12-20', '2026-12-25'), r('2026-12-09', '2026-12-11')]),
      ).toEqual([r('2026-12-01', '2026-12-10'), r('2026-12-09', '2026-12-11')]);
    });
  });

  describe('nights', () => {
    it('a range has one night per date from inclusive to exclusive', () => {
      expect(expandNights('2026-12-01', '2026-12-04')).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
      expect(expandNights('2026-12-01', '2026-12-01')).toEqual([]);
      expect(nightCount('2026-12-01', '2026-12-04')).toBe(3);
    });
    it('counts across month and year ends and a leap day', () => {
      expect(expandNights('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
      expect(expandNights('2028-02-28', '2028-03-01')).toEqual(['2028-02-28', '2028-02-29']);
    });
    it('is not shifted by a DST change (calendar dates have no zone)', () => {
      expect(nightCount('2026-03-28', '2026-03-31')).toBe(3);
      expect(nightCount('2026-10-24', '2026-10-27')).toBe(3);
    });
    it('rangeContainsNight honours both bounds', () => {
      const range = r('2026-12-01', '2026-12-05');
      expect(rangeContainsNight(range, '2026-12-01')).toBe(true); // from is inclusive
      expect(rangeContainsNight(range, '2026-12-04')).toBe(true);
      expect(rangeContainsNight(range, '2026-12-05')).toBe(false); // to is exclusive
      expect(rangeContainsNight(range, '2026-11-30')).toBe(false);
      expect(anyRangeContainsNight([r('2026-01-01', '2026-01-02'), range], '2026-12-03')).toBe(true);
    });
  });

  describe('isOpenOn: inside a window and outside every blocked range', () => {
    const room = {
      availability: [r('2026-12-01', '2027-01-01')],
      blocked: [r('2026-12-10', '2026-12-12')],
    };
    it('is open inside a window', () => expect(isOpenOn(room, '2026-12-05')).toBe(true));
    it('is closed on a blocked night', () => {
      expect(isOpenOn(room, '2026-12-10')).toBe(false);
      expect(isOpenOn(room, '2026-12-11')).toBe(false);
      expect(isOpenOn(room, '2026-12-12')).toBe(true); // block ends exclusive
    });
    it('is closed outside every window, and with no windows at all', () => {
      expect(isOpenOn(room, '2026-11-30')).toBe(false);
      expect(isOpenOn(room, '2027-01-01')).toBe(false);
      expect(isOpenOn({ availability: [], blocked: [] }, '2026-12-05')).toBe(false);
    });
  });

  it('sortRanges returns a sorted copy and leaves the input alone', () => {
    const input = [r('2026-12-20', '2026-12-25'), r('2026-12-01', '2026-12-05')];
    expect(sortRanges(input).map((x) => x.from)).toEqual(['2026-12-01', '2026-12-20']);
    expect(input[0].from).toBe('2026-12-20');
  });
});
