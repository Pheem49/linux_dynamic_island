import {formatClock} from './format.js';

// Pure state machine for Pomodoro, countdown timer, and stopwatch.
export class TimerEngine {
    constructor() {
        this.mode = null; // 'pomodoro' | 'countdown' | 'stopwatch'
        this.running = false;
        this.remaining = 0;
        this.elapsed = 0;
    }

    startCountdown(seconds, mode = 'countdown') {
        this.mode = mode;
        this.remaining = Math.max(1, Math.round(seconds || 60));
        this.elapsed = 0;
        this.running = true;
        return this.snapshot();
    }

    startStopwatch() {
        this.mode = 'stopwatch';
        this.elapsed = 0;
        this.remaining = 0;
        this.running = true;
        return this.snapshot();
    }

    togglePause() {
        if (!this.mode)
            return null;
        this.running = !this.running;
        return this.snapshot();
    }

    stop() {
        this.mode = null;
        this.running = false;
        this.remaining = 0;
        this.elapsed = 0;
    }

    tick() {
        if (!this.running || !this.mode)
            return {active: false, completed: false, snapshot: null};
        if (this.mode === 'stopwatch') {
            this.elapsed += 1;
            return {active: true, completed: false, snapshot: this.snapshot()};
        }
        this.remaining -= 1;
        if (this.remaining <= 0) {
            const finishedMode = this.mode;
            this.stop();
            return {active: false, completed: true, finishedMode, snapshot: null};
        }
        return {active: true, completed: false, snapshot: this.snapshot()};
    }

    snapshot() {
        if (!this.mode)
            return null;
        const secs = this.mode === 'stopwatch' ? this.elapsed : this.remaining;
        const color = !this.running ? '#a1a1a6' : this.mode === 'pomodoro' ? '#ff9f0a' : '#30d158';
        return {
            mode: this.mode,
            running: this.running,
            seconds: secs,
            text: formatClock(secs),
            color,
        };
    }
}
