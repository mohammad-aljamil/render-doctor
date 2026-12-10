#!/usr/bin/env bash
# Seed the empty eval workspace with the buggy demo app and its recorded baseline.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
[ -d "$here/fixture" ] || { echo "fixture/ not found next to scaffold.sh ($here)" >&2; exit 1; }
cp -R "$here/fixture/." .
