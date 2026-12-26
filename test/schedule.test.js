const test = require('node:test');
const assert = require('node:assert');
const S = require('../schedule.js');
const utc = s => Date.parse(s) / 1000;

test('durations', () => {
    assert.equal(S.parseDuration('12hr'), 43200);
    assert.equal(S.parseDuration('6h'), 21600);
    assert.equal(S.parseDuration('1d 12h'), 129600);
    assert.equal(S.parseDuration('90 min'), 5400);
    for (const bad of ['', '6', 'h', '0m', '6x', '6h junk', '999w']) assert.equal(S.parseDuration(bad), null, bad);
    assert.equal(S.formatDuration(129600), '1 day 12 hours');
});

test('interval stays anchored and skips missed runs', () => {
    const spec = { mode: 'interval', every: 21600, startAt: utc('2026-01-01T00:00Z') };
    assert.equal(S.nextAfter(spec, utc('2026-01-01T00:00Z')), utc('2026-01-01T06:00Z'));
    assert.equal(S.nextAfter(spec, utc('2026-01-05T13:00Z')), utc('2026-01-05T18:00Z'));
    assert.equal(S.nextAfter({ ...spec, endAt: utc('2026-01-01T05:00Z') }, spec.startAt), null);
    assert.equal(S.firstRun(spec, utc('2026-01-01T00:01Z')), spec.startAt);
});

test('set times follow the wall clock across DST', () => {
    const spec = { mode: 'calendar', times: ['06:00', '18:00'], days: [0, 1, 2, 3, 4, 5, 6], everyWeeks: 1, tz: 'Europe/Sofia', startAt: utc('2026-03-01T00:00Z') };
    assert.equal(S.nextAfter(spec, utc('2026-03-28T17:00Z')), utc('2026-03-29T03:00Z')); // summer time starts
    assert.equal(S.nextAfter(spec, utc('2026-03-27T17:00Z')), utc('2026-03-28T04:00Z'));
});

test('every second week on Monday', () => {
    const spec = { mode: 'calendar', times: ['09:00'], days: [1], everyWeeks: 2, tz: 'UTC', startAt: utc('2026-01-05T00:00Z') };
    const a = S.nextAfter(spec, spec.startAt - 1);
    assert.equal(a, utc('2026-01-05T09:00Z'));
    assert.equal(S.nextAfter(spec, a), utc('2026-01-19T09:00Z'));
});

test('platform selection', () => {
    assert.equal(S.platformOfAgent(4), 'windows');
    assert.equal(S.platformOfAgent(29), 'macos');
    assert.equal(S.platformOfAgent(6), 'linux');
    assert.equal(S.platformOfAgent(14), null);
    const multi = { _id: 'm', filetype: 'multi', platforms: { windows: 'w', linux: 'l' } };
    assert.equal(S.resolveScriptId(multi, 'windows'), 'w');
    assert.equal(S.resolveScriptId(multi, 'macos'), null);
    assert.equal(S.resolveScriptId({ _id: 'b', filetype: 'bat' }, 'linux'), null);
});

test('old schedules convert', () => {
    const r = S.fromLegacy({ recur: 'hourly', interval: 12, startAt: 1000, nextRun: 5000 }, 2000);
    assert.deepEqual([r.spec.mode, r.spec.every, r.nextRun], ['interval', 43200, 5000]);
    assert.equal(S.fromLegacy({ recur: 'once', startAt: 1000, nextRun: 1000 }, 2000).nextRun, null);
});

test('bad input is rejected', () => {
    assert.throws(() => S.cleanSpec({ mode: 'interval', every: '6' }, 1000));
    assert.throws(() => S.cleanSpec({ mode: 'calendar', times: ['25:00'], days: [1] }, 1000));
    assert.throws(() => S.cleanSpec({ mode: 'once', startAt: 2000, endAt: 1000 }, 1000));
});

test('once per device starts immediately', () => {
    assert.equal(S.firstRun({ mode: 'perdevice', startAt: 1000 }, 1030), 1030);
    assert.equal(S.firstRun({ mode: 'perdevice', startAt: 5000 }, 1000), 5000);
});
