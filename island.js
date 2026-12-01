import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {formatMicroseconds} from './lib/format.js';
import {
    PANEL_SLOTS, SPRING_DURATION, spring, lerp, buildLayouts, interpolateGeometry,
    computeIslandVisibility, computeIslandPosition, computeSecondaryPillPosition,
} from './lib/layout.js';
import {EQ_WIDTH, EQ_HEIGHT, EQ_LEVELS, accentGradient, VisualizerModel} from './lib/visualizer.js';

const BAR_W = 170;
const INDICATOR_PRIORITY = ['recording', 'tasks', 'progress', 'timer', 'privacy', 'dnd', 'clipboard'];

function layoutConfig(settings) {
    return {
        width: settings.get_int('width'),
        artShape: settings.get_string('art-shape'),
        artSize: settings.get_int('art-size'),
        artSizeExpanded: settings.get_int('art-size-expanded'),
    };
}

const ART_BORDER = {
    none: () => 'border: none;',
    subtle: () => 'border: 1px solid rgba(255,255,255,0.3);',
    white: () => 'border: 2px solid #ffffff;',
    accent: settings => `border: 2px solid ${settings.get_string('accent-color')};`,
};

const ICONS = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const icon = name => new Gio.FileIcon({file: ICONS.get_child(`${name}.svg`)});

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
        this._media = null;
        this._mediaControls = null;
        this._scrollVolumeHandler = null;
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
        this._layouts = buildLayouts(layoutConfig(settings));
        this._layout = this._layouts.compact;
        this._geometry = this._layout;
        this._slot = null;
        this._position = null;
        this._restWidth = 0;
        this._artBackground = '';
        this._artCancellable = new Gio.Cancellable();
        this._eqModel = new VisualizerModel(EQ_LEVELS);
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
            this._mediaControls?.raise?.();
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
            this._mediaControls?.raise?.();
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
        this._controls.add_child(this._button('previous', () => this._mediaControls?.previous?.()));
        this._playButton = this._button('pause', () => this._mediaControls?.playPause?.());
        this._playButton.add_style_class_name('di-play');
        this._controls.add_child(this._playButton);
        this._controls.add_child(this._button('next', () => this._mediaControls?.next?.()));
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
        this._seekTrack = new St.BoxLayout({
            style_class: 'di-seek-track',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        this._seekFill = new St.Widget({
            style_class: 'di-seek-fill',
            width: 0,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._seekTrack.add_child(this._seekFill);
        this._seekTrack.connect('button-release-event', (_actor, event) => {
            if (!this._mediaControls || this._trackLengthUs <= 0)
                return Clutter.EVENT_PROPAGATE;
            const [clickX] = event.get_coords();
            const [trackX] = this._seekTrack.get_transformed_position();
            const trackW = this._seekTrack.width;
            if (trackW <= 0)
                return Clutter.EVENT_PROPAGATE;
            const ratio = Math.max(0, Math.min(1, (clickX - trackX) / trackW));
            const targetUs = Math.round(ratio * this._trackLengthUs);
            this._mediaControls.seek?.(targetUs);
            this._seekFill.width = Math.round(trackW * ratio);
            this._seekElapsed.text = formatMicroseconds(targetUs);
            return Clutter.EVENT_STOP;
        });
        this._seekTotal = new St.Label({style_class: 'di-seek-time', text: '0:00', y_align: Clutter.ActorAlign.CENTER});
        this._seekBox.add_child(this._seekElapsed);
        this._seekBox.add_child(this._seekTrack);
        this._seekBox.add_child(this._seekTotal);
        this.add_child(this._seekBox);

        this._drawerBox = new St.BoxLayout({style_class: 'di-drawer', vertical: true, visible: false});
        this.add_child(this._drawerBox);

        this._secondaryPill = this._createWingPill();
        this._leftPill = this._createWingPill();

        this._handle = new St.Widget({
            style_class: 'di-handle',
            x_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            visible: false,
        });
        this._handle.connect('button-release-event', () => {
            if (this._tucked) {
                this._untuck();
            } else {
                if (this._drawerOpen)
                    this.hideDrawer();
                this._tuck();
            }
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
        this._secondaryPill?.button.destroy();
        this._secondaryPill = null;
        this._leftPill?.button.destroy();
        this._leftPill = null;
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
        this._layouts = buildLayouts(layoutConfig(this._settings));
        this._refresh();
    }

    // Vinyl mode: the cover turns while playing and stops where it is when paused
    _syncSpin() {
        const enabled = this._settings.get_boolean('art-spin');
        const spin = enabled && this._hasMusic && this._media?.status === 'Playing';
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
            this._mediaControls?.raise?.();
            return Clutter.EVENT_STOP;
        }

        // First click opens the details (in click or both mode)
        if (!this._expanded && this._hasMusic && expandOn !== 'hover') {
            this._setExpanded(true);
            return Clutter.EVENT_STOP;
        }

        if (this._hasMusic) {
            this._mediaControls?.raise?.();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_STOP;
    }

    _createWingPill() {
        const button = new St.Button({
            style_class: 'di-secondary-pill',
            reactive: true,
            visible: false,
            can_focus: false,
        });
        const box = new St.BoxLayout({style_class: 'di-chip-box'});
        const iconActor = new St.Icon({style_class: 'di-chip-icon'});
        const label = new St.Label({style_class: 'di-chip-label', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(iconActor);
        box.add_child(label);
        button.set_child(box);
        const wing = {button, icon: iconActor, label, action: null};
        button.connect('clicked', () => wing.action?.());
        Main.layoutManager.addChrome(button);
        return wing;
    }

    _updateWingPill(wing, opts) {
        if (!wing)
            return;
        if (!opts) {
            wing.action = null;
            wing.button.hide();
            return;
        }
        wing.icon.gicon = toGicon(opts.icon);
        wing.icon.style = opts.color ? `color: ${opts.color};` : null;
        wing.label.text = opts.text ?? '';
        wing.label.visible = !!opts.text;
        wing.action = opts.onClick ?? null;
        wing.button.show();
    }

    _positionWingPill(wing, pos, width, height, side) {
        if (!wing?.button.visible)
            return;
        const pillW = wing.button.width || wing.button.get_preferred_width(-1)[1];
        const pillH = wing.button.height || wing.button.get_preferred_height(pillW)[1];
        const pillPos = computeSecondaryPillPosition({
            x: pos.x,
            y: pos.y,
            width,
            height,
            horizontal: pos.horizontal,
            pillWidth: pillW,
            pillHeight: pillH,
            side,
        });
        wing.button.set_position(pillPos.x, pillPos.y);
    }

    _button(name, callback) {
        const button = new St.Button({style_class: 'di-btn', child: new St.Icon({gicon: icon(name)})});
        button.connect('clicked', callback);
        return button;
    }

    setScrollVolumeHandler(handler) {
        this._scrollVolumeHandler = handler;
    }

    // snapshot: {title, artists, coverUrl, status, lengthUs, source}, controls: {playPause, next, previous, raise, seek, getPosition, refreshLength}
    setMedia(snapshot, controls) {
        this._media = snapshot;
        this._mediaControls = controls;
        this._hasMusic = !!snapshot && !!snapshot.title && snapshot.status !== 'Stopped';
        this._trackLengthUs = this._hasMusic ? (snapshot.lengthUs || 0) : 0;
        if (this._hasMusic && this._trackLengthUs === 0)
            this._refreshTrackLength(snapshot);
        if (this._hasMusic) {
            const source = snapshot.source;
            this._seekTotal.text = formatMicroseconds(this._trackLengthUs);
            this._playButton.child.gicon = icon(snapshot.status === 'Playing' ? 'pause' : 'play');
            this._sourceIcon.gicon = toGicon(source?.icon);
            this._sourceLabel.text = source?.name ?? '';
            this._source.visible = this._expanded && !!source?.name;
            const key = `${snapshot.title}\n${snapshot.artists.join(', ')}\n${snapshot.coverUrl}`;
            if (key !== this._trackKey) {
                this._trackKey = key;
                this._swapTrack(snapshot);
            } else if (!snapshot.coverUrl && this._artIcon.visible) {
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
        if (added || this._secondaryPill?.button.visible || this._leftPill?.button.visible)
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

    toggleDrawer(title, items, opts = {}) {
        if (this._drawerOpen) {
            this.hideDrawer();
            return;
        }
        this.refreshDrawer(title, items, opts);
    }

    refreshDrawer(title, items, opts = {}) {
        this._drawerBox.destroy_all_children();
        const headerRow = new St.BoxLayout({style_class: 'di-drawer-header', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const header = new St.Label({style_class: 'di-drawer-title', text: title, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        headerRow.add_child(header);
        if (opts.onClear) {
            const clearBtn = new St.Button({style_class: 'di-drawer-clear', label: 'Clear', can_focus: false});
            clearBtn.connect('clicked', () => opts.onClear());
            headerRow.add_child(clearBtn);
        }
        this._drawerBox.add_child(headerRow);
        for (const item of items) {
            const row = new St.BoxLayout({style_class: 'di-drawer-row', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const btn = new St.Button({style_class: 'di-drawer-item', can_focus: false, x_expand: true});
            const lbl = new St.Label({text: item.label, y_align: Clutter.ActorAlign.CENTER});
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            btn.set_child(lbl);
            btn.connect('clicked', () => item.onClick?.());
            row.add_child(btn);
            if (item.onRemove) {
                const delBtn = new St.Button({
                    style_class: 'di-drawer-del',
                    can_focus: false,
                    child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
                });
                delBtn.connect('clicked', () => item.onRemove());
                row.add_child(delBtn);
            }
            this._drawerBox.add_child(row);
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
        if (this._drawerOpen) {
            this._drawerOpen = false;
            this._drawerBox.visible = false;
            this._drawerBox.destroy_all_children();
        }
        this._seekBox.visible = false;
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
        this._drawerBox.visible = false;
        this._seekBox.visible = false;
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
        const {
            showMusic,
            showIndicators,
            splitPill,
            hasContent,
            shown,
        } = computeIslandVisibility({
            hasMusic: this._hasMusic,
            hasIndicators: this._indicators.size > 0,
            toastActive: this._toastActive,
            expanded: this._expanded,
            inFullscreen: this._inFullscreen,
            hideInFullscreen: this._settings.get_boolean('hide-in-fullscreen'),
            tucked: this._tucked,
            inSlot: !!this._slot,
            alwaysOnLive: this._settings.get_boolean('always-on-live-activities'),
            indicatorsPeeking: this._indicatorsPeeking,
            drawerOpen: this._drawerOpen,
            enableSplitPill: this._settings.get_boolean('enable-split-pill'),
        });

        if (this._tucked && !this._toastActive) {
            this._updateWingPill(this._secondaryPill, null);
            this._updateWingPill(this._leftPill, null);
            this._morphTucked();
            this._setShown(hasContent);
            return;
        }

        if (splitPill) {
            const sortedKeys = [...this._indicatorData.keys()].sort((a, b) => {
                const ia = INDICATOR_PRIORITY.indexOf(a);
                const ib = INDICATOR_PRIORITY.indexOf(b);
                return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
            });
            this._updateWingPill(this._secondaryPill, this._indicatorData.get(sortedKeys[0]));
            this._updateWingPill(this._leftPill, sortedKeys.length >= 2 ? this._indicatorData.get(sortedKeys[1]) : null);
        } else {
            this._updateWingPill(this._secondaryPill, null);
            this._updateWingPill(this._leftPill, null);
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
            this._handle.visible = (expanded || (this._drawerOpen && !this._toastActive)) && !this._slot;
        });
        this._syncSeekTimer();
        this._setShown(shown);
        this._fitSlot();
        if (splitPill)
            this._reposition();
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
        } else if (this._toastActive && !this._toastId && !hover) {
            this._toastId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._toastId = 0;
                this.dismissToast();
                return GLib.SOURCE_REMOVE;
            });
        }

        if (!hover && !this._drawerOpen && this._indicators.size > 0
            && !this._settings.get_boolean('always-on-live-activities')) {
            this._peekIndicators();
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
            if (this._hasMusic && this._trackLengthUs === 0)
                this._refreshTrackLength(this._media);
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
            const res = this._scrollVolumeHandler?.(delta);
            if (!res)
                return Clutter.EVENT_PROPAGATE;
            this.toast(res.iconName, null, {level: res.level, duration: 1500});
            return Clutter.EVENT_STOP;
        }

        if (action === 'track' && this._mediaControls) {
            const now = GLib.get_monotonic_time() / 1000;
            if (now - this._lastScrollTrackMs < 250)
                return Clutter.EVENT_STOP;
            this._lastScrollTrackMs = now;
            if (delta > 0)
                this._mediaControls.previous?.();
            else
                this._mediaControls.next?.();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _syncSeekTimer() {
        const wantSeek = this._expanded && this._hasMusic && !this._toastActive
            && this._settings.get_boolean('show-seek-bar');
        if (!wantSeek) {
            if (this._seekId) {
                GLib.source_remove(this._seekId);
                this._seekId = 0;
            }
            return;
        }
        if (this._trackLengthUs <= 0) {
            if (!this._seekId) {
                this._seekId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    if (!this._expanded || !this._hasMusic || !this._mediaControls?.refreshLength) {
                        this._seekId = 0;
                        return GLib.SOURCE_REMOVE;
                    }
                    this._refreshTrackLength(this._media, () => {
                        if (this._seekId) {
                            GLib.source_remove(this._seekId);
                            this._seekId = 0;
                        }
                    });
                    return GLib.SOURCE_CONTINUE;
                });
            }
            return;
        }
        this._updateSeekBar();
        if (!this._seekId && this._media?.status === 'Playing') {
            this._seekId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                this._updateSeekBar();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (this._seekId && this._media?.status !== 'Playing') {
            GLib.source_remove(this._seekId);
            this._seekId = 0;
        }
    }

    _refreshTrackLength(media, onUpdated = null) {
        if (!media || !this._mediaControls?.refreshLength)
            return;
        this._mediaControls.refreshLength(len => {
            if (this._media !== media || len <= 0 || this._trackLengthUs === len)
                return;
            this._trackLengthUs = len;
            this._seekTotal.text = formatMicroseconds(len);
            onUpdated?.();
            this._refresh();
        });
    }

    _updateSeekBar() {
        if (!this._mediaControls?.getPosition || this._trackLengthUs <= 0)
            return;
        this._mediaControls.getPosition(posUs => {
            if (!this._seekTrack || this._trackLengthUs <= 0)
                return;
            const ratio = Math.max(0, Math.min(1, posUs / this._trackLengthUs));
            this._seekElapsed.text = formatMicroseconds(posUs);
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
            this._applyGeometry(
                interpolateGeometry(from, to, p, to),
                lerp(fromWidth, toWidth, p),
                lerp(fromHeight, toHeight, p)
            );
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

    _swapTrack(snapshot) {
        const apply = () => this._morph(() => {
            this._title.text = snapshot.title;
            this._artist.text = snapshot.artists.join(', ');
            this._setArt(snapshot.coverUrl);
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
            const fallback = this._media?.source?.icon ?? 'audio-x-generic-symbolic';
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
        this._eqModel.tick(this._media?.status === 'Playing');
        return GLib.SOURCE_CONTINUE;
    }

    // Eases levels toward their targets each frame; skips repaints once a paused visualizer has settled
    _stepEq(dt) {
        if (!this._eq.visible)
            return;
        if (this._eqModel.step(dt, this._media?.status === 'Playing'))
            this._eq.queue_repaint();
    }

    _drawEq(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const [top, bottom] = this._accent;
        const gradient = new Cairo.LinearGradient(0, 0, 0, h);
        gradient.addColorStopRGB(0, ...top);
        gradient.addColorStopRGB(1, ...bottom);
        cr.setSource(gradient);
        const levels = this._eqModel.levels;
        const phase = this._eqModel.phase;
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
                cr.lineTo(x, h - 1 - this._eqModel.levelAt(x / w) * (h - 1) * Math.sqrt(taper(x / w)));
            cr.lineTo(w, h);
            cr.fill();
            break;
        case 'wave': {
            const amp = levels.reduce((a, b) => a + b) / EQ_LEVELS * (h / 2 - 1.5);
            cr.setLineWidth(2);
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (let x = 1; x < w; x++)
                cr.lineTo(x, h / 2 + amp * Math.sin(x / w * 3 * Math.PI + phase) * taper(x / w));
            cr.stroke();
            break;
        }
        case 'ribbon': {
            // Band mirrored around the middle, rippling as it plays
            const half = x => (0.75 + this._eqModel.levelAt(x) * (h / 2 - 1)) * taper(x) *
                (0.75 + 0.25 * Math.sin(x * 2 * Math.PI + phase));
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
        const width = this.width > 0 ? this.width : this.get_preferred_width(-1)[1];
        const height = this.height > 0 ? this.height : this.get_preferred_height(width)[1];
        const hasTopBar = Main.panel && Main.panel.visible && Math.abs(Main.panel.y - monitor.y) < 5;
        const pos = computeIslandPosition({
            monitor,
            position: this._settings.get_string('position'),
            margin: this._settings.get_int('margin'),
            width,
            height,
            tucked: this._tucked,
            toastActive: this._toastActive,
            topBarHeight: hasTopBar ? Main.panel.height : 0,
        });
        if (!pos)
            return;
        this.set_position(pos.x, pos.y);
        if (!(this._tucked && !this._toastActive)) {
            this._positionWingPill(this._secondaryPill, pos, width, height, pos.horizontal === 'right' ? 'left' : 'right');
            if (pos.horizontal === 'center')
                this._positionWingPill(this._leftPill, pos, width, height, 'left');
            else
                this._leftPill?.button.hide();
        }
    }
});
