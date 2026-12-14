// Inbound email for arcward.app (decision 2026-12-13-inbound-email-routing, docs/ops/email.md).
// Cloudflare Email Routing's catch-all sends every message for the zone to the Worker's
// `email()` handler. Each address forwards to the destination stored in D1 `email_routes`,
// which Paul sets at /admin/email. Unknown addresses are rejected. Destinations must be
// verified in Cloudflare Email Routing first: `forward()` fails for any other address.

export const MAIL_DOMAIN = 'arcward.app';
export const EMAIL_LOG_KEEP = 200;
const MAX_ADDRESS = 254;

type EmailOutcome = 'forwarded' | 'rejected-unknown' | 'failed';

interface EmailRoute {
  readonly address: string;
  readonly destination: string;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

interface EmailLogEntry {
  readonly receivedAt: number;
  readonly recipient: string;
  readonly senderDomain: string;
  readonly size: number;
  readonly outcome: EmailOutcome;
  readonly detail: string;
}

const EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A lower-cased, syntactically valid email address, or undefined. */
export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (!v || v.length > MAX_ADDRESS || !EMAIL_RE.test(v)) return undefined;
  return v;
}

/** An address on the arcward.app zone (`name@arcward.app`), or undefined. */
export function normalizeMailbox(value: unknown): string | undefined {
  const v = normalizeEmail(value);
  if (!v?.endsWith(`@${MAIL_DOMAIN}`)) return undefined;
  return v;
}

/** `paul+games@arcward.app` is delivered as `paul@arcward.app`. */
export function mailboxFor(recipient: string): string | undefined {
  const v = normalizeMailbox(recipient);
  if (!v) return undefined;
  const at = v.lastIndexOf('@');
  const local = v.slice(0, at).split('+')[0] ?? '';
  return local ? `${local}@${MAIL_DOMAIN}` : undefined;
}

function domainOf(address: string): string {
  const at = typeof address === 'string' ? address.lastIndexOf('@') : -1;
  return at >= 0
    ? address
        .slice(at + 1)
        .toLowerCase()
        .slice(0, 253)
    : '';
}

export async function listEmailRoutes(db: D1Database): Promise<EmailRoute[]> {
  const { results } = await db
    .prepare(
      'SELECT address, destination, updated_at AS updatedAt, updated_by AS updatedBy FROM email_routes ORDER BY address',
    )
    .all<EmailRoute>();
  return results;
}

async function getEmailRoute(db: D1Database, address: string): Promise<string | undefined> {
  const row = await db
    .prepare('SELECT destination FROM email_routes WHERE address = ?')
    .bind(address)
    .first<{ destination: string }>();
  return row?.destination ?? undefined;
}

export async function setEmailRoute(
  db: D1Database,
  address: string,
  destination: string,
  by: string,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO email_routes (address, destination, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(address) DO UPDATE SET destination = excluded.destination, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    )
    .bind(address, destination, now, by.slice(0, 200))
    .run();
}

export async function deleteEmailRoute(db: D1Database, address: string): Promise<boolean> {
  const r = await db.prepare('DELETE FROM email_routes WHERE address = ?').bind(address).run();
  return Number(r.meta.changes ?? 0) > 0;
}

export async function listEmailLog(db: D1Database, limit = 50): Promise<EmailLogEntry[]> {
  const { results } = await db
    .prepare(
      'SELECT received_at AS receivedAt, recipient, sender_domain AS senderDomain, size, outcome, detail FROM email_log ORDER BY id DESC LIMIT ?',
    )
    .bind(Math.max(1, Math.min(EMAIL_LOG_KEEP, Math.floor(limit))))
    .all<EmailLogEntry>();
  return results;
}

async function logEmail(db: D1Database, e: EmailLogEntry): Promise<void> {
  await db.batch([
    db
      .prepare(
        'INSERT INTO email_log (received_at, recipient, sender_domain, size, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        e.receivedAt,
        e.recipient.slice(0, 254),
        e.senderDomain,
        e.size,
        e.outcome,
        e.detail.slice(0, 300),
      ),
    db
      .prepare(
        'DELETE FROM email_log WHERE id NOT IN (SELECT id FROM email_log ORDER BY id DESC LIMIT ?)',
      )
      .bind(EMAIL_LOG_KEEP),
  ]);
}

/** The parts of Cloudflare's `ForwardableEmailMessage` this handler uses. */
export interface InboundEmail {
  readonly from: string;
  readonly to: string;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

/**
 * Forwards one inbound message to its mailbox's destination, or rejects it. Never throws:
 * a message the handler neither forwards nor rejects would be dropped silently.
 */
export async function handleInboundEmail(
  message: InboundEmail,
  db: D1Database,
  now = Date.now(),
): Promise<EmailOutcome> {
  const recipient = typeof message.to === 'string' ? message.to.toLowerCase() : '';
  const base = {
    receivedAt: now,
    recipient,
    senderDomain: domainOf(message.from),
    size: Number.isFinite(message.rawSize) ? message.rawSize : 0,
  };
  const record = async (outcome: EmailOutcome, detail = ''): Promise<EmailOutcome> => {
    try {
      await logEmail(db, { ...base, outcome, detail });
    } catch {
      // Stable code only: error text from D1 or Email Routing may quote addresses.
      console.error(JSON.stringify({ arcward: 'email-log-error', code: 'log-write-failed' }));
    }
    console.log(JSON.stringify({ arcward: 'email', outcome, recipient, detail }));
    return outcome;
  };

  const mailbox = mailboxFor(recipient);
  let destination: string | undefined;
  try {
    destination = mailbox ? await getEmailRoute(db, mailbox) : undefined;
  } catch {
    // The database is down: refuse rather than drop, so the sender learns it failed.
    message.setReject('Mailbox temporarily unavailable');
    return record('failed', 'lookup-failed');
  }
  if (!mailbox || !destination) {
    message.setReject('No such mailbox');
    return record('rejected-unknown');
  }
  try {
    await message.forward(destination, new Headers({ 'X-Arcward-Mailbox': mailbox }));
    return record('forwarded', `to ${domainOf(destination)}`);
  } catch {
    // Most often: the destination is not verified in Cloudflare Email Routing. The error
    // text can include the full destination address, so only a stable code is kept.
    message.setReject('Mailbox forwarding is misconfigured');
    return record('failed', 'forward-failed');
  }
}
