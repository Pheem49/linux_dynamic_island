import test from 'node:test';
import assert from 'node:assert/strict';

import {formatClock, formatMicroseconds} from '../lib/format.js';
import {
    spring, buildLayouts, interpolateGeometry,
    computeIslandVisibility, computeIslandPosition, computeSecondaryPillPosition,
} from '../lib/layout.js';
import {VisualizerModel, accentGradient} from '../lib/visualizer.js';
import {cleanNotificationText, isAppBlocked, processNotification} from '../lib/notification_filter.js';
import {TimerEngine} from '../lib/timer_engine.js';
import {ClipboardHistory} from '../lib/clipboard_history.js';

test('formatClock and formatMicroseconds handle seconds, hours, and microseconds', () => {
    assert.equal(formatClock(0), '00:00');
    assert.equal(formatClock(65), '01:05');
    assert.equal(formatClock(3661), '1:01:01');
    assert.equal(formatMicroseconds(0), '0:00');
    assert.equal(formatMicroseconds(133_000_000), '2:13');
});

test('layout math: spring, buildLayouts, interpolateGeometry, and positioning', () => {
    assert.equal(spring(0), 0);
    assert.equal(spring(0.34), 1.0);
    const layouts = buildLayouts({width: -2, artShape: 'auto', artSize: 26, artSizeExpanded: 56});
    assert.equal(layouts.compact.padding[1], 12);
    assert.equal(layouts.expanded.expanded, true);

    const mid = interpolateGeometry(layouts.compact, layouts.expanded, 0.5, layouts.expanded);
    assert.equal(mid.artSize, 41);

    const monitor = {x: 0, y: 0, width: 1920, height: 1080};
    assert.deepEqual(
        computeIslandPosition({monitor, position: 'top-center', margin: 6, width: 200, height: 36, topBarHeight: 28}),
        {x: 860, y: 34, horizontal: 'center'}
    );
    assert.deepEqual(
        computeIslandPosition({monitor, position: 'top-center', margin: 6, width: 200, height: 36, tucked: true}),
        {x: 860, y: 0, horizontal: 'center'}
    );
    assert.deepEqual(
        computeSecondaryPillPosition({x: 860, y: 34, width: 200, height: 36, horizontal: 'center', pillWidth: 50, pillHeight: 28}),
        {x: 1068, y: 38}
    );
    assert.deepEqual(
        computeSecondaryPillPosition({x: 860, y: 34, width: 200, height: 36, horizontal: 'center', pillWidth: 50, pillHeight: 28, side: 'left'}),
        {x: 802, y: 38}
    );
});

test('computeIslandVisibility handles split-pill, fullscreen, and always-on-live-activities', () => {
    const base = {
        hasMusic: true,
        hasIndicators: true,
        toastActive: false,
        expanded: false,
        inFullscreen: false,
        hideInFullscreen: true,
        tucked: false,
        inSlot: false,
        alwaysOnLive: false,
        indicatorsPeeking: false,
        drawerOpen: false,
        enableSplitPill: true,
    };
    assert.equal(computeIslandVisibility(base).splitPill, true);
    assert.equal(computeIslandVisibility({...base, inFullscreen: true}).hasContent, false);
    assert.equal(computeIslandVisibility({...base, hasMusic: false, indicatorsPeeking: false}).showIndicators, false);
    assert.equal(computeIslandVisibility({...base, hasMusic: false, alwaysOnLive: true}).showIndicators, true);
});

test('VisualizerModel ticks, steps toward targets, and settles when paused', () => {
    const model = new VisualizerModel(8);
    model.tick(true, () => 0.5);
    assert.ok(model.targets.every(v => Math.abs(v - 0.575) < 1e-6));
    assert.equal(model.step(0.016, true), true);
    assert.ok(model.levels[0] > 0);
    assert.ok(model.levelAt(0.5) > 0);
    const [top, bottom] = accentGradient('#ff6a00');
    assert.equal(top.length, 3);
    assert.equal(bottom.length, 3);
});

test('notification_filter sanitizes HTML, deduplicates within 1.5s, and blocks apps', () => {
    assert.equal(cleanNotificationText('<b>Hello &amp; Hi</b>'), 'Hello & Hi');
    assert.equal(isAppBlocked(['org.gnome.Slack'], ['slack']), true);
    assert.equal(isAppBlocked(['Spotify'], ['slack']), false);

    const cache = new WeakMap();
    const key = {};
    const first = processNotification(
        {rawTitle: '<i>Build</i>', rawBody: 'Done', fallbackTitle: 'App', appCandidates: ['Code']},
        ['slack'],
        cache,
        key,
        1000
    );
    assert.deepEqual(first, {title: 'Build', body: 'Done'});
    assert.equal(
        processNotification({rawTitle: 'Build', rawBody: 'Done', appCandidates: ['Code']}, ['slack'], cache, key, 1500),
        null
    );
    assert.equal(
        processNotification({rawTitle: 'Ping', rawBody: 'Hi', appCandidates: ['Slack']}, ['slack'], cache, {}, 2000),
        null
    );
});

test('TimerEngine runs countdown, pause/resume, completion, and stopwatch', () => {
    const engine = new TimerEngine();
    const snap = engine.startCountdown(2, 'pomodoro');
    assert.equal(snap.text, '00:02');
    assert.equal(engine.togglePause().running, false);
    assert.equal(engine.tick().active, false);
    assert.equal(engine.togglePause().running, true);
    assert.equal(engine.tick().snapshot.text, '00:01');
    const done = engine.tick();
    assert.equal(done.completed, true);
    assert.equal(done.finishedMode, 'pomodoro');

    engine.startStopwatch();
    assert.equal(engine.tick().snapshot.text, '00:01');
});

test('ClipboardHistory deduplicates, caps max items, and ignores oversized text', () => {
    const hist = new ClipboardHistory(2);
    assert.equal(hist.push('   '), false);
    assert.equal(hist.push('x'.repeat(2001)), false);
    assert.equal(hist.push('first'), true);
    assert.equal(hist.push('second'), true);
    assert.equal(hist.push('first'), true);
    assert.equal(hist.length, 2);
    assert.deepEqual(hist.items().map(i => i.text), ['first', 'second']);
    assert.equal(hist.remove('first'), true);
    assert.equal(hist.remove('missing'), false);
    assert.deepEqual(hist.items().map(i => i.text), ['second']);
    hist.setMax(1);
    assert.equal(hist.length, 1);
});
