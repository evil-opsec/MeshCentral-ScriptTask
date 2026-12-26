/**
 * Pure scheduling and platform helpers (no MeshCentral dependencies, unit tested in test/).
 * All times are unix seconds.
 */
"use strict";

const WINDOWS = [1, 2, 3, 4, 21, 22, 34, 42, 43, 10003, 10004, 10006, 10043];
const MACOS = [11, 16, 29, 10005];
const NO_SCRIPTS = [0, 14, 17, 46]; // unknown, Android, ChromeOS, iOS

function platformOfAgent(agentId) {
    if (agentId == null || NO_SCRIPTS.indexOf(agentId) >= 0) return null;
    if (WINDOWS.indexOf(agentId) >= 0) return 'windows';
    if (MACOS.indexOf(agentId) >= 0) return 'macos';
    return 'linux'; // Linux and BSD
}

/** Which script file a library item resolves to on a platform, or null if it cannot run there. */
function resolveScriptId(item, platform) {
    if (!item || !platform) return null;
    if (item.filetype === 'multi') return (item.platforms && item.platforms[platform]) || null;
    if (item.filetype === 'bat') return platform === 'windows' ? item._id : null;
    if (item.filetype === 'bash') return platform !== 'windows' ? item._id : null;
    if (item.filetype === 'ps1') return item._id;
    return null;
}

/** "6h", "12hr", "90m", "1d 12h", "2 weeks" -> seconds, or null. */
function parseDuration(text) {
    const s = String(text == null ? '' : text).toLowerCase().replace(/,|\band\b/g, ' ').trim();
    const re = /(\d+)\s*(weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m)\s*/y;
    let total = 0, m, end = 0;
    while ((m = re.exec(s)) !== null) {
        const u = m[2][0];
        total += Number(m[1]) * (u === 'w' ? 604800 : u === 'd' ? 86400 : u === 'h' ? 3600 : 60);
        end = re.lastIndex;
    }
    return (s.length && end === s.length && total >= 60 && total <= 366 * 86400) ? total : null;
}

function formatDuration(sec) {
    const parts = [];
    [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']].forEach(([n, name]) => {
        const c = Math.floor(sec / n);
        if (c) { parts.push(c + ' ' + name + (c > 1 ? 's' : '')); sec -= c * n; }
    });
    return parts.join(' ');
}

function validTimeZone(tz) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

const formatters = {};
function wallClock(epoch, tz) {
    if (!formatters[tz]) {
        formatters[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    }
    const p = {};
    formatters[tz].formatToParts(new Date(epoch * 1000)).forEach(x => { p[x.type] = Number(x.value); });
    return p;
}

/** Local wall-clock time in a zone -> epoch seconds (handles DST). */
function zonedToEpoch(y, mo, d, h, mi, tz) {
    const target = Date.UTC(y, mo - 1, d, h, mi) / 1000;
    let guess = target;
    for (let i = 0; i < 2; i++) {
        const w = wallClock(guess, tz);
        guess += target - Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) / 1000;
    }
    return guess;
}

const dayNumber = (y, mo, d) => Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
const weekNumber = day => Math.floor((day + 4) / 7); // weeks start on Sunday

/** First occurrence strictly after t, or null when there is none. */
function nextAfter(spec, t) {
    let next = null;
    const start = spec.startAt || 0;
    if (spec.mode === 'once') {
        next = spec.startAt > t ? spec.startAt : null;
    } else if (spec.mode === 'interval') {
        next = start > t ? start : start + (Math.floor((t - start) / spec.every) + 1) * spec.every;
    } else if (spec.mode === 'perdevice') {
        next = Math.max(start, t + 60); // membership is re-checked every minute
    } else if (spec.mode === 'calendar') {
        const from = Math.max(t, start - 1);
        const weeks = spec.everyWeeks || 1;
        const a = wallClock(start || from, spec.tz);
        const anchorWeek = weekNumber(dayNumber(a.year, a.month, a.day));
        const f = wallClock(from, spec.tz);
        const times = spec.times.slice().sort();
        for (let i = 0; i <= 7 * weeks + 7 && next === null; i++) {
            const date = new Date(Date.UTC(f.year, f.month - 1, f.day + i));
            const y = date.getUTCFullYear(), mo = date.getUTCMonth() + 1, d = date.getUTCDate();
            if (spec.days.indexOf(date.getUTCDay()) < 0) continue;
            if ((((weekNumber(dayNumber(y, mo, d)) - anchorWeek) % weeks) + weeks) % weeks !== 0) continue;
            for (const time of times) {
                const [h, mi] = time.split(':').map(Number);
                const e = zonedToEpoch(y, mo, d, h, mi, spec.tz);
                if (e > from) { next = e; break; }
            }
        }
    }
    if (next !== null && spec.endAt && next > spec.endAt) next = null;
    return next;
}

