#!/usr/bin/env bash
# Builds unpacked extensions into dist/firefox and dist/chrome, plus a zip of each.
#
# manifest.json is the Firefox (MV2) manifest and the single source of the version.
# manifest.chrome.json is the Chrome (MV3) manifest; its version is filled in here.
#
# Needs: jq, zip
set -euo pipefail
cd "$(dirname "$0")"

COMMON=(background.js lib.js content.js options.html options.js)
VERSION=$(jq -r .version manifest.json)

rm -rf dist
mkdir -p dist/firefox dist/chrome

cp "${COMMON[@]}" manifest.json dist/firefox/
cp -r icons dist/firefox/ && rm dist/firefox/icons/icon.svg
cp "${COMMON[@]}" page.js dist/chrome/
cp -r icons dist/chrome/ && rm dist/chrome/icons/icon.svg
jq --arg v "$VERSION" '{manifest_version, name, version: $v} + .' manifest.chrome.json \
  > dist/chrome/manifest.json

for target in firefox chrome; do
  (cd "dist/$target" && zip -q -r -X "../sn-jump-$target-$VERSION.zip" .)
done

echo "Built $VERSION:"
ls -1 dist/*.zip
