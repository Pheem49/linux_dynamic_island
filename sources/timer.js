import GLib from 'gi://GLib';

import {exportDbusService} from '../lib/dbus_service.js';
import {TimerEngine} from '../lib/timer_engine.js';

const DBUS_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.DynamicIsland.Timer">
    <method name="StartPomodoro"/>
    <method name="StartTimer">
      <arg type="i" direction="in" name="minutes"/>
    </method>
    <method name="StartStopwatch"/>
    <method name="TogglePause"/>
    <method name="Stop"/>
  </interface>
</node>`;

// Built-in Pomodoro, countdown timer, and stopwatch controllable via D-Bus or indicator click
export class TimerSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._engine = new TimerEngine();
        this._tickId = 0;
        this._dbus = exportDbusService(DBUS_IFACE, '/org/gnome/Shell/Extensions/DynamicIsland/Timer', this);

        this._settings.connectObject('changed::show-timer', () => {
            if (!this._settings.get_boolean('show-timer'))
                this.Stop();
        }, this);
    }

    destroy() {
        this._stopTick();
        this._dbus?.unexport();
        this._dbus = null;
        this._settings?.disconnectObject(this);
        this._island?.setIndicator('timer', null);
        this._island = null;
        this._settings = null;
    }

    StartPomodoro() {
        const mins = this._settings?.get_int('pomodoro-minutes') ?? 25;
        this._startCountdown(mins * 60, 'pomodoro', `Focus (${mins}m)`);
    }

    StartTimer(minutes) {
        const mins = Math.max(1, Math.min(180, minutes || 5));
        this._startCountdown(mins * 60, 'countdown', `Timer (${mins}m)`);
    }

    StartStopwatch() {
        if (!this._settings?.get_boolean('show-timer'))
            return;
        this._stopTick();
        this._engine.startStopwatch();
        this._startTick();
        this._syncIndicator();
    }

    TogglePause() {
        const snap = this._engine.togglePause();
        if (!snap)
            return;
        if (snap.running)
            this._startTick();
        else
            this._stopTick();
        this._syncIndicator();
        this._island?.toast(
            snap.running ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic',
            snap.running ? 'Timer Resumed' : 'Timer Paused',
            {duration: 1500}
        );
    }

    Stop() {
        this._stopTick();
        this._engine.stop();
        this._island?.setIndicator('timer', null);
    }

    _startCountdown(seconds, mode, label) {
        if (!this._settings?.get_boolean('show-timer'))
            return;
        this._stopTick();
        this._engine.startCountdown(seconds, mode);
        this._startTick();
        this._syncIndicator();
        this._island?.toast('alarm-symbolic', label, {color: '#ff9f0a', duration: 2000});
    }

    _startTick() {
        this._stopTick();
        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            const res = this._engine.tick();
            if (res.completed) {
                this._stopTick();
                this._island?.setIndicator('timer', null);
                this._island?.toast(
                    'alarm-symbolic',
                    res.finishedMode === 'pomodoro' ? 'Focus Complete!' : 'Time is Up!',
                    {color: '#30d158', subtitle: 'Take a short break', duration: 4000}
                );
                return GLib.SOURCE_REMOVE;
            }
            if (!res.active)
                return GLib.SOURCE_REMOVE;
            this._syncIndicator();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTick() {
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
    }

    _syncIndicator() {
        const snap = this._engine.snapshot();
        if (!snap || !this._island)
            return;
        this._island.setIndicator('timer', {
            icon: 'alarm-symbolic',
            color: snap.color,
            text: snap.text,
            onClick: () => this.TogglePause(),
        });
    }
}
