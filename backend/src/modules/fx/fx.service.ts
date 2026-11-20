import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JobLeaseService } from '../../common/leases/job-lease.service';
import { ExchangeRate } from '../../database/schemas/exchange-rate.schema';
import { CurrencyService } from '../reference/currency.service';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const CALENDAR_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

export interface RatesSnapshot {
  date: string;
  base: string;
  rates: Record<string, number>;
  fetchedAt: Date;
}

export interface Conversion {
  amountMinor: number;
  rate: number;
  rateDate: string;
}

/**
 * ITN-18's cache lives here and nowhere else (PLAN.md 2, P8 consumes it).
 *
 * One fetch per day, keyed `{date, base}` (`YYYY-MM-DD`); the read path
 * refreshes on demand under a single-flight lock + distributed lease when the
 * cache is older than 24 hours, preserves per-code cached rates when any
 * supported code is missing from the upstream response, falls back to the last
 * cached row on outage, and returns null rather than inventing a rate when no
 * cache exists.
 */
@Injectable()
export class FxService {
  private readonly logger = new Logger(FxService.name);
  private inFlightRefresh?: Promise<void>;
  private lastFailureAt = 0;

  constructor(
    @InjectModel('ExchangeRate') private readonly rates: Model<ExchangeRate>,
    private readonly currencies: CurrencyService,
    private readonly leases: JobLeaseService,
    private readonly config: ConfigService,
  ) {}

