# Product scope

## Purpose and audience

Sell remote-server capacity to Nigerian and international customers through an
in-house storefront. The upstream infrastructure provider supplies and operates
the servers; our business handles pricing, payments, support and customer
records. Public positioning is anonymous-first, and WHATRDP is presented as a
Cyberise project.

## Current behavior

- Server-rendered live inventory with location, class, term and OS selectors and
  USD pricing.
- Public pages, emails and customer-facing errors do not name the upstream
  infrastructure provider. The legal pages refer to "our infrastructure
  provider" instead. Internal source, docs and history still name it.
- Existing bearer-link orders can display service status and encrypted-at-rest
  credentials. `ACTIVE` orders also expose live power controls (start, reboot,
  graceful shutdown and force-off) with inline confirmation for disruptive
  actions. These links are secrets. Optional customer accounts (D-051) add a
  signed-in order list using emailed one-time codes, but the order link remains
  the credential. Active servers can also be renewed by the customer for any
  advertised term: payment uses the Zeno hosted checkout, and once the webhook
  confirms settlement a durable Workflow renews the supplier service and stores
  the new expiry. The account dashboard offers the same action with an ownership
  check. There is no automatic renewal or stored payment method.
- Provider HMAC verification and authoritative service-status synchronization.
- Conditional payment/provisioning claims, bounded read retries and review
  handling for ambiguous billable requests.
- **Checkout and fulfilment are implemented and enabled in both environments**
  (D-018, D-019, D-032). One staging order was verified end to end and its
  credential email received before production was enabled in the same reviewed
  change that removed the D-024 guard; production was released on 2026-11-02.
  A paid order provisions a server through the durable Workflow. A deleted
  supplier service marks the order `CANCELLED` and clears stored credentials. A
  five-minute bounded reconciliation run re-syncs stuck orders and re-dispatches
  `PAID` fulfilment only while that environment's switch is on (D-020). Checkout
  checks the live supplier balance (plus a configurable renewal reserve) before
  creating an order and fails closed if it cannot be verified (D-021). Checkout
  also preflights supplier capacity with a documented non-billable dry-run quote
  and refuses the sale before any payment when the plan cannot be provisioned,
  for example when it is out of stock (D-042). Checkout
  is rate-limited per client IP and supports Turnstile verification when both
  keys are configured (D-023).

## Intended launch, not completed features

- Zeno crypto checkout with customer-owned wallet delivery, verified and deduped
  notifications, authoritative settlement and charged USD amount matching.
- Ownership checks beyond the accepted bearer-link model (D-022) and restricted
  support/admin tools beyond the operator console.
- Durable outbox/background fulfilment, recovery and shared supplier rate limits.
- Explicit renewal and cancellation policies. Self-service renewal of active
  servers is implemented; cancellation and renewal of expired or suspended
  servers are still handled manually. Refund and partial-payment positions are
  drafted in the legal pages.
- Privacy, terms, refund and acceptable-use pages are published under
  `src/app/(legal)`; review status is tracked in `docs/LEGAL.md`. Invoices,
  transaction records, support and dispute handling remain unimplemented.

Before enabling sales, verify merchant/provider eligibility, current supplier
products and balance, pricing/margin/FX policy, operating reserves, licences,
legal obligations and an approved controlled end-to-end transaction. Do not
assume an old funding snapshot is still current.

Repository cleanup does not implement or enable any of these launch features.
