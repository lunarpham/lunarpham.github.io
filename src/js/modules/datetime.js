/**
 * Datetime helpers for consistent YYYY-MM-DD HH:mm:ss handling across the blog.
 */

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_HM_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
const DATE_HMS_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/;

/**
 * Normalizes supported date/datetime strings to "YYYY-MM-DD HH:mm:ss".
 * @param {string} raw
 * @returns {string}
 */
export function normalizeDatetime(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
    if (DATE_ONLY_RE.test(trimmed)) return `${trimmed} 00:00:00`;
    if (DATE_HM_RE.test(trimmed)) return `${trimmed.replace('T', ' ')}:00`;
    const hmsMatch = trimmed.match(DATE_HMS_RE);
    if (hmsMatch) return `${hmsMatch[1]} ${hmsMatch[2]}`;
    return trimmed;
}

/**
 * Returns a valid HTML <time datetime="..."> attribute value.
 * @param {string} raw
 * @returns {string}
 */
export function toIsoAttr(raw) {
    const normalized = normalizeDatetime(raw);
    return normalized ? normalized.replace(' ', 'T') : '';
}

/**
 * Parses a datetime string into epoch milliseconds (0 if unparseable).
 * @param {string} raw
 * @returns {number}
 */
export function parseDatetimeMs(raw) {
    const iso = toIsoAttr(raw);
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Formats a post datetime for display as "YYYY-MM-DD HH:mm:ss".
 * @param {string} raw
 * @returns {string}
 */
export function formatDatetime(raw) {
    return normalizeDatetime(raw) || 'Unknown Date';
}

/**
 * Formats a post datetime as date only ("YYYY-MM-DD") for compact list cards.
 * @param {string} raw
 * @returns {string}
 */
export function formatDateOnly(raw) {
    const normalized = normalizeDatetime(raw);
    if (!normalized) return 'Unknown Date';
    return normalized.slice(0, 10);
}