/** First run of a newly saved schedule. A start time that just passed still counts. */
function firstRun(spec, now) {
    if (spec.mode === 'once') return spec.startAt;
    if (spec.mode === 'perdevice') { const t = Math.max(spec.startAt, now); return spec.endAt && t > spec.endAt ? null : t; }
    if (spec.startAt >= now - 120) return nextAfter(spec, spec.startAt - 1);
    return nextAfter(spec, now - 1);
}

/** Validate untrusted input from the browser. Returns a clean spec or throws. */
function invalid(message) { const e = new Error(message); e.expected = true; return e; }
function cleanSpec(input, now) {
    const i = input || {};
    const num = v => (typeof v === 'number' && isFinite(v) && v > 0) ? Math.floor(v) : null;
    const spec = { mode: i.mode, startAt: num(i.startAt) || now, endAt: num(i.endAt) };
    if (spec.mode === 'interval') {
        spec.every = parseDuration(i.every);
        if (!spec.every) throw invalid('Enter an interval such as 30m, 6h, 12hr or 1d (minimum 1 minute).');
    } else if (spec.mode === 'calendar') {
        const times = Array.isArray(i.times) ? i.times : [];
        spec.times = [...new Set(times.map(t => {
            const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(t).trim());
            if (!m) throw invalid('Times must look like 06:00 or 18:30.');
            return m[1].padStart(2, '0') + ':' + m[2];
        }))].sort();
        spec.days = [...new Set((Array.isArray(i.days) ? i.days : []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
        if (!spec.times.length || !spec.days.length) throw invalid('Pick at least one time and one day.');
        spec.everyWeeks = Math.min(52, Math.max(1, parseInt(i.everyWeeks, 10) || 1));
        spec.tz = validTimeZone(i.tz) ? i.tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
    } else if (spec.mode !== 'once' && spec.mode !== 'perdevice') {
        throw invalid('Unknown schedule type.');
    }
    if (spec.endAt && spec.endAt <= spec.startAt) throw invalid('The end time must be after the start time.');
    return spec;
}

/** Convert a schedule saved by ScriptTask 0.0.x (one per device). */
function fromLegacy(s, now) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const unit = { minutes: 60, hourly: 3600, daily: 86400 };
    const spec = { startAt: s.startAt || now, endAt: s.endAt || null };
    if (unit[s.recur]) {
        spec.mode = 'interval';
        spec.every = unit[s.recur] * (Number(s.interval) || 1);
    } else if (s.recur === 'weekly') {
        const w = wallClock(spec.startAt, tz);
        spec.mode = 'calendar';
        spec.times = [String(w.hour).padStart(2, '0') + ':' + String(w.minute).padStart(2, '0')];
        spec.days = (s.daysOfWeek || []).map(Number);
        spec.everyWeeks = Number(s.interval) || 1;
        spec.tz = tz;
    } else {
        spec.mode = 'once';
    }
    let nextRun = s.nextRun || firstRun(spec, now);
    if (spec.mode === 'once' && s.nextRun) nextRun = null; // its job already exists
    return { spec, nextRun };
}

module.exports = { platformOfAgent, resolveScriptId, parseDuration, formatDuration, zonedToEpoch, nextAfter, firstRun, cleanSpec, fromLegacy };
