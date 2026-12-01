import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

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

const formatClock = secs => {
    const s = Math.max(0, Math.floor(secs));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0)
        return `${h}:${m.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
};

// Built-in Pomodoro, countdown timer, and stopwatch controllable via D-Bus or indicator click
export class TimerSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._mode = null; // 'pomodoro' | 'countdown' | 'stopwatch'
        this._running = false;
        this._remaining = 0;
        this._elapsed = 0;
        this._tickId = 0;

        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/gnome/Shell/Extensions/DynamicIsland/Timer');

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
        this._mode = 'stopwatch';
        this._elapsed = 0;
        this._running = true;
        this._startTick();
        this._syncIndicator();
    }

    TogglePause() {
        if (!this._mode)
            return;
        this._running = !this._running;
        if (this._running)
            this._startTick();
        else
            this._stopTick();
        this._syncIndicator();
        this._island?.toast(
            this._running ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic',
            this._running ? 'Timer Resumed' : 'Timer Paused',
            {duration: 1500}
        );
    }

    Stop() {
        this._stopTick();
        this._mode = null;
        this._running = false;
        this._remaining = 0;
        this._elapsed = 0;
        this._island?.setIndicator('timer', null);
    }

    _startCountdown(seconds, mode, label) {
        if (!this._settings?.get_boolean('show-timer'))
            return;
        this._stopTick();
        this._mode = mode;
        this._remaining = seconds;
        this._running = true;
        this._startTick();
        this._syncIndicator();
        this._island?.toast('alarm-symbolic', label, {color: '#ff9f0a', duration: 2000});
    }

    _startTick() {
        this._stopTick();
        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!this._running || !this._mode)
                return GLib.SOURCE_REMOVE;
            if (this._mode === 'stopwatch') {
                this._elapsed += 1;
            } else {
                this._remaining -= 1;
                if (this._remaining <= 0) {
                    const finishedMode = this._mode;
                    this.Stop();
                    this._island?.toast(
                        'alarm-symbolic',
                        finishedMode === 'pomodoro' ? 'Focus Complete!' : 'Time is Up!',
                        {color: '#30d158', subtitle: 'Take a short break', duration: 4000}
                    );
                    return GLib.SOURCE_REMOVE;
                }
            }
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
        if (!this._mode || !this._island)
            return;
        const secs = this._mode === 'stopwatch' ? this._elapsed : this._remaining;
        const color = !this._running ? '#a1a1a6' : this._mode === 'pomodoro' ? '#ff9f0a' : '#30d158';
        this._island.setIndicator('timer', {
            icon: 'alarm-symbolic',
            color,
            text: formatClock(secs),
            onClick: () => this.TogglePause(),
        });
    }
}
