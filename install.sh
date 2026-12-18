#!/bin/sh
# Installs (or updates) the extension for the current user.
set -eu
cd "$(dirname "$0")"
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
gnome-extensions pack extension --extra-source=lib --force --out-dir="$build"
gnome-extensions install --force "$build/quick-search@mdrobin45.github.io.shell-extension.zip"
echo "Installed. Log out and back in, then run: gnome-extensions enable quick-search@mdrobin45.github.io"
