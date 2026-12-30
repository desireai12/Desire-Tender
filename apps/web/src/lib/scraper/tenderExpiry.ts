import { TenderComputedStatus } from './types';

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

// IST offset is UTC+05:30 (+330 minutes)
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function buildIstDate(
  year: number,
  monthIndex: number,
  day: number,
  hours: number = 23,
  minutes: number = 59,
  seconds: number = 59
): Date | null {
  if (
    !Number.isInteger(year) || year < 2000 || year > 2100 ||
    !Number.isInteger(monthIndex) || monthIndex < 0 || monthIndex > 11 ||
    !Number.isInteger(day) || day < 1 || day > 31 ||
    hours < 0 || hours > 23 || minutes < 0 || minutes > 59
  ) {
    return null;
  }
  const utcMs = Date.UTC(year, monthIndex, day, hours, minutes, seconds) - IST_OFFSET_MS;
  const d = new Date(utcMs);
  if (isNaN(d.getTime())) return null;
  // Validate calendar overflow (e.g. Feb 30)
  const checkIst = new Date(d.getTime() + IST_OFFSET_MS);
  if (
    checkIst.getUTCFullYear() !== year ||
    checkIst.getUTCMonth() !== monthIndex ||
    checkIst.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

function parseTimePart(
  hourStr?: string,
  minStr?: string,
  ampmStr?: string
): { hours: number; minutes: number; seconds: number } | null {
  if (!hourStr) return { hours: 23, minutes: 59, seconds: 59 };
  let hours = parseInt(hourStr, 10);
  const minutes = minStr ? parseInt(minStr, 10) : 0;
  if (isNaN(hours) || isNaN(minutes) || minutes < 0 || minutes > 59) return null;

  if (ampmStr) {
    const ap = ampmStr.toUpperCase();
    if (hours < 1 || hours > 12) return null;
    if (ap === 'PM' && hours !== 12) hours += 12;
    if (ap === 'AM' && hours === 12) hours = 0;
  } else if (hours < 0 || hours > 23) {
    return null;
  }

  return { hours, minutes, seconds: 0 };
}

/**
 * Parses government tender submission deadlines across GePNIC, Telangana, nProcure,
 * and ISO-8601 formats with explicit IST (+05:30) timezone handling when no offset is provided.
 * Never performs lexicographical string comparison.
 */
export function parseTenderDeadline(raw: string | null | undefined): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/IST$/i, '')
    .trim();

  if (!cleaned || /^(open|live|live nit|n\/a|na|tbd|refer nit|-|null|none)$/i.test(cleaned)) {
    return null;
  }

  // 1. ISO 8601 with explicit timezone (e.g. 2026-12-30T17:00:00Z or +05:30)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(cleaned)) {
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(cleaned);
    const parsed = new Date(hasTz ? cleaned : `${cleaned}+05:30`);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  // 2. YYYY-MM-DD [HH:mm[:ss] [AM|PM]]
  const isoDateMatch = cleaned.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM))?)?$/i
  );
  if (isoDateMatch) {
    const year = parseInt(isoDateMatch[1], 10);
    const month = parseInt(isoDateMatch[2], 10) - 1;
    const day = parseInt(isoDateMatch[3], 10);
    const time = parseTimePart(isoDateMatch[4], isoDateMatch[5], isoDateMatch[6]);
    if (!time) return null;
    return buildIstDate(year, month, day, time.hours, time.minutes, time.seconds);
  }

  // 3. DD-MMM-YYYY [hh:mm [AM|PM]] (Standard NIC GePNIC: "05-Dec-2026 05:00 PM")
  const dmyTextMatch = cleaned.match(
    /^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM))?)?$/i
  );
  if (dmyTextMatch) {
    const day = parseInt(dmyTextMatch[1], 10);
    const monthKey = dmyTextMatch[2].toLowerCase();
    const month = MONTHS[monthKey];
    const year = parseInt(dmyTextMatch[3], 10);
    if (month === undefined) return null;
    const time = parseTimePart(dmyTextMatch[4], dmyTextMatch[5], dmyTextMatch[6]);
    if (!time) return null;
    return buildIstDate(year, month, day, time.hours, time.minutes, time.seconds);
  }

  // 4. DD-MM-YYYY or DD/MM/YYYY [HH:mm [AM|PM]] (nProcure / Telangana / State portals)
  const dmyNumMatch = cleaned.match(
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM))?)?$/i
  );
  if (dmyNumMatch) {
    const day = parseInt(dmyNumMatch[1], 10);
    const month = parseInt(dmyNumMatch[2], 10) - 1;
    const year = parseInt(dmyNumMatch[3], 10);
    const time = parseTimePart(dmyNumMatch[4], dmyNumMatch[5], dmyNumMatch[6]);
    if (!time) return null;
    return buildIstDate(year, month, day, time.hours, time.minutes, time.seconds);
  }

  return null;
}

