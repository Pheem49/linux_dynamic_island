import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const POSITIONS = [
    ['top-center', 'Top center'], ['top-left', 'Top left'], ['top-right', 'Top right'],
    ['bottom-center', 'Bottom center'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right'],
    ['panel-left', 'Top bar, left (after Activities)'], ['panel-center-left', 'Top bar, left of clock'],
    ['panel-center-right', 'Top bar, right of clock'], ['panel-right', 'Top bar, right (before system menu)'],
    ['panel-notch', 'Top bar, around the clock (like the iPhone notch)'],
];

const SHAPES = [
    ['bars', 'Bars'], ['spectrum', 'Spectrum'], ['segments', 'Segments'],
    ['solid', 'Solid'], ['wave', 'Wave'], ['ribbon', 'Ribbon'],
];

const ART_SHAPES = [['auto', 'Auto (round, rounded when expanded)'], ['circle', 'Circle'], ['rounded', 'Rounded square'], ['square', 'Square']];

const ART_BORDERS = [['none', 'None'], ['subtle', 'Subtle'], ['white', 'White'], ['accent', 'Visualizer color']];

const EXPAND_ON = [['hover', 'Hover'], ['click', 'Click'], ['both', 'Hover or click']];

const SCROLL_ACTIONS = [['volume', 'Adjust volume'], ['track', 'Next / Previous track'], ['none', 'Do nothing']];

const FEATURES = [
    ['always-on-live-activities', 'Always on Live Activities (keep indicators visible)'],
    ['hide-in-fullscreen', 'Hide in fullscreen (videos, games)'],
    ['enable-split-pill', 'Split secondary pill for simultaneous activities'],
    ['show-seek-bar', 'Interactive media seek bar (expanded)'],
    ['show-notifications', 'App and system notifications'],
    ['hide-native-banners', 'Hide default GNOME notification banners'],
    ['show-volume', 'Volume and brightness'],
    ['show-battery', 'Charger'],
    ['show-recording', 'Screen recording'],
    ['show-bluetooth', 'Bluetooth devices'],
    ['show-progress', 'Download and copy progress'],
    ['show-timer', 'Pomodoro and countdown timer'],
    ['show-privacy', 'Microphone and camera privacy indicator (click to mute)'],
    ['show-task-monitor', 'Background task monitor (D-Bus)'],
    ['show-clipboard', 'Clipboard history quick shelf'],
    ['show-network-status', 'Network and VPN status changes'],
    ['show-dnd', 'Do Not Disturb indicator (click to toggle)'],
];

export default class DynamicIslandPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({title: 'Position'});

        group.add(this._choiceRow(settings, 'position', 'Location', POSITIONS));
        group.add(this._spinRow(settings, 'margin', 'Distance from edge', 'Pixels, distance from screen edge', 2, 10));
        const expandOn = this._choiceRow(settings, 'expand-on', 'Open details on', EXPAND_ON);
        const updateExpandSubtitle = () => {
            const val = EXPAND_ON[expandOn.selected]?.[0];
            if (val === 'click')
                expandOn.subtitle = 'Click to open and close details (click album art to open app)';
            else if (val === 'hover')
                expandOn.subtitle = 'Hover to open details, move pointer away to close';
            else
                expandOn.subtitle = 'Hover or click to open details';
        };
        updateExpandSubtitle();
        expandOn.connect('notify::selected', updateExpandSubtitle);

        group.add(this._spinRow(settings, 'width', 'Width', 'Minimum width in pixels, 0 fits the content, below 0 makes the resting island tighter', 1, 10));
        group.add(this._spinRow(settings, 'height', 'Height', 'Minimum height in pixels, 0 fits the content', 2, 10));
        group.add(this._spinRow(settings, 'text-width', 'Max text width', 'Longer titles are cut with an ellipsis, lower makes the island narrower', 10, 50));
        group.add(expandOn);
        group.add(this._choiceRow(settings, 'scroll-action', 'Scroll wheel on island', SCROLL_ACTIONS));
        page.add(group);

        const cover = new Adw.PreferencesGroup({title: 'Cover art'});
        cover.add(this._spinRow(settings, 'art-size', 'Size', 'Resting island, in pixels. Above 32 the island gets taller than the top bar', 2, 8));
        cover.add(this._spinRow(settings, 'art-size-expanded', 'Expanded size', 'Details view, in pixels', 4, 16));
        cover.add(this._choiceRow(settings, 'art-shape', 'Shape', ART_SHAPES));
        cover.add(this._choiceRow(settings, 'art-border', 'Frame', ART_BORDERS));
        const artCompact = new Adw.SwitchRow({title: 'Show when resting', subtitle: 'Turn off for a narrower island'});
        settings.bind('art-compact', artCompact, 'active', Gio.SettingsBindFlags.DEFAULT);
        cover.add(artCompact);
        const artSpin = new Adw.SwitchRow({title: 'Spin like a vinyl', subtitle: 'Turns while playing, looks best with the circle shape'});
        settings.bind('art-spin', artSpin, 'active', Gio.SettingsBindFlags.DEFAULT);
        cover.add(artSpin);
        page.add(cover);

        const visualizer = new Adw.PreferencesGroup({title: 'Music visualizer'});
        visualizer.add(this._choiceRow(settings, 'eq-style', 'Shape', SHAPES));

        const rgba = new Gdk.RGBA();
        rgba.parse(settings.get_string('accent-color'));
        const colorButton = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: false}),
            rgba,
            valign: Gtk.Align.CENTER,
        });
        colorButton.connect('notify::rgba', () => {
            const {red, green, blue} = colorButton.rgba;
            settings.set_string('accent-color', `#${[red, green, blue].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`);
        });
        settings.connect('changed::accent-color', () => {
            const color = new Gdk.RGBA();
            color.parse(settings.get_string('accent-color'));
            colorButton.rgba = color;
        });
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Back to orange',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => settings.reset('accent-color'));
        const color = new Adw.ActionRow({title: 'Color'});
        color.add_suffix(reset);
        color.add_suffix(colorButton);
        visualizer.add(color);
        page.add(visualizer);

        const features = new Adw.PreferencesGroup({title: 'Show in island'});
        for (const [key, title] of FEATURES) {
            const row = new Adw.SwitchRow({title});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            features.add(row);

            if (key === 'show-notifications') {
                const testRow = new Adw.ActionRow({
                    title: 'Test notification',
                    subtitle: 'Send a sample notification to preview on the island',
                });
                const testBtn = new Gtk.Button({
                    label: 'Send Test',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['suggested-action'],
                });
                testBtn.connect('clicked', () => {
                    try {
                        Gio.Subprocess.new(
                            ['notify-send', '-i', 'dialog-information-symbolic', 'Dynamic Island', 'นี่คือการแจ้งเตือนทดสอบ ✨'],
                            Gio.SubprocessFlags.NONE
                        );
                    } catch (e) {
                        console.error(`Failed to send test notification: ${e}`);
                    }
                });
                testRow.add_suffix(testBtn);
                testRow.activatable_widget = testBtn;
                features.add(testRow);
            }
        }
        page.add(features);

        const extras = new Adw.PreferencesGroup({title: 'Timer, Clipboard and Notification Rules'});
        extras.add(this._spinRow(settings, 'pomodoro-minutes', 'Pomodoro duration (minutes)', null, 1, 5));
        extras.add(this._spinRow(settings, 'clipboard-max-items', 'Clipboard history limit', null, 1, 3));

        const blockedEntry = new Adw.EntryRow({
            title: 'Blocked notification apps (comma-separated)',
            text: settings.get_strv('notification-blocked-apps').join(', '),
        });
        blockedEntry.connect('changed', () => {
            const list = blockedEntry.text.split(',').map(s => s.trim()).filter(Boolean);
            settings.set_strv('notification-blocked-apps', list);
        });
        extras.add(blockedEntry);
        page.add(extras);

        window.add(page);
    }

    _spinRow(settings, key, title, subtitle, step, page) {
        const [, rangeVariant] = settings.settings_schema.get_key(key).get_range().deepUnpack();
        const [lower, upper] = rangeVariant.deepUnpack();
        const row = new Adw.SpinRow({
            title,
            ...(subtitle ? {subtitle} : {}),
            adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: page}),
        });
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _choiceRow(settings, key, title, choices) {
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(choices.map(p => p[1])),
            selected: Math.max(0, choices.findIndex(p => p[0] === settings.get_string(key))),
        });
        row.connect('notify::selected', () => settings.set_string(key, choices[row.selected][0]));
        return row;
    }
}
