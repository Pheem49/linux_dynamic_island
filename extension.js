import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Island} from './island.js';
import {adjustOutputVolume} from './lib/audio_control.js';
import {BatterySource} from './sources/battery.js';
import {BluetoothSource} from './sources/bluetooth.js';
import {MediaSource} from './sources/media.js';
import {OsdSource} from './sources/osd.js';
import {ProgressSource} from './sources/progress.js';
import {RecordingSource} from './sources/recording.js';
import {NotificationSource} from './sources/notification.js';
import {TimerSource} from './sources/timer.js';
import {PrivacySource} from './sources/privacy.js';
import {TaskMonitorSource} from './sources/task_monitor.js';
import {ClipboardSource} from './sources/clipboard.js';
import {SystemStatusSource} from './sources/system_status.js';

const SOURCES = [
    MediaSource,
    OsdSource,
    BatterySource,
    RecordingSource,
    BluetoothSource,
    ProgressSource,
    NotificationSource,
    TimerSource,
    PrivacySource,
    TaskMonitorSource,
    ClipboardSource,
    SystemStatusSource,
];

export default class DynamicIslandExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._island = new Island(this._settings);
        this._island.setScrollVolumeHandler(adjustOutputVolume);
        this._sources = SOURCES.map(Source => new Source(this._island, this._settings));
    }

    disable() {
        this._sources?.forEach(source => source.destroy());
        this._sources = null;
        this._island?.destroy();
        this._island = null;
        this._settings = null;
    }
}
