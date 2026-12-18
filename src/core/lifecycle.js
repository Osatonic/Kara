// SPDX-License-Identifier: GPL-3.0-or-later
export class Lifecycle {
    #cleanups = [];

    add(cleanup) {
        this.#cleanups.push(cleanup);
    }

    connect(object, signal, callback) {
        const id = object.connect(signal, callback);
        this.add(() => object.disconnect(id));
        return id;
    }

    bindFeature(settings, key, attach) {
        const feature = new Lifecycle();
        let attached = false;
        let syncing = false;
        const release = () => {
            attached = false;
            for (const error of feature.clear())
                console.error(`[Kara] Could not restore ${key}`, error);
        };
        const sync = () => {
            const enabled = settings.get_boolean(key);
            if (syncing || enabled === attached)
                return;
            // GSettings change callbacks can run inside attach or cleanup.
            syncing = true;
            try {
                if (enabled) {
                    attach(feature);
                    attached = true;
                } else {
                    release();
                }
            } catch (error) {
                release();
                console.error(`[Kara] Could not enable ${key}`, error);
                return;
            } finally {
                syncing = false;
            }
            if (settings.get_boolean(key) !== attached)
                sync();
        };
        this.add(release);
        this.connect(settings, `changed::${key}`, sync);
        sync();
    }

    replace(object, property, value) {
        const descriptor = Object.getOwnPropertyDescriptor(object, property);
        const previous = object[property];
        const replacement = typeof previous === 'function' && typeof value === 'function'
            ? function (...args) { return value.apply(this, args); }
            : value;
        object[property] = replacement;
        this.add(() => {
            // Another extension may have saved our wrapper. Release Kara's
            // callback even when that extension still owns the property.
            value = previous;
            if (object[property] !== replacement)
                return;
            if (descriptor)
                Object.defineProperty(object, property, descriptor);
            else
                delete object[property];
        });
    }

    clear() {
        const cleanups = this.#cleanups.splice(0);
        const errors = [];
        for (const cleanup of cleanups.reverse()) {
            try {
                cleanup();
            } catch (error) {
                errors.push(error);
            }
        }
        return errors;
    }
}
