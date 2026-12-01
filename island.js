import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {getTrackLength, getPlayerPosition, seekPlayer} from './sources/media.js';

const formatTime = us => {
    const secs = Math.max(0, Math.floor((us || 0) / 1e6));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
};

const BAR_W = 170;
const SPACING = 12;

const ART_RADIUS = {
    circle: size => size / 2,
    rounded: size => size / 4,
    square: () => 0,
};

// Resting and expanded layouts from the settings. padding is [top, right, bottom, left].
// A negative width tightens the resting island (less padding and spacing), handy around the clock.
function buildLayouts(settings) {
    const tighten = Math.max(0, -settings.get_int('width'));
    const shape = settings.get_string('art-shape');
    const radius = (size, auto) => (ART_RADIUS[shape] ?? auto)(size);
    const small = settings.get_int('art-size');
    const big = settings.get_int('art-size-expanded');
    const panelPad = Math.max(0, 3 - (small - 26) / 2);
    const compact = {
        radius: small / 2 + 5,
        padding: [5, Math.max(0, 14 - tighten), 5, 5],
        spacing: Math.max(0, SPACING - tighten),
        artSize: small,
        artRadius: radius(small, ART_RADIUS.circle),
    };
    return {
        compact,
        // Slimmer resting island so it fits inside the top bar, a bigger cover eats into the padding first
        panelCompact: {...compact, padding: [panelPad, Math.max(0, 12 - tighten), panelPad, 3]},
        expanded: {radius: 30, padding: [10, 16, 6, 12], spacing: SPACING, artSize: big, artRadius: radius(big, ART_RADIUS.rounded), expanded: true},
    };
}

const ART_BORDER = {
    none: () => 'border: none;',
    subtle: () => 'border: 1px solid rgba(255,255,255,0.3);',
    white: () => 'border: 2px solid #ffffff;',
    accent: settings => `border: 2px solid ${settings.get_string('accent-color')};`,
};

// Top bar positions: [panel box, index in box, which way the expanded island grows (0 right, 1 left)].
// 'panel-notch' wraps around the clock like the iPhone island around the camera.
const PANEL_SLOTS = {
    'panel-notch': ['_centerBox', 0, null],
    'panel-left': ['_leftBox', -1, 0],
    'panel-center-left': ['_centerBox', 0, 1],
    'panel-center-right': ['_centerBox', -1, 0],
    'panel-right': ['_rightBox', 0, 1],
};

// Damped spring (Apple Dynamic Island timing: response 0.34s, damping 0.88), t in seconds → progress
const SPRING_DURATION = 340;
const OMEGA = 2 * Math.PI / 0.34;
const ZETA = 0.88;
const OMEGA_D = OMEGA * Math.sqrt(1 - ZETA * ZETA);
const spring = t => {
    if (t >= SPRING_DURATION / 1000)
        return 1.0;
    return 1 - Math.exp(-ZETA * OMEGA * t) * (Math.cos(OMEGA_D * t) + ZETA * OMEGA / OMEGA_D * Math.sin(OMEGA_D * t));
};
const lerp = (a, b, p) => a + (b - a) * p;

// Visualizer size per shape; levels animate toward random targets while playing
const EQ_WIDTH = {bars: 21, spectrum: 30, segments: 23, solid: 30, wave: 30, ribbon: 30};
const EQ_HEIGHT = 18;
const EQ_LEVELS = 8;

const ICONS = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const icon = name => new Gio.FileIcon({file: ICONS.get_child(`${name}.svg`)});

// Gradient for the accent: the top is shifted toward yellow and lighter, so #ff6a00 gives the original #ffc24a → #ff6a00
function accentGradient(hex) {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    const h = !d ? 0 : max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const hue = (h * 60 + 15 + 360) % 360, light = Math.min(l + 0.14, 0.9);
    const a = s * Math.min(light, 1 - light);
    const k = n => (n + hue / 30) % 12;
    return [[0, 8, 4].map(n => light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))), rgb];
}

