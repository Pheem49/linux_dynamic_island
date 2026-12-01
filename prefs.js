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

        const position = new Adw.ComboRow({
            title: 'Location',
            model: Gtk.StringList.new(POSITIONS.map(p => p[1])),
            selected: Math.max(0, POSITIONS.findIndex(p => p[0] === settings.get_string('position'))),
        });
        position.connect('notify::selected', () => settings.set_string('position', POSITIONS[position.selected][0]));

        const margin = new Adw.SpinRow({
            title: 'Distance from edge',
            subtitle: 'Pixels, distance from screen edge',
            adjustment: new Gtk.Adjustment({lower: -200, upper: 600, step_increment: 2, page_increment: 10}),
        });
        settings.bind('margin', margin, 'value', Gio.SettingsBindFlags.DEFAULT);

        const width = new Adw.SpinRow({
            title: 'Width',
            subtitle: 'Minimum width in pixels, 0 fits the content, below 0 makes the resting island tighter',
            adjustment: new Gtk.Adjustment({lower: -10, upper: 800, step_increment: 1, page_increment: 10}),
        });
        settings.bind('width', width, 'value', Gio.SettingsBindFlags.DEFAULT);

        const height = new Adw.SpinRow({
            title: 'Height',
            subtitle: 'Minimum height in pixels, 0 fits the content',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 150, step_increment: 2, page_increment: 10}),
        });
        settings.bind('height', height, 'value', Gio.SettingsBindFlags.DEFAULT);

        const textWidth = new Adw.SpinRow({
            title: 'Max text width',
            subtitle: 'Longer titles are cut with an ellipsis, lower makes the island narrower',
            adjustment: new Gtk.Adjustment({lower: 40, upper: 600, step_increment: 10, page_increment: 50}),
        });
        settings.bind('text-width', textWidth, 'value', Gio.SettingsBindFlags.DEFAULT);

        group.add(position);
        group.add(margin);
        const expandOn = new Adw.ComboRow({
            title: 'Open details on',
            model: Gtk.StringList.new(EXPAND_ON.map(p => p[1])),
            selected: Math.max(0, EXPAND_ON.findIndex(p => p[0] === settings.get_string('expand-on'))),
        });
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
        expandOn.connect('notify::selected', () => {
            settings.set_string('expand-on', EXPAND_ON[expandOn.selected][0]);
            updateExpandSubtitle();
        });

        group.add(width);
        group.add(height);
        group.add(textWidth);
        group.add(expandOn);
        group.add(this._choiceRow(settings, 'scroll-action', 'Scroll wheel on island', SCROLL_ACTIONS));
        page.add(group);

        const cover = new Adw.PreferencesGroup({title: 'Cover art'});
        const artSize = new Adw.SpinRow({
            title: 'Size',
            subtitle: 'Resting island, in pixels. Above 32 the island gets taller than the top bar',
            adjustment: new Gtk.Adjustment({lower: 16, upper: 120, step_increment: 2, page_increment: 8}),
        });
        settings.bind('art-size', artSize, 'value', Gio.SettingsBindFlags.DEFAULT);
        cover.add(artSize);
        const artSizeExpanded = new Adw.SpinRow({
            title: 'Expanded size',
            subtitle: 'Details view, in pixels',
            adjustment: new Gtk.Adjustment({lower: 32, upper: 250, step_increment: 4, page_increment: 16}),
        });
        settings.bind('art-size-expanded', artSizeExpanded, 'value', Gio.SettingsBindFlags.DEFAULT);
        cover.add(artSizeExpanded);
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
        const shape = new Adw.ComboRow({
            title: 'Shape',
            model: Gtk.StringList.new(SHAPES.map(p => p[1])),
            selected: Math.max(0, SHAPES.findIndex(p => p[0] === settings.get_string('eq-style'))),
        });
        shape.connect('notify::selected', () => settings.set_string('eq-style', SHAPES[shape.selected][0]));
        visualizer.add(shape);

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
        const pomodoroMins = new Adw.SpinRow({
            title: 'Pomodoro duration (minutes)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 120, step_increment: 1, page_increment: 5}),
        });
        settings.bind('pomodoro-minutes', pomodoroMins, 'value', Gio.SettingsBindFlags.DEFAULT);
        extras.add(pomodoroMins);

        const clipboardMax = new Adw.SpinRow({
            title: 'Clipboard history limit',
            adjustment: new Gtk.Adjustment({lower: 3, upper: 15, step_increment: 1, page_increment: 3}),
        });
        settings.bind('clipboard-max-items', clipboardMax, 'value', Gio.SettingsBindFlags.DEFAULT);
        extras.add(clipboardMax);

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
