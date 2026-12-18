# Kara

Kara is a GNOME Shell extension for Quick Settings, the top bar, the application dock, and other Shell surfaces. It uses GNOME’s existing controls and adds a consistent look and motion across the desktop.

## Quick install

Kara supports **GNOME Shell 51 on Wayland**. Run `gnome-shell --version` to check your version.

[Download kara.zip](https://github.com/Osatonic/Kara/raw/refs/heads/main/dist/kara.zip) and open a terminal in the download folder. Keep the ZIP intact and run this as your desktop user.

```sh
gnome-extensions install --force ./kara.zip
```

Log out of GNOME and back in. Open **Extensions**, turn on **Kara**, and use the settings button to customize it. You can also run these commands.

```sh
gnome-extensions enable kara@local
gnome-extensions prefs kara@local
```

To update, repeat the installation and login steps. To remove Kara, run `gnome-extensions disable kara@local` followed by `gnome-extensions uninstall kara@local`.

## Demo

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/kara-demo.jpg">
  <img src="docs/media/kara-demo.gif" alt="Kara’s dock, app drawer, color picker, and on-screen brightness and volume controls in action">
</picture>

[Download the full-resolution recording (MP4, 72 seconds)](docs/media/kara-demo.mp4?raw=true).

## Build from source

[Download the source ZIP](https://github.com/Osatonic/Kara/archive/refs/heads/main.zip) and extract it, or clone the repository below. Build with Git, Make, GNU coreutils, GNOME Extensions CLI, GLib and gettext. Tests also require GJS.

```sh
git clone https://github.com/Osatonic/Kara.git
cd Kara
make install
```

If you downloaded the source ZIP, run `make install` in the extracted folder. Then follow the login and activation steps above.

## Use Kara

- **Quick Settings.** Click the system status area at the top right. Under **Behavior → Panel opening method**, choose click or hover. Use **Components** to choose which controls Kara displays.
- **Dock.** Move the pointer to the bottom edge to reveal the dock. **Appearance → Desktop application dock** controls smart hide, icon size, and app labels. If Dash to Dock, Ubuntu Dock, or Dash to Panel is active, Kara gives it control of the dock.
- **Application menu.** In Overview, swipe up a second time with three fingers or click **Show Apps** if its button is visible. Use **Appearance → Desktop application dock → Application menu** to choose the Kara dock or the GNOME app grid. Scroll the Kara grid with a wheel or two fingers. A downward swipe or Escape closes the drawer and returns to the window overview.
- **Other surfaces.** Under **Appearance**, configure the calendar, notifications, volume and brightness indicators, Overview background, and corner rounding.

## Contributing

Fork Kara, create a branch in your fork, and open a pull request against `Osatonic/Kara:main`. Describe the change and include the checks you ran. For UI changes, include a screenshot or a short recording when possible.

For bug reports, use [Issues](https://github.com/Osatonic/Kara/issues).

Start with the exact steps that reproduce the behavior, what you expected, and what happened. Include the Kara and GNOME Shell versions, display scale, and other active extensions. These commands help collect the relevant details.

```sh
gnome-shell --version
gnome-extensions info kara@local
gnome-extensions list --enabled
journalctl --user -b -o cat _COMM=gnome-shell
```

Share only the relevant log lines. Remove personal details before posting.

```sh
make test          # Unit tests
make build         # Unpacked build in build/kara@local
make package       # Installable ZIP in dist/kara.zip
make test-package  # Clean install and upgrade in a temporary profile
make test-shell    # Integration smoke test in an isolated headless Shell session
```

For app-drawer changes, run `KARA_TEST_DRAWER=1 make test-shell`. See the [design notes](docs/KARA-DESIGN.md), [maintenance guide](docs/KARA-MAINTENANCE.md), and [performance audit](PERFORMANCE.md) for internals and project conventions.

## License

Kara is licensed under [GPL-3.0-or-later](LICENSE).