function roundedRect(cr, x, y, w, h) {
    const r = Math.min(w, h) / 2;
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function toGicon(icon, fallback = null) {
    if (!icon)
        return fallback ? new Gio.ThemedIcon({name: fallback}) : null;
    if (typeof icon !== 'string') {
        if (icon instanceof Gio.Icon)
            return icon;
        return fallback ? new Gio.ThemedIcon({name: fallback}) : null;
    }
    const trimmed = icon.trim();
    if (!trimmed)
        return fallback ? new Gio.ThemedIcon({name: fallback}) : null;
    if (trimmed.startsWith('/') || trimmed.startsWith('file://')) {
        try {
            return Gio.FileIcon.new(Gio.File.new_for_commandline_arg(trimmed));
        } catch {
            return fallback ? new Gio.ThemedIcon({name: fallback}) : null;
        }
    }
    try {
        return Gio.Icon.new_for_string(trimmed);
    } catch {
        return new Gio.ThemedIcon({name: trimmed});
    }
}

export const Island = GObject.registerClass(
class Island extends St.BoxLayout {
    _init(settings) {
        super._init({
            style_class: 'di-island',
            vertical: true,
            reactive: true,
            track_hover: true,
            visible: false,
            clip_to_allocation: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.0}),
        });
        this._settings = settings;
        this._player = null;
        this._hasMusic = false;
        this._expanded = false;
        this._shown = false;
        this._trackKey = null;
        this._indicators = new Map();
        this._indicatorData = new Map();
        this._drawerOpen = false;
        this._indicatorsPeeking = true;
        this._indicatorAutoHideId = 0;
        this._activeNotification = null;
        this._toastActive = false;
        this._inFullscreen = false;
        this._tucked = false;
        this._dragStartY = 0;
        this._isDragging = false;
        this._toastId = 0;
        this._hoverId = 0;
        this._seekId = 0;
        this._trackLengthUs = 0;
        this._lastScrollTrackMs = 0;
        this._timeline = null;
        this._morphing = false;
        this._cachedHeight = Math.max(0, settings.get_int('height'));
        this._cachedWidth = Math.max(0, settings.get_int('width'));
        this._cachedTextWidth = settings.get_int('text-width');
        this._cachedArtBorder = settings.get_string('art-border');
        this._layouts = buildLayouts(settings);
        this._layout = this._layouts.compact;
        this._geometry = this._layout;
        this._slot = null;
        this._position = null;
        this._restWidth = 0;
        this._artBackground = '';
        this._artCancellable = new Gio.Cancellable();
        this._levels = new Array(EQ_LEVELS).fill(0);
        this._targets = new Array(EQ_LEVELS).fill(0);
        this._phase = 0;
        this._accent = accentGradient(settings.get_string('accent-color'));

        this._row = new St.BoxLayout({vertical: false, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this.add_child(this._row);

        this._artIcon = new St.Icon({
            style_class: 'di-art-icon',
            icon_size: 16,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._art = new St.Bin({
            style_class: 'di-art',
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        this._art.set_child(this._artIcon);
        this._art.connect('button-release-event', () => {
            if (!this._expanded)
                return Clutter.EVENT_PROPAGATE;
            this._player?.raise();
            return Clutter.EVENT_STOP;
        });
        this._row.add_child(this._art);

        // Gap the clock shows through in notch mode
        this._notch = new St.Widget({visible: false, x_expand: true});
        this._notch.connect('notify::x', () => this._reposition());

        this._text = new St.BoxLayout({
            style_class: 'di-text',
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: `max-width: ${this._cachedTextWidth}px;`,
        });
        this._source = new St.BoxLayout({style_class: 'di-source', visible: false, reactive: true});
        this._source.connect('button-release-event', () => {
            this._player?.raise();
            return Clutter.EVENT_STOP;
        });
        this._sourceIcon = new St.Icon({style_class: 'di-source-icon'});
        this._sourceLabel = new St.Label({style_class: 'di-source-label', y_align: Clutter.ActorAlign.CENTER});
        this._source.add_child(this._sourceIcon);
        this._source.add_child(this._sourceLabel);
        this._text.add_child(this._source);
        this._title = new St.Label({style_class: 'di-title'});
        this._artist = new St.Label({style_class: 'di-artist', visible: false});
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._artist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._text.add_child(this._title);
        this._text.add_child(this._artist);
        this._row.add_child(this._text);
        this._row.add_child(this._notch);

        this._eq = new St.DrawingArea({height: EQ_HEIGHT, y_align: Clutter.ActorAlign.CENTER});
        this._eq.connect('repaint', area => this._drawEq(area));
        this._eq.width = this._eqWidth();
        this._row.add_child(this._eq);
        this._eqTimeline = new Clutter.Timeline({actor: this._eq, duration: 1000, repeat_count: -1});
        this._eqTimeline.connect('new-frame', () => this._stepEq(this._eqTimeline.get_delta() / 1000));
        this._eqTimeline.start();

        this._controls = new St.BoxLayout({visible: false, y_align: Clutter.ActorAlign.CENTER});
        this._controls.add_child(this._button('previous', () => this._player?.previous()));
        this._playButton = this._button('pause', () => this._player?.playPause());
        this._playButton.add_style_class_name('di-play');
        this._controls.add_child(this._playButton);
        this._controls.add_child(this._button('next', () => this._player?.next()));
        this._row.add_child(this._controls);

        this._indicatorBox = new St.BoxLayout({style_class: 'di-indicators', visible: false, y_align: Clutter.ActorAlign.CENTER});
        this._row.add_child(this._indicatorBox);

        this._toastBox = new St.BoxLayout({style_class: 'di-toast', visible: false, y_align: Clutter.ActorAlign.CENTER});
        this._toastIcon = new St.Icon({style_class: 'di-toast-icon'});
        this._toastBar = new St.Widget({
            style_class: 'di-level',
            width: BAR_W,
            y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._toastFill = new St.Widget({style_class: 'di-level-fill', width: 0});
        this._toastBar.add_child(this._toastFill);

        this._toastTextBox = new St.BoxLayout({style_class: 'di-toast-text', vertical: true, y_align: Clutter.ActorAlign.CENTER});
        this._toastLabel = new St.Label({style_class: 'di-toast-label'});
        this._toastLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._toastSubLabel = new St.Label({style_class: 'di-toast-sublabel', visible: false});
        this._toastSubLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._toastTextBox.add_child(this._toastLabel);
        this._toastTextBox.add_child(this._toastSubLabel);
        this._toastActionsBox = new St.BoxLayout({style_class: 'di-toast-actions', visible: false});
        this._toastTextBox.add_child(this._toastActionsBox);

        this._toastBox.add_child(this._toastIcon);
        this._toastBox.add_child(this._toastBar);
        this._toastBox.add_child(this._toastTextBox);
        this._row.add_child(this._toastBox);

        this._seekBox = new St.BoxLayout({style_class: 'di-seek-box', visible: false, y_align: Clutter.ActorAlign.CENTER});
        this._seekElapsed = new St.Label({style_class: 'di-seek-time', text: '0:00', y_align: Clutter.ActorAlign.CENTER});
        this._seekTrack = new St.Widget({
            style_class: 'di-seek-track',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            layout_manager: new Clutter.BinLayout(),
        });
        this._seekFill = new St.Widget({style_class: 'di-seek-fill', width: 0});
        this._seekTrack.add_child(this._seekFill);
        this._seekTrack.connect('button-release-event', (_actor, event) => {
            if (!this._player || this._trackLengthUs <= 0)
                return Clutter.EVENT_PROPAGATE;
            const [clickX] = event.get_coords();
            const [trackX] = this._seekTrack.get_transformed_position();
            const trackW = this._seekTrack.width;
            if (trackW <= 0)
                return Clutter.EVENT_PROPAGATE;
            const ratio = Math.max(0, Math.min(1, (clickX - trackX) / trackW));
            const targetUs = Math.round(ratio * this._trackLengthUs);
            seekPlayer(this._player, targetUs);
            this._seekFill.width = Math.round(trackW * ratio);
            this._seekElapsed.text = formatTime(targetUs);
            return Clutter.EVENT_STOP;
        });
        this._seekTotal = new St.Label({style_class: 'di-seek-time', text: '0:00', y_align: Clutter.ActorAlign.CENTER});
        this._seekBox.add_child(this._seekElapsed);
        this._seekBox.add_child(this._seekTrack);
        this._seekBox.add_child(this._seekTotal);
        this.add_child(this._seekBox);

        this._drawerBox = new St.BoxLayout({style_class: 'di-drawer', vertical: true, visible: false});
        this.add_child(this._drawerBox);

        this._secondaryPill = new St.Button({
            style_class: 'di-secondary-pill',
            reactive: true,
            visible: false,
            can_focus: false,
        });
        this._secondaryPillBox = new St.BoxLayout({style_class: 'di-chip-box'});
        this._secondaryPillIcon = new St.Icon({style_class: 'di-chip-icon'});
        this._secondaryPillLabel = new St.Label({style_class: 'di-chip-label', y_align: Clutter.ActorAlign.CENTER});
        this._secondaryPillBox.add_child(this._secondaryPillIcon);
        this._secondaryPillBox.add_child(this._secondaryPillLabel);
        this._secondaryPill.set_child(this._secondaryPillBox);
        this._secondaryPillAction = null;
        this._secondaryPill.connect('clicked', () => this._secondaryPillAction?.());
        Main.layoutManager.addChrome(this._secondaryPill);

        this._handle = new St.Widget({
            style_class: 'di-handle',
            x_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            visible: false,
        });
        this._handle.connect('button-release-event', () => {
            if (this._tucked)
                this._untuck();
            else
                this._tuck();
            return Clutter.EVENT_STOP;
        });
        this.add_child(this._handle);

        this._place();
        this._inFullscreen = this._checkFullscreen();
        this._applyGeometry(this._compact());

        this.connect('notify::hover', () => this._onHover());
        this.connect('scroll-event', (_actor, event) => this._onScroll(event));
        this.connect('notify::width', () => {
            if (!this._morphing)
                this._reposition();
        });
        this.connect('notify::height', () => {
            if (!this._morphing)
                this._reposition();
        });
        this.connect('destroy', () => this._onDestroy());
        global.display.connectObject('in-fullscreen-changed', () => this._onFullscreenChanged(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._onFullscreenChanged();
            this._reposition();
        }, this);
        settings.connectObject(
            'changed::hide-in-fullscreen', () => this._refresh(),
            'changed::always-on-live-activities', () => {
                if (settings.get_boolean('always-on-live-activities')) {
                    this._clearIndicatorHideTimer();
                    this._indicatorsPeeking = true;
                } else {
                    this._peekIndicators();
                }
                this._refresh();
            },
            'changed::show-seek-bar', () => this._refresh(),
            'changed::enable-split-pill', () => this._refresh(),
            'changed::position', () => this._place(),
            'changed::eq-style', () => this._setEqStyle(),
            'changed::width', () => this._updateLayouts(),
            'changed::height', () => this._updateLayouts(),
            'changed::art-size', () => this._updateLayouts(),
            'changed::art-size-expanded', () => this._updateLayouts(),
            'changed::art-shape', () => this._updateLayouts(),
            'changed::art-border', () => {
                this._cachedArtBorder = settings.get_string('art-border');
                this._applyGeometry(this._geometry);
            },
            'changed::art-compact', () => this._refresh(),
            'changed::art-spin', () => this._syncSpin(),
            'changed::text-width', () => {
                this._cachedTextWidth = settings.get_int('text-width');
                this._text.style = `max-width: ${this._cachedTextWidth}px;`;
                this._refresh();
            },
            'changed::accent-color', () => {
                this._accent = accentGradient(settings.get_string('accent-color'));
                this._eq.queue_repaint();
                this._applyGeometry(this._geometry);
            },
            'changed::expand-on', () => {
                if (this._hoverId) {
                    GLib.source_remove(this._hoverId);
                    this._hoverId = 0;
                }
                this._setExpanded(false);
            },
            'changed', () => this._reposition(), this);
        this._eqId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => this._tickEq());
    }

    _onDestroy() {
        this._activeNotification = null;
        GLib.source_remove(this._eqId);
        this._eqTimeline.stop();
        if (this._timeline) {
            this._timeline.stop();
            this._timeline = null;
        }
        if (this._toastId)
            GLib.source_remove(this._toastId);
        if (this._hoverId)
            GLib.source_remove(this._hoverId);
        if (this._seekId) {
            GLib.source_remove(this._seekId);
            this._seekId = 0;
        }
        this._clearIndicatorHideTimer();
        this._secondaryPill?.destroy();
        this._secondaryPill = null;
        this._timeline?.stop();
        this._artCancellable.cancel();
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.panel.statusArea.dateMenu?.container.disconnectObject(this);
        Main.panel.statusArea.dateMenu?.disconnectObject(this);
        Main.panel.statusArea.dateMenu?.menu.disconnectObject(this);
    }

    // The slot is our parent: destroying it from the destroy handler makes Clutter destroy us twice and abort the shell
    destroy() {
        const slot = this._slot;
        this._slot = null;
        super.destroy();
        slot?.destroy();
    }

    _isNotch() {
        return !!this._slot && this._position === 'panel-notch' && !!Main.panel.statusArea.dateMenu;
    }

    _expandedGeometry() {
        const expanded = this._layouts.expanded;
        // In notch mode the clock sits in the top of the expanded island
        if (!this._isNotch())
            return expanded;
        const padding = [...expanded.padding];
        padding[0] += Main.panel.height;
        // Hangs from the top edge like the macOS notch: square top, round bottom
        return {...expanded, padding, topRadius: 0};
    }

    _compact() {
        return this._slot ? this._layouts.panelCompact : this._layouts.compact;
    }

    _updateLayouts() {
        this._cachedHeight = Math.max(0, this._settings.get_int('height'));
        this._cachedWidth = Math.max(0, this._settings.get_int('width'));
        this._layouts = buildLayouts(this._settings);
        this._refresh();
    }

    // Vinyl mode: the cover turns while playing and stops where it is when paused
    _syncSpin() {
        const enabled = this._settings.get_boolean('art-spin');
        const spin = enabled && this._hasMusic && this._player?.status === 'Playing';
        if (spin === !!this._art.get_transition('di-spin'))
            return;
        if (spin) {
            // Plain transition, not ease(): ease() keeps the shell in "busy" mode for as long as it runs
            const angle = this._art.rotation_angle_z % 360;
            const transition = new Clutter.PropertyTransition({
                property_name: 'rotation-angle-z',
                duration: 8000,
                repeat_count: -1,
                progress_mode: Clutter.AnimationMode.LINEAR,
            });
            transition.set_from(angle);
            transition.set_to(angle + 360);
            this._art.add_transition('di-spin', transition);
        } else {
            this._art.remove_transition('di-spin');
            if (!enabled)
                this._art.rotation_angle_z = 0;
        }
    }

    // Puts the island in a top bar slot, or floating as top chrome for the screen positions
    _place() {
        const position = this._settings.get_string('position');
        if (position === this._position)
            return;
        this._position = position;
        this.pivot_point = new Graphene.Point({x: 0.5, y: position.startsWith('bottom') ? 1.0 : 0.0});
        Main.panel.statusArea.dateMenu?.container.disconnectObject(this);
        Main.panel.statusArea.dateMenu?.disconnectObject(this);
        Main.panel.statusArea.dateMenu?.menu.disconnectObject(this);
        if (this._slot) {
            this._slot.remove_child(this);
            this._slot.destroy();
            this._slot = null;
        } else if (this.get_parent()) {
            Main.layoutManager.removeChrome(this);
        }

        const target = PANEL_SLOTS[position];
        if (target) {
            // Empty slot reserves room for the resting island; the expanded island overlaps its neighbours
            this._slot = new St.Widget({width: 0});
            this._slot.connect('notify::width', () => this._reposition());
            Main.panel[target[0]].insert_child_at_index(this._slot, target[1]);
            this._slot.add_child(this);
            if (this._isNotch()) {
                const clock = Main.panel.statusArea.dateMenu.container;
                const sync = () => {
                    this._notch.width = clock.width;
                    this._reposition();
                };
                clock.connectObject('notify::width', sync, 'notify::x', sync, this);
                const dateMenu = Main.panel.statusArea.dateMenu;
                dateMenu.connectObject('notify::hover', () => this._onHover(), this);
                dateMenu.menu.connectObject('open-state-changed', () => this._onHover(), this);
                sync();
            }
        } else {
            Main.layoutManager.addTopChrome(this);
        }
        // Reparenting cuts the show animation short, which would leave a shown island invisible
        if (this._shown) {
            this.remove_all_transitions();
            this.set({opacity: 255, scale_x: 1, scale_y: 1});
        }
        this._refresh();
    }

    _fitSlot() {
        // The notch island sits behind the clock, so it takes no room in the top bar
        if (this._slot && !this._layout.expanded && !this._isNotch())
            this._slot.ease({width: this._shown ? this._restWidth : 0, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    vfunc_button_press_event(event) {
        if (event.get_button() === Clutter.BUTTON_PRIMARY) {
            const [, y] = event.get_coords();
            this._dragStartY = y;
            this._isDragging = true;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_motion_event(event) {
        if (this._isDragging) {
            const [, y] = event.get_coords();
            const deltaY = y - this._dragStartY;
            if (this._tucked) {
                if (deltaY > 8) {
                    this._isDragging = false;
                    this._untuck();
                    return Clutter.EVENT_STOP;
                }
            } else {
                if (deltaY < -10) {
                    this._isDragging = false;
                    this._tuck();
                    return Clutter.EVENT_STOP;
                }
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_button_release_event(event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        if (this._isDragging) {
            this._isDragging = false;
            const [, y] = event.get_coords();
            const deltaY = y - this._dragStartY;
            if (this._tucked && deltaY > 8) {
                this._untuck();
                return Clutter.EVENT_STOP;
            }
            if (!this._tucked && deltaY < -10) {
                this._tuck();
                return Clutter.EVENT_STOP;
            }
        }

        if (this._activeNotification) {
            const notif = this._activeNotification;
            this.dismissToast();
            try {
                notif.activate();
            } catch (e) {
                console.warn(`Dynamic Island: failed to activate notification: ${e}`);
            }
            return Clutter.EVENT_STOP;
        }

        if (this._toastActive) {
            this.dismissToast();
            return Clutter.EVENT_STOP;
        }

        if (this._tucked) {
            this._untuck();
            return Clutter.EVENT_STOP;
        }

        const expandOn = this._settings.get_string('expand-on');

        // When expanded, clicking toggles it closed (in click or both mode)
        if (this._expanded && this._hasMusic) {
            if (expandOn === 'click' || expandOn === 'both') {
                this._setExpanded(false);
                return Clutter.EVENT_STOP;
            }
            this._player?.raise();
            return Clutter.EVENT_STOP;
        }

        // First click opens the details (in click or both mode)
        if (!this._expanded && this._hasMusic && expandOn !== 'hover') {
            this._setExpanded(true);
            return Clutter.EVENT_STOP;
        }

        if (this._hasMusic) {
            this._player?.raise();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_STOP;
    }

    _button(name, callback) {
        const button = new St.Button({style_class: 'di-btn', child: new St.Icon({gicon: icon(name)})});
        button.connect('clicked', callback);
        return button;
    }

    // source is the app playing: {name, icon}
    setPlayer(player, source) {
        this._player = player;
        this._playerSource = source;
        this._hasMusic = !!player && !!player.trackTitle && player.status !== 'Stopped';
        this._trackLengthUs = this._hasMusic ? getTrackLength(player) : 0;
        if (this._hasMusic) {
            this._seekTotal.text = formatTime(this._trackLengthUs);
            this._playButton.child.gicon = icon(player.status === 'Playing' ? 'pause' : 'play');
            this._sourceIcon.gicon = toGicon(source?.icon);
            this._sourceLabel.text = source?.name ?? '';
            this._source.visible = this._expanded && !!source?.name;
            const key = `${player.trackTitle}\n${player.trackArtists.join(', ')}\n${player.trackCoverUrl}`;
            if (key !== this._trackKey) {
                this._trackKey = key;
                this._swapTrack(player);
            } else if (!player.trackCoverUrl && this._artIcon.visible) {
                const fallback = source?.icon ?? 'audio-x-generic-symbolic';
                this._artIcon.gicon = toGicon(fallback, 'audio-x-generic-symbolic');
            }
        }
        this._refresh();
        this._syncSpin();
        this._tickEq();
    }

    // Temporary takeover of the island (volume, brightness, charger, Bluetooth, notifications)
    toast(icon, text, {level = null, color = null, subtitle = null, notification = null, actions = null, duration = 2500} = {}) {
        const gicon = toGicon(icon);
        this._toastIcon.gicon = gicon;
        this._toastIcon.visible = !!gicon;
        this._toastIcon.style = color ? `color: ${color};` : null;
        this._toastLabel.text = text || (subtitle ? '' : 'Notification');
        this._toastLabel.visible = !!this._toastLabel.text;
        this._toastSubLabel.text = subtitle ?? '';
        this._toastSubLabel.visible = !!subtitle;
        this._toastBar.visible = level !== null;
        this._activeNotification = notification ?? null;
        this._toastActionsBox.destroy_all_children();
        const hasActions = Array.isArray(actions) && actions.length > 0;
        this._toastActionsBox.visible = hasActions;
        if (hasActions) {
            for (const act of actions) {
                const btn = new St.Button({
                    style_class: 'di-toast-action-btn',
                    label: act.label,
                    can_focus: false,
                });
                btn.connect('clicked', () => {
                    act.onClick?.();
                    this.dismissToast();
                });
                this._toastActionsBox.add_child(btn);
            }
        }
        if (level !== null) {
            this._toastFill.ease({
                width: Math.round(BAR_W * Math.max(0, Math.min(level, 1))),
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        const wasActive = this._toastActive;
        this._toastActive = true;
        this._toastBox.remove_all_transitions();
        if (this._toastId)
            GLib.source_remove(this._toastId);
        this._toastId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
            this._toastId = 0;
            this.dismissToast();
            return GLib.SOURCE_REMOVE;
        });

        if (this._tucked) {
            this.remove_all_transitions();
            this.remove_style_class_name('di-island-tucked');
            this.add_style_class_name('di-island');
            this._row.visible = true;
            this._row.opacity = 255;
            this._handle.visible = false;
            const monitor = Main.layoutManager.primaryMonitor;
            if (monitor) {
                const [vertical] = this._settings.get_string('position').split('-');
                const margin = this._settings.get_int('margin');
                const hasTopBar = Main.panel && Main.panel.visible && Math.abs(Main.panel.y - monitor.y) < 5;
                const topOffset = hasTopBar ? Main.panel.height : 0;
                const targetY = vertical === 'top'
                    ? monitor.y + topOffset + margin
                    : monitor.y + monitor.height - (this.height > 0 ? this.height : 36) - margin;
                this.ease({
                    y: targetY,
                    duration: 240,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        }

        this._refresh();
        if (!wasActive) {
            this._toastBox.opacity = 0;
            this._toastBox.ease({opacity: 255, duration: 220, delay: 60, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        } else {
            this._toastBox.opacity = 255;
        }
    }

    dismissToast() {
        if (this._toastId) {
            GLib.source_remove(this._toastId);
            this._toastId = 0;
        }
        if (!this._toastActive)
            return;
        this._toastActive = false;
        this._toastBox.remove_all_transitions();
        this._toastBox.ease({
            opacity: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._activeNotification = null;
                if (this._tucked) {
                    const monitor = Main.layoutManager.primaryMonitor;
                    const targetY = monitor ? monitor.y : 0;
                    this._row.ease({
                        opacity: 0,
                        duration: 140,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                    this.ease({
                        y: targetY,
                        scale_y: 0.6,
                        duration: 200,
                        mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                        onComplete: () => {
                            this.set({scale_y: 1});
                            this._refresh();
                        },
                    });
                } else {
                    this._refresh();
                }
            },
        });
    }

    // Small persistent indicator (screen recording, download progress); null removes it
    setIndicator(key, opts) {
        let chip = this._indicators.get(key);
        if (!opts) {
            this._indicatorData.delete(key);
            if (chip) {
                chip.destroy();
                this._indicators.delete(key);
                this._refresh();
            }
            return;
        }
        this._indicatorData.set(key, opts);
        const added = !chip;
        if (added) {
            chip = new St.Button({style_class: 'di-chip', can_focus: false, reactive: !!opts.onClick});
            chip.set_child(new St.BoxLayout({style_class: 'di-chip-box'}));
            chip.child.add_child(new St.Icon({style_class: 'di-chip-icon'}));
            chip.child.add_child(new St.Label({style_class: 'di-chip-label', y_align: Clutter.ActorAlign.CENTER}));
            if (opts.onClick)
                chip.connect('clicked', () => this._indicatorData.get(key)?.onClick?.());
            this._indicatorBox.add_child(chip);
            this._indicators.set(key, chip);
        }
        const [icon, label] = chip.child.get_children();
        icon.gicon = toGicon(opts.icon);
        icon.style = opts.color ? `color: ${opts.color};` : null;
        label.text = opts.text ?? '';
        label.visible = !!opts.text;
        if (added || this._secondaryPill?.visible)
            this._refresh();
        if (added || label.text !== '' || !this._settings.get_boolean('always-on-live-activities'))
            this._peekIndicators();
    }

    _clearIndicatorHideTimer() {
        if (this._indicatorAutoHideId) {
            GLib.source_remove(this._indicatorAutoHideId);
            this._indicatorAutoHideId = 0;
        }
    }

    _peekIndicators() {
        const wasPeeking = this._indicatorsPeeking;
        this._clearIndicatorHideTimer();
        this._indicatorsPeeking = true;
        if (!wasPeeking)
            this._refresh();
        if (this._settings.get_boolean('always-on-live-activities'))
            return;
        this._indicatorAutoHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3500, () => {
            this._indicatorAutoHideId = 0;
            if (this.hover || this._drawerOpen)
                return GLib.SOURCE_REMOVE;
            this._indicatorsPeeking = false;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    toggleDrawer(title, items) {
        if (this._drawerOpen) {
            this.hideDrawer();
            return;
        }
        this._drawerBox.destroy_all_children();
        const header = new St.Label({style_class: 'di-drawer-title', text: title});
        this._drawerBox.add_child(header);
        for (const item of items) {
            const btn = new St.Button({style_class: 'di-drawer-item', can_focus: false, x_expand: true});
            const lbl = new St.Label({text: item.label, y_align: Clutter.ActorAlign.CENTER});
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            btn.set_child(lbl);
            btn.connect('clicked', () => item.onClick?.());
            this._drawerBox.add_child(btn);
        }
        this._drawerOpen = true;
        this._refresh();
    }

    hideDrawer() {
        if (!this._drawerOpen)
            return;
        this._drawerOpen = false;
        this._drawerBox.destroy_all_children();
        this._peekIndicators();
        this._refresh();
    }

    _checkFullscreen() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return false;
        if (typeof monitor.inFullscreen === 'boolean')
            return monitor.inFullscreen;
        return global.display.get_monitor_in_fullscreen(monitor.index);
    }

    _onFullscreenChanged() {
        const inFullscreen = this._checkFullscreen();
        if (this._inFullscreen === inFullscreen)
            return;
        this._inFullscreen = inFullscreen;
        if (inFullscreen)
            this._setExpanded(false);
        this._refresh();
        this._reposition();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._reposition();
            return GLib.SOURCE_REMOVE;
        });
    }

    _tuck() {
        if (this._tucked)
            return;
        const monitor = Main.layoutManager.primaryMonitor;
        const targetY = monitor ? monitor.y : 0;
        this._row.ease({
            opacity: 0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this.ease({
            y: targetY,
            scale_y: 0.6,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                this.set({scale_y: 1});
                this._tucked = true;
                this._refresh();
                this._handle.set({opacity: 0});
                this._handle.ease({
                    opacity: 255,
                    duration: 160,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            },
        });
    }

    _untuck() {
        if (!this._tucked)
            return;
        this._tucked = false;
        this._refresh();
        this._row.set({opacity: 0});
        this.set({translation_y: -10, opacity: 0});
        this.ease({
            translation_y: 0,
            opacity: 255,
            duration: 280,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                this.set({translation_y: 0});
                this._reposition();
            },
        });
        this._row.ease({
            opacity: 255,
            duration: 240,
            delay: 60,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _morphTucked() {
        this._timeline?.stop();
        this._timeline = null;
        this._morphing = false;
        this._row.visible = false;
        this._row.opacity = 0;
        this._handle.visible = true;
        this._handle.opacity = 255;
        this.remove_style_class_name('di-island');
        this.add_style_class_name('di-island-tucked');
        this.style = 'border-radius: 0 0 8px 8px; padding: 2px 10px 4px 10px; min-width: 50px; min-height: 7px; background-color: rgba(0, 0, 0, 0.88); box-shadow: 0 2px 8px rgba(0,0,0,0.5);';
        this.set_size(-1, -1);
        this._reposition();
    }

    // Shows/hides each part for the current state, springing the island to its new size
    _refresh() {
        const hasIndicators = this._indicators.size > 0;
        const hideForFullscreen = this._inFullscreen && this._settings.get_boolean('hide-in-fullscreen');
        const showMusic = this._hasMusic && !this._toastActive;
        const alwaysOn = this._settings.get_boolean('always-on-live-activities');
        const showIndicators = !this._toastActive && hasIndicators
            && (alwaysOn || this._indicatorsPeeking || this._hasMusic || this._drawerOpen);
        const splitPill = showMusic && showIndicators && !this._expanded && !this._slot
            && !this._tucked && !hideForFullscreen && this._settings.get_boolean('enable-split-pill');
        const hasContent = (showMusic || showIndicators) && !hideForFullscreen;

        if (this._tucked && !this._toastActive) {
            this._secondaryPill?.hide();
            this._morphTucked();
            this._setShown(hasContent);
            return;
        }

        if (splitPill) {
            const firstOpts = this._indicatorData.values().next().value;
            this._secondaryPillIcon.gicon = toGicon(firstOpts.icon);
            this._secondaryPillIcon.style = firstOpts.color ? `color: ${firstOpts.color};` : null;
            this._secondaryPillLabel.text = firstOpts.text ?? '';
            this._secondaryPillLabel.visible = !!firstOpts.text;
            this._secondaryPillAction = firstOpts.onClick ?? null;
            this._secondaryPill.show();
        } else {
            this._secondaryPill?.hide();
        }

        this._morph(() => {
            this.remove_style_class_name('di-island-tucked');
            this.add_style_class_name('di-island');
            this._row.visible = true;
            this._row.opacity = 255;
            const music = showMusic;
            const expanded = music && this._expanded;
            const notch = this._isNotch() && !expanded;
            this._art.visible = music && (expanded || this._settings.get_boolean('art-compact'));
            this._text.visible = music && !notch;
            this._notch.visible = notch;
            this._artist.visible = expanded;
            this._source.visible = expanded && !!this._sourceLabel.text;
            this._controls.visible = expanded;
            this._eq.visible = music && !expanded;
            this._indicatorBox.visible = showIndicators && !splitPill;
            this._toastBox.visible = this._toastActive;
            this._seekBox.visible = expanded && this._settings.get_boolean('show-seek-bar') && this._trackLengthUs > 0;
            this._drawerBox.visible = this._drawerOpen && !this._toastActive;
            this._handle.visible = expanded && !this._slot;
        });
        this._syncSeekTimer();
        this._setShown(hasContent || this._toastActive);
        this._fitSlot();
    }

    _setShown(shown) {
        if (shown === this._shown)
            return;
        this._shown = shown;
        this.remove_all_transitions();
        if (shown) {
            this.show();
            this._reposition();
            this.set({opacity: 0, scale_x: 0.92, scale_y: 0.92, translation_y: -8});
            this.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                translation_y: 0,
                duration: 280,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    this.set({scale_x: 1, scale_y: 1, translation_y: 0, opacity: 255});
                    this._reposition();
                },
            });
        } else {
            this.ease({
                opacity: 0,
                scale_x: 0.92,
                scale_y: 0.92,
                translation_y: -8,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_IN_CUBIC,
                onComplete: () => {
                    this.hide();
                    this.set({scale_x: 1, scale_y: 1, translation_y: 0, opacity: 0});
                },
            });
        }
    }

    _onHover() {
        if (this._tucked && !this._toastActive)
            return;

        // Small hover intent delay so passing the mouse over the island doesn't make it jump
        if (this._hoverId)
            GLib.source_remove(this._hoverId);
        this._hoverId = 0;
        const dateMenu = Main.panel.statusArea.dateMenu;
        // Open calendar collapses the island so it doesn't sit under the menu
        const hover = this._isNotch()
            ? (this.hover || dateMenu.hover) && !dateMenu.menu.isOpen
            : this.hover;
        if (this._toastActive && this._toastId && hover) {
            GLib.source_remove(this._toastId);
            this._toastId = 0;
        } else if (!hover && !this._drawerOpen && this._indicators.size > 0
            && !this._settings.get_boolean('always-on-live-activities')) {
            this._peekIndicators();
        } else if (this._toastActive && !this._toastId && !hover) {
            this._toastId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this.dismissToast();
                return GLib.SOURCE_REMOVE;
            });
        }

        // In click mode or when tucked, hover never opens or closes details
        if (this._settings.get_string('expand-on') === 'click' || this._tucked)
            return;

        this._hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, hover ? 90 : 220, () => {
            this._hoverId = 0;
            this._setExpanded(hover);
            return GLib.SOURCE_REMOVE;
        });
    }

    _setExpanded(expanded) {
        if (expanded === this._expanded)
            return;
        this._expanded = expanded;
        if (expanded) {
            this._refresh();
            if (!this._hasMusic || this._toastActive)
                return;
            this._eq.ease({
                opacity: 0,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => { this._eq.visible = false; },
            });
            for (const actor of [this._source, this._artist, this._controls]) {
                actor.opacity = 0;
                actor.visible = true;
                actor.ease({
                    opacity: 255,
                    duration: 240,
                    delay: 90,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        } else {
            this._refresh();
            if (!this._hasMusic || this._toastActive)
                return;
            this._eq.visible = true;
            this._eq.opacity = 0;
            this._eq.ease({
                opacity: 255,
                duration: 200,
                delay: 80,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _onScroll(event) {
        const action = this._settings.get_string('scroll-action');
        if (action === 'none' || this._tucked)
            return Clutter.EVENT_PROPAGATE;
        const dir = event.get_scroll_direction();
        if (dir !== Clutter.ScrollDirection.UP && dir !== Clutter.ScrollDirection.DOWN)
            return Clutter.EVENT_PROPAGATE;
        const delta = dir === Clutter.ScrollDirection.UP ? 1 : -1;

        if (action === 'volume') {
            const mixer = Volume.getMixerControl();
            const sink = mixer?.get_default_sink();
            if (!sink)
                return Clutter.EVENT_PROPAGATE;
            const maxVol = mixer.get_vol_max_norm();
            const step = Math.round(maxVol * 0.05);
            const nextVol = Math.max(0, Math.min(maxVol, sink.volume + delta * step));
            sink.volume = nextVol;
            sink.push_volume();
            if (sink.is_muted && delta > 0)
                sink.change_is_muted(false);
            const level = maxVol > 0 ? nextVol / maxVol : 0;
            const iconName = level <= 0 ? 'audio-volume-muted-symbolic'
                : level < 0.33 ? 'audio-volume-low-symbolic'
                : level < 0.66 ? 'audio-volume-medium-symbolic'
                : 'audio-volume-high-symbolic';
            this.toast(iconName, null, {level, duration: 1500});
            return Clutter.EVENT_STOP;
        }

        if (action === 'track' && this._player) {
            const now = GLib.get_monotonic_time() / 1000;
            if (now - this._lastScrollTrackMs < 250)
                return Clutter.EVENT_STOP;
            this._lastScrollTrackMs = now;
            if (delta > 0)
                this._player.previous();
            else
                this._player.next();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncSeekTimer() {
        const active = this._expanded && this._hasMusic && !this._toastActive
            && this._settings.get_boolean('show-seek-bar') && this._trackLengthUs > 0;
        if (!active) {
            if (this._seekId) {
                GLib.source_remove(this._seekId);
                this._seekId = 0;
            }
            return;
        }
        this._updateSeekBar();
        if (!this._seekId && this._player?.status === 'Playing') {
            this._seekId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._updateSeekBar();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (this._seekId && this._player?.status !== 'Playing') {
            GLib.source_remove(this._seekId);
            this._seekId = 0;
        }
    }

    _updateSeekBar() {
        if (!this._player || this._trackLengthUs <= 0)
            return;
        getPlayerPosition(this._player, posUs => {
            if (!this._seekTrack || this._trackLengthUs <= 0)
                return;
            const ratio = Math.max(0, Math.min(1, posUs / this._trackLengthUs));
            this._seekElapsed.text = formatTime(posUs);
            const trackW = this._seekTrack.width;
            if (trackW > 0)
                this._seekFill.width = Math.round(trackW * ratio);
        });
    }

    // Applies a layout change, then springs size, corners, padding and cover to the new state.
    // Animated per frame and rounded to whole pixels so text and icons stay sharp while moving.
    _morph(change) {
        const [fromWidth, fromHeight] = this.get_size();
        const from = this._geometry;
        const fromLayout = this._layout;
        this._timeline?.stop();
        this._timeline = null;

        this.set_size(-1, -1);
        change();
        const musicActive = this._hasMusic && !this._toastActive;
        this._layout = this._expanded && musicActive ? this._expandedGeometry() : this._compact();
        const to = this._layout;
        this._applyGeometry(to);
        const [, toWidth] = this.get_preferred_width(-1);
        if (!to.expanded)
            this._restWidth = toWidth;
        if (!this._shown || !fromWidth)
            return;

        const [, toHeight] = this.get_preferred_height(toWidth);
        if (toWidth === fromWidth && toHeight === fromHeight && to === fromLayout)
            return;
        this._applyGeometry(from, fromWidth, fromHeight);

        this._morphing = true;
        const timeline = new Clutter.Timeline({actor: this, duration: SPRING_DURATION});
        timeline.connect('new-frame', () => {
            const p = spring(timeline.get_elapsed_time() / 1000);
            this._applyGeometry({
                radius: lerp(from.radius, to.radius, p),
                topRadius: lerp(from.topRadius ?? from.radius, to.topRadius ?? to.radius, p),
                padding: from.padding.map((v, i) => lerp(v, to.padding[i], p)),
                spacing: lerp(from.spacing, to.spacing, p),
                artSize: lerp(from.artSize, to.artSize, p),
                artRadius: lerp(from.artRadius, to.artRadius, p),
            }, lerp(fromWidth, toWidth, p), lerp(fromHeight, toHeight, p));
        });
        timeline.connect('stopped', (t, finished) => {
            this._morphing = false;
            if (!finished)
                return;
            this._applyGeometry(to);
            this.set_size(-1, -1);
            this._reposition();
            this._timeline = null;
        });
        this._timeline = timeline;
        timeline.start();
    }

    _applyGeometry(geometry, width, height) {
        this._geometry = geometry;
        const px = v => `${Math.max(0, Math.round(v))}px`;
        const minHeight = this._cachedHeight;
        const baseRadius = minHeight > 0 && !geometry.expanded ? Math.max(geometry.radius, minHeight / 2) : geometry.radius;
        const baseTopRadius = minHeight > 0 && !geometry.expanded ? Math.max(geometry.topRadius ?? geometry.radius, minHeight / 2) : (geometry.topRadius ?? geometry.radius);
        const top = px(baseTopRadius);
        const bottom = px(baseRadius);
        const minWidth = this._cachedWidth;
        this._row.style = `spacing: ${px(geometry.spacing)};`;
        this.style = `border-radius: ${top} ${top} ${bottom} ${bottom}; padding: ${geometry.padding.map(px).join(' ')};` +
            (minWidth > 0 ? ` min-width: ${minWidth}px;` : '') +
            (minHeight > 0 ? ` min-height: ${minHeight}px;` : '');
        const artSize = Math.round(geometry.artSize);
        this._art.set_size(artSize, artSize);
        const iconSize = Math.max(12, Math.round(artSize * 0.62));
        if (this._artIcon.icon_size !== iconSize)
            this._artIcon.icon_size = iconSize;
        const borderFn = ART_BORDER[this._cachedArtBorder] ?? ART_BORDER.none;
        const border = borderFn(this._settings);
        this._art.style = `${this._artBackground} border-radius: ${px(geometry.artRadius)}; ${border}`;
        if (width !== undefined) {
            this.set_size(Math.round(width), Math.round(height));
            this._reposition();
        }
    }

    _swapTrack(player) {
        const apply = () => this._morph(() => {
            this._title.text = player.trackTitle;
            this._artist.text = player.trackArtists.join(', ');
            this._setArt(player.trackCoverUrl);
        });
        if (!this._shown || !this._text.visible) {
            apply();
            return;
        }

        // Old track slides up and fades, new one slides in from below
        this._text.ease({
            opacity: 0,
            translation_y: -6,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                apply();
                this._text.translation_y = 6;
                this._text.ease({
                    opacity: 255,
                    translation_y: 0,
                    duration: 260,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            },
        });
        this._art.ease({
            scale_x: 0.7,
            scale_y: 0.7,
            opacity: 0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => this._art.ease({
                scale_x: 1,
                scale_y: 1,
                opacity: 255,
                duration: 260,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            }),
        });
    }

    _setArt(url) {
        if (!url || typeof url !== 'string' || !url.startsWith('http')) {
            this._setArtBackground(url?.startsWith?.('file://') ? url : null);
            return;
        }
        // St can't load remote images, so https covers (Spotify) are downloaded to a cache first
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'dynamic-island']);
        GLib.mkdir_with_parents(dir, 0o755);
        const dest = Gio.File.new_for_path(`${dir}/${GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, url, -1)}`);
        if (dest.query_exists(null)) {
            this._setArtBackground(dest.get_uri());
            return;
        }
        this._setArtBackground(null);
        Gio.File.new_for_uri(url).copy_async(dest, Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_DEFAULT,
            this._artCancellable, null, (file, res) => {
                try {
                    file.copy_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`dynamic-island: cover download failed: ${e.message}`);
                    return;
                }
                this._setArtBackground(dest.get_uri());
            });
    }

    _setArtBackground(uri) {
        this._artBackground = uri ? `background-image: url("${uri}");` : '';
        if (uri) {
            this._artIcon.visible = false;
        } else {
            const fallback = this._playerSource?.icon ?? 'audio-x-generic-symbolic';
            this._artIcon.gicon = toGicon(fallback, 'audio-x-generic-symbolic');
            this._artIcon.visible = true;
        }
        this._applyGeometry(this._geometry);
    }

    _eqWidth() {
        return EQ_WIDTH[this._settings.get_string('eq-style')] ?? EQ_WIDTH.bars;
    }

    _setEqStyle() {
        this._eq.width = this._eqWidth();
        this._refresh();
    }

    _tickEq() {
        const playing = this._player?.status === 'Playing';
        this._targets = this._targets.map(() => playing ? 0.15 + Math.random() * 0.85 : 0);
        return GLib.SOURCE_CONTINUE;
    }

    // Eases levels toward their targets each frame; skips repaints once a paused visualizer has settled
    _stepEq(dt) {
        if (!this._eq.visible)
            return;
        const playing = this._player?.status === 'Playing';
        const ease = 1 - Math.exp(-dt * 10);
        let moving = playing;
        this._levels = this._levels.map((level, i) => {
            const next = level + (this._targets[i] - level) * ease;
            moving ||= Math.abs(next - level) > 0.001;
            return next;
        });
        if (playing)
            this._phase += dt * 5;
        if (moving)
            this._eq.queue_repaint();
    }

    // Level at x (0..1) between the sample points, cosine-smoothed
    _levelAt(x) {
        const t = x * (EQ_LEVELS - 1), i = Math.min(Math.floor(t), EQ_LEVELS - 2);
        const f = (1 - Math.cos((t - i) * Math.PI)) / 2;
        return lerp(this._levels[i], this._levels[i + 1], f);
    }

    _drawEq(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const [top, bottom] = this._accent;
        const gradient = new Cairo.LinearGradient(0, 0, 0, h);
        gradient.addColorStopRGB(0, ...top);
        gradient.addColorStopRGB(1, ...bottom);
        cr.setSource(gradient);
        const levels = this._levels;
        const taper = x => Math.sin(Math.PI * x);

        switch (this._settings.get_string('eq-style')) {
        case 'spectrum':
            // Thin bars from the bottom, bass side a bit taller
            levels.forEach((level, i) => {
                const bh = 2 + level * (h - 2) * (1 - i * 0.06);
                roundedRect(cr, i * 4, h - bh, 2, bh);
            });
            cr.fill();
            break;
        case 'segments':
            // LED meter: 4 columns of up to 5 blocks
            for (let i = 0; i < 4; i++) {
                const lit = Math.max(1, Math.ceil(levels[i * 2] * 5));
                for (let j = 0; j < lit; j++)
                    roundedRect(cr, i * 6.33, h - j * 3.6 - 2.8, 4, 2.8);
            }
            cr.fill();
            break;
        case 'solid':
            cr.moveTo(0, h);
            for (let x = 0; x <= w; x++)
                cr.lineTo(x, h - 1 - this._levelAt(x / w) * (h - 1) * Math.sqrt(taper(x / w)));
            cr.lineTo(w, h);
            cr.fill();
            break;
        case 'wave': {
            const amp = levels.reduce((a, b) => a + b) / EQ_LEVELS * (h / 2 - 1.5);
            cr.setLineWidth(2);
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let x = 1; x < w; x++)
                cr.lineTo(x, h / 2 + amp * Math.sin(x / w * 3 * Math.PI + this._phase) * taper(x / w));
            cr.stroke();
            break;
        }
        case 'ribbon': {
            // Band mirrored around the middle, rippling as it plays
            const half = x => (0.75 + this._levelAt(x) * (h / 2 - 1)) * taper(x) *
                (0.75 + 0.25 * Math.sin(x * 2 * Math.PI + this._phase));
            for (let x = 0; x <= w; x++)
                cr.lineTo(x, h / 2 - half(x / w));
            for (let x = w; x >= 0; x--)
                cr.lineTo(x, h / 2 + half(x / w));
            cr.fill();
            break;
        }
        default:
            for (let i = 0; i < 4; i++) {
                const bh = 3 + levels[i * 2] * (h - 3);
                roundedRect(cr, i * 6, (h - bh) / 2, 3, bh);
            }
            cr.fill();
        }
        cr.$dispose();
    }

    _reposition() {
        if (this._isNotch()) {
            // Line the gap (or the whole expanded island) up with the clock
            const clock = Main.panel.statusArea.dateMenu.container;
            const anchor = this._notch.visible ? this._notch.x + this._notch.width / 2 : this.width / 2;
            this.set_position(Math.round(clock.x + clock.width / 2 - this._slot.x - anchor),
                Math.max(0, Math.round((Main.panel.height - this.height) / 2)));
            return;
        }
        if (this._slot) {
            const grow = PANEL_SLOTS[this._position][2];
            this.set_position(Math.round((this._slot.width - this.width) * grow),
                Math.max(0, Math.round((Main.panel.height - this.height) / 2)));
            return;
        }
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const [vertical, horizontal] = this._settings.get_string('position').split('-');
        const margin = this._settings.get_int('margin');
        const width = this.width > 0 ? this.width : this.get_preferred_width(-1)[1];
        const height = this.height > 0 ? this.height : this.get_preferred_height(width)[1];
        let x = monitor.x + Math.round((monitor.width - width) / 2);
        if (horizontal === 'left')
            x = monitor.x + margin;
        else if (horizontal === 'right')
            x = monitor.x + monitor.width - width - margin;

        if (this._tucked && !this._toastActive) {
            this.set_position(x, monitor.y);
            return;
        }

        const hasTopBar = Main.panel && Main.panel.visible && Math.abs(Main.panel.y - monitor.y) < 5;
        const topOffset = hasTopBar ? Main.panel.height : 0;
        const y = vertical === 'top'
            ? monitor.y + topOffset + margin
            : monitor.y + monitor.height - height - margin;
        this.set_position(x, y);
        if (this._secondaryPill?.visible) {
            const pillW = this._secondaryPill.width || this._secondaryPill.get_preferred_width(-1)[1];
            const pillH = this._secondaryPill.height || this._secondaryPill.get_preferred_height(pillW)[1];
            const pillX = horizontal === 'right' ? x - pillW - 8 : x + width + 8;
            const pillY = y + Math.round((height - pillH) / 2);
            this._secondaryPill.set_position(pillX, pillY);
        }
    }
});