export interface ComputedTenderStatusResult {
  computedStatus: TenderComputedStatus;
  displayStage: string;
  isExpired: boolean;
  isOpen: boolean;
  daysLeft: number | null;
  parsedDueDateIso: string | null;
  sourceStatus: string | null;
}

/**
 * Computes tender status from authoritative source status and parsed deadline.
 * - Never overwrites verified source cancellation/closure.
 * - Never assumes missing/unparseable deadlines mean OPEN.
 * - Distinguishes sourceStatus from computedStatus.
 */
export function computeTenderStatus(params: {
  dueDate?: string | null;
  sourceStatus?: string | null;
  now?: Date | number;
  closingSoonDays?: number;
}): ComputedTenderStatusResult {
  const nowMs =
    params.now instanceof Date
      ? params.now.getTime()
      : typeof params.now === 'number'
      ? params.now
      : Date.now();
  const closingSoonDays = params.closingSoonDays ?? 7;
  const sourceStatus = params.sourceStatus ? String(params.sourceStatus).trim() : null;
  const sourceLower = (sourceStatus || '').toLowerCase();

  const parsedDue = parseTenderDeadline(params.dueDate);
  const parsedDueDateIso = parsedDue ? parsedDue.toISOString() : null;

  // 1. Respect verified official source cancellation
  if (/\b(cancel|cancelled|canceled|annulled|withdrawn|scrapped)\b/i.test(sourceLower)) {
    return {
      computedStatus: 'CANCELLED',
      displayStage: 'Cancelled',
      isExpired: false,
      isOpen: false,
      daysLeft: null,
      parsedDueDateIso,
      sourceStatus,
    };
  }

  // 2. Respect verified official source closure / award / archive
  if (/\b(closed|awarded|aoc|archived|completed)\b/i.test(sourceLower)) {
    return {
      computedStatus: 'CLOSED',
      displayStage: 'Closed',
      isExpired: false,
      isOpen: false,
      daysLeft: null,
      parsedDueDateIso,
      sourceStatus,
    };
  }

  // 3. Missing or unparseable deadline -> UNKNOWN (never assume OPEN)
  if (!parsedDue) {
    return {
      computedStatus: 'UNKNOWN',
      displayStage: 'Deadline Unknown',
      isExpired: false,
      isOpen: false,
      daysLeft: null,
      parsedDueDateIso: null,
      sourceStatus,
    };
  }

  const diffMs = parsedDue.getTime() - nowMs;

  // 4. Past submission deadline -> EXPIRED
  if (diffMs <= 0) {
    return {
      computedStatus: 'EXPIRED',
      displayStage: 'Expired',
      isExpired: true,
      isOpen: false,
      daysLeft: 0,
      parsedDueDateIso,
      sourceStatus,
    };
  }

  const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

  // 5. Approaching submission deadline -> CLOSING_SOON
  if (daysLeft <= closingSoonDays) {
    return {
      computedStatus: 'CLOSING_SOON',
      displayStage: 'Closing Soon',
      isExpired: false,
      isOpen: true,
      daysLeft,
      parsedDueDateIso,
      sourceStatus,
    };
  }

  // 6. Future deadline -> OPEN
  return {
    computedStatus: 'OPEN',
    displayStage: 'Open (Live)',
    isExpired: false,
    isOpen: true,
    daysLeft,
    parsedDueDateIso,
    sourceStatus,
  };
}
