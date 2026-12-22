#!/bin/sh
# vendor/ のライブラリを作りなおす（ふだんは不要）。file:// でも動くよう、1ファイルのふつうのスクリプトにまとめる。
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
npm init -y >/dev/null
npm install --silent three@0.188.0 @dimforge/rapier3d-compat@0.21.0 esbuild@0.25.0
cp "$root/tools/three-entry.js" three-entry.js
echo "export { default } from '@dimforge/rapier3d-compat';" > rapier-entry.js
build() { npx esbuild "$1-entry.js" --bundle --minify --format=iife --global-name="$2" --legal-comments=inline --outfile="$root/vendor/$1.min.js"; }
build three THREE
build rapier RapierBundle
cp node_modules/three/LICENSE "$root/vendor/three.LICENSE"
cp node_modules/@dimforge/rapier3d-compat/LICENSE "$root/vendor/rapier.LICENSE"
