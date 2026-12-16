# The Gate B vertical suite

`npm run e2e:vertical` is the only green signal `PLAN.md` 4.1 accepts. It runs
against a fresh `travel_e2e` database with `ENABLE_SCHEDULER=false`, so the hold
sweep cannot expire inventory mid-spec.

| # | Spec | Owner | File |
|---|---|---|---|
| 1 | register, then login sets httpOnly cookies | P1 | `01-auth-cookies.e2e-spec.ts` |
| 2 | one-way search returns priced cabins | P4 | `02-search.e2e-spec.ts` |
| 3 | hold three seats | P4 | `03-hold.e2e-spec.ts` |
| 4 | 21 parallel holds on five seats yields five, counter invariant holds | P4 | `04-hold-race.e2e-spec.ts` |
| 5 | complete the booking, then `POST /api/payments` returns a PaymentIntent | P4 + P7 | `05-payment-intent.e2e-spec.ts` |
| 6 | the webhook confirms from a locally signed payload | P7 | `06-webhook.e2e-spec.ts` |
| 7 | confirm leaves `available = capacity - booked - held` | P4 | `07-counters.e2e-spec.ts` |
| 8 | payment before policy acceptance is refused | P7 | `08-policy.e2e-spec.ts` |
| 9 | cancel refunds per tier | P7 | `09-refund.e2e-spec.ts` |
| 10 | list and detail, the e-ticket PDF, the completion guards and the hold refusals | P4 | `10-booking-lifecycle.e2e-spec.ts` |
| 11 | suspended moderator takes effect immediately and appears in the notification inbox | P2 | `02-p2-suspension-notification.e2e-spec.ts` |

Keep every spec hand-owned. If each lane writes its own, "green" means eight
different things. The suite must exit 0 on `develop`; the run summary goes into
the Gate B issue.