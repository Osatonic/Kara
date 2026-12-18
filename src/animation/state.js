// SPDX-License-Identifier: GPL-3.0-or-later
export const State = Object.freeze({
    DISABLED: 'disabled',
    COLLAPSED: 'collapsed',
    OPENING: 'opening',
    EXPANDED: 'expanded',
    CLOSING: 'closing',
});

export class IslandState {
    value = State.DISABLED;

    enable() {
        this.value = State.COLLAPSED;
    }

    disable() {
        this.value = State.DISABLED;
    }

    request(open) {
        if (this.value === State.DISABLED)
            return;
        if (open && (this.value === State.COLLAPSED || this.value === State.CLOSING))
            this.value = State.OPENING;
        if (!open && (this.value === State.EXPANDED || this.value === State.OPENING))
            this.value = State.CLOSING;
    }

    settle() {
        if (this.value === State.OPENING)
            this.value = State.EXPANDED;
        else if (this.value === State.CLOSING)
            this.value = State.COLLAPSED;
    }
}
