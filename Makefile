UUID = kara@local
SCHEMA = org.gnome.shell.extensions.kara.gschema.xml
LOCALES = en ru
STAGE = build/$(UUID)
PACKAGE_DIR = dist
ARCHIVE = $(PACKAGE_DIR)/kara.zip
RUNTIME = extension.js prefs.js metadata.json stylesheet.css LICENSE schemas/$(SCHEMA) $(wildcard src/*/*.js)

.PHONY: build install uninstall package test test-shell test-package

build:
	if test "$(STAGE)" = "build/kara@local"; then rm -rf -- build/kara@local/src; fi
	mkdir -p "$(STAGE)/schemas"
	cp --parents $(RUNTIME) "$(STAGE)/"
	glib-compile-schemas --strict "$(STAGE)/schemas"
	for locale in $(LOCALES); do \
		mkdir -p "$(STAGE)/locale/$$locale/LC_MESSAGES"; \
		msgfmt --check-format -o "$(STAGE)/locale/$$locale/LC_MESSAGES/kara.mo" "po/$$locale.po" || exit; \
	done

package:
	glib-compile-schemas --strict --dry-run schemas
	for locale in $(LOCALES); do \
		msgfmt --check-format -o /dev/null "po/$$locale.po" || exit; \
	done
	mkdir -p "$(PACKAGE_DIR)"
	@set -eu; tmp=$$(mktemp -d "$(PACKAGE_DIR)/.kara.XXXXXX"); trap 'rm -rf -- "$$tmp"' EXIT; \
	cp --parents $(RUNTIME) $(LOCALES:%=po/%.po) "$$tmp/"; \
	gnome-extensions pack --out-dir="$$tmp" --extra-source=src --extra-source=LICENSE \
		--schema="schemas/$(SCHEMA)" --podir=po --gettext-domain=kara "$$tmp"; \
	mv "$$tmp/$(UUID).shell-extension.zip" "$(ARCHIVE)"

test-package: package
	@set -eu; tmp=$$(mktemp -d); trap 'rm -rf -- "$$tmp"' EXIT; \
	export XDG_DATA_HOME="$$tmp/data" XDG_CACHE_HOME="$$tmp/cache"; \
	dest="$$XDG_DATA_HOME/gnome-shell/extensions/$(UUID)"; \
	gnome-extensions install "$(ARCHIVE)"; \
	gnome-extensions install --force "$(ARCHIVE)"; \
	for file in $(RUNTIME); do cmp "$$file" "$$dest/$$file"; done; \
	for locale in $(LOCALES); do test -s "$$dest/locale/$$locale/LC_MESSAGES/kara.mo"; done; \
	GSETTINGS_BACKEND=memory gsettings --schemadir "$$dest/schemas" list-keys org.gnome.shell.extensions.kara >/dev/null

install: package
	gnome-extensions install --force "$(ARCHIVE)"

uninstall:
	gnome-extensions uninstall "$(UUID)"

test:
	@set -e; tmp=$$(mktemp -d); trap 'rm -rf -- "$$tmp"' EXIT; \
		glib-compile-schemas --strict --targetdir="$$tmp" schemas; \
		GSETTINGS_SCHEMA_DIR="$$tmp" GSETTINGS_BACKEND=memory gjs -m tests/unit.js

test-shell:
	bash scripts/test-shell.sh
