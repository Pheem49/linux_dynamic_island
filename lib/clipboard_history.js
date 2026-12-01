// Pure ring-buffer for recent clipboard text entries.
export class ClipboardHistory {
    constructor(maxItems = 6) {
        this._max = Math.max(1, maxItems);
        this._items = [];
    }

    get length() {
        return this._items.length;
    }

    setMax(maxItems) {
        this._max = Math.max(1, maxItems || 6);
        if (this._items.length > this._max)
            this._items.length = this._max;
    }

    push(text) {
        if (!text)
            return false;
        const trimmed = text.trim();
        if (!trimmed || trimmed.length > 2000)
            return false;
        const existing = this._items.indexOf(text);
        if (existing !== -1)
            this._items.splice(existing, 1);
        this._items.unshift(text);
        if (this._items.length > this._max)
            this._items.length = this._max;
        return true;
    }

    items() {
        return this._items.map(entry => ({
            text: entry,
            label: entry.trim().replace(/\s+/g, ' ').slice(0, 48),
        }));
    }

    remove(text) {
        const idx = this._items.indexOf(text);
        if (idx === -1)
            return false;
        this._items.splice(idx, 1);
        return true;
    }

    clear() {
        this._items = [];
    }
}