  /** Latest cached snapshot, refreshing once a day under the job lease. */
  async getRates(): Promise<RatesSnapshot | null> {
    const latest = await this.latest();
    if (latest && isFresh(latest)) {
      return latest;
    }

    try {
      await this.refreshIfStale();
    } catch (error) {
      this.logger.warn(`FX refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    return this.latest();
  }

  /** Rate from one supported currency to another, or null when unavailable. */
  async getRate(fromCode: string, toCode: string): Promise<{ rate: number; date: string } | null> {
    const from = fromCode.toUpperCase();
    const to = toCode.toUpperCase();
    if (from === to) {
      return { rate: 1, date: new Date().toISOString().slice(0, 10) };
    }

    const snapshot = await this.getRates();
    const rate = snapshot ? crossRate(snapshot.rates, from, to) : null;
    if (!snapshot || rate === null) return null;
    return { rate, date: snapshot.date };
  }

  /**
   * Convert minor units at the cached daily rate. The per-currency exponent is
   * applied on both sides, so a JPY amount is not multiplied by 100.
   */
  async convert(amountMinor: number, fromCode: string, toCode: string): Promise<Conversion | null> {
    const quote = await this.getRate(fromCode, toCode);
    if (!quote) return null;
    return {
      amountMinor: this.currencies.convertMinor(amountMinor, fromCode, toCode, quote.rate),
      rate: quote.rate,
      rateDate: quote.date,
    };
  }

  /** One fetch per day; coalesced locally and guarded by the DB lease across machines. */
  async refreshIfStale(): Promise<void> {
    const latest = await this.latest();
    if (latest && isFresh(latest)) return;
    if (Date.now() - this.lastFailureAt < FAILURE_COOLDOWN_MS) return;

    if (this.inFlightRefresh) {
      await this.inFlightRefresh;
      return;
    }

    this.inFlightRefresh = this.runLeasedRefresh().finally(() => {
      this.inFlightRefresh = undefined;
    });
    await this.inFlightRefresh;
  }

  private async runLeasedRefresh(): Promise<void> {
    await this.leases.runIfAcquired('fx_daily', LEASE_MS, async () => {
      // Another machine may have refreshed between the check and the lease.
      const current = await this.latest();
      if (current && isFresh(current)) return;

      const codes = await this.currencies.getSupportedCodes();
      const snapshot = await this.fetchRates(codes);
      if (!snapshot) {
        this.lastFailureAt = Date.now();
        this.logger.warn('FX provider returned no usable rates; keeping the last cache.');
        return;
      }
      this.lastFailureAt = 0;

      // Per PLAN.md section 6: any listed code missing from the upstream answer
      // keeps its last cached rate rather than disappearing from the snapshot.
      const mergedRates = mergeRates(codes, snapshot.rates, current?.rates);

      await this.rates
        .updateOne(
          { date: snapshot.date, base: snapshot.base },
          { $set: { rates: mergedRates, fetchedAt: snapshot.fetchedAt } },
          { upsert: true },
        )
        .exec();
    });
  }

  private async latest(): Promise<RatesSnapshot | null> {
    const base = (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase();
    const doc = await this.rates.findOne({ base }).sort({ date: -1, fetchedAt: -1 }).lean().exec();
    if (!doc) return null;
    return {
      date: normaliseDate(doc.date, new Date(doc.fetchedAt)),
      base: doc.base,
      rates: extractRatesRecord(doc.rates),
      fetchedAt: new Date(doc.fetchedAt),
    };
  }

  private async fetchRates(codes: string[]): Promise<RatesSnapshot | null> {
    const base = (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase();
    const apiBase = this.config.get<string>('FX_API_BASE') ?? 'https://api.fxratesapi.com';
    const apiKey = this.config.get<string>('FX_API_KEY');
    const url = new URL('/latest', apiBase);
    url.searchParams.set('base', base);
    if (codes.length > 0) url.searchParams.set('currencies', codes.join(','));
    if (apiKey) url.searchParams.set('api_key', apiKey);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        this.logger.warn(`FX provider answered ${response.status}.`);
        return null;
      }

      const body = parseFxPayload(await response.json());
      if (!body) return null;

      const rates: Record<string, number> = {};
      for (const code of codes) {
        const value = body.rates[code];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          rates[code] = value;
        }
      }
      if (Object.keys(rates).length === 0) return null;

      const fetchedAt = new Date();
      return {
        date: normaliseDate(body.date, fetchedAt),
        base: (body.base ?? base).toUpperCase(),
        rates,
        fetchedAt,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function crossRate(rates: Record<string, number>, from: string, to: string): number | null {
  if (from === to) return 1;
  const fromRate = rates[from];
  const toRate = rates[to];
  if (!fromRate || !toRate) return null;
  const rate = toRate / fromRate;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function isFresh(snapshot: RatesSnapshot): boolean {
  return Date.now() - snapshot.fetchedAt.getTime() < CACHE_TTL_MS;
}

function normaliseDate(rawDate: unknown, fallback: Date): string {
  if (typeof rawDate === 'string') {
    const match = CALENDAR_DATE_PREFIX.exec(rawDate.trim());
    if (match) return match[0];
  }
  return fallback.toISOString().slice(0, 10);
}

function mergeRates(
  codes: string[],
  fresh: Record<string, number>,
  previous?: Record<string, number>,
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const code of codes) {
    const value = fresh[code] ?? previous?.[code];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      merged[code] = value;
    }
  }
  return merged;
}

function extractRatesRecord(raw: unknown): Record<string, number> {
  if (raw instanceof Map) {
    const result: Record<string, number> = {};
    for (const [key, value] of raw.entries()) {
      if (typeof key === 'string' && typeof value === 'number' && Number.isFinite(value)) {
        result[key] = value;
      }
    }
    return result;
  }
  if (typeof raw === 'object' && raw !== null) {
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        result[key] = value;
      }
    }
    return result;
  }
  return {};
}

function parseFxPayload(raw: unknown): {
  date?: string;
  base?: string;
  rates: Record<string, unknown>;
} | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.success === false) return null;
  if (typeof record.rates !== 'object' || record.rates === null || Array.isArray(record.rates)) {
    return null;
  }
  return {
    date: typeof record.date === 'string' ? record.date : undefined,
    base: typeof record.base === 'string' ? record.base : undefined,
    rates: record.rates as Record<string, unknown>,
  };
}
