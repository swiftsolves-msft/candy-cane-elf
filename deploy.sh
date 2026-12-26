#!/usr/bin/env bash
# Sets up the shared leaderboard in Azure. Run it in Azure Cloud Shell (Bash). Safe to run again.
#   bash deploy.sh [resource-group] [location]
set -euo pipefail
cd "$(dirname "$0")"
GROUP="${1:-candy-cane-elf}"
LOCATION="${2:-eastus}"

echo "Using subscription: $(az account show --query name -o tsv)"
az group create --name "$GROUP" --location "$LOCATION" --output none

# The private feedback link: keep the key already in Azure, or make one up the first time
OLD="$(az functionapp list --resource-group "$GROUP" --query "[0].name" -o tsv 2>/dev/null || true)"
KEY=""
if [ -n "$OLD" ]; then KEY="$(az functionapp config appsettings list --resource-group "$GROUP" --name "$OLD" --query "[?name=='FEEDBACK_KEY'].value | [0]" -o tsv 2>/dev/null || true)"; fi
if [ "${#KEY}" -lt 20 ]; then KEY="$(openssl rand -hex 20)"; fi

echo "Creating the storage tables and the scores API (a few minutes)..."
read -r NAME URL < <(az deployment group create --resource-group "$GROUP" --name candy-cane-elf \
  --template-file infra/main.bicep --parameters feedbackKey="$KEY" --query "[properties.outputs.apiName.value, properties.outputs.apiUrl.value]" -o tsv | paste -sd' ' -) || true
[ -n "${URL:-}" ] || { echo "The Azure deployment did not finish. See the message above."; exit 1; }

echo "Uploading the code..."
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cp -r api/. "$WORK/"
# Which country an address is in: a free public list (PDDL), checked against its published checksum. Without it, stats say "Unknown"
LIST=https://github.com/sapics/ip-location-db/releases/download
if curl -fsSL --retry 3 -o "$WORK/country.mmdb" "$LIST/latest/user-country.mmdb" && SUM="$(curl -fsSL --retry 3 "$LIST/checksum/user-country.mmdb.sha256")" \
  && [ "$(sha256sum "$WORK/country.mmdb" | cut -d' ' -f1)" = "$(echo "$SUM" | grep -oE '[0-9a-f]{64}' | head -1)" ]; then echo "Country list ready."
else rm -f "$WORK/country.mmdb"; echo "Could not get the country list. Everything else will work; run this again later to add countries."; fi
(cd "$WORK" && npm install --omit=dev --no-audit --no-fund --silent && zip -qr app.zip . -x app.zip)
for try in 1 2 3 4 5 6; do                              # new permissions can take a few minutes to reach storage
  if az functionapp deployment source config-zip --resource-group "$GROUP" --name "$NAME" --src "$WORK/app.zip" --output none; then break; fi
  [ "$try" = 6 ] && { echo "The upload kept failing. Wait five minutes and run this again."; exit 1; }
  echo "Not ready yet, trying again in 45 seconds ($try of 5)"; sleep 45
done

echo "Checking..."
for try in $(seq 1 20); do
  if curl -fsS --max-time 20 "$URL/api/scores" 2>/dev/null; then echo; echo; echo "It works. Your scores address is:"; echo "  $URL"
    echo; echo "PRIVATE pages, only for you. Bookmark them, and don't share them:"; echo "  Feedback: $URL/api/feedback/$KEY"; echo "  Stats:    $URL/api/stats/$KEY"; exit 0; fi
  sleep 15
done
echo "Deployed, but it isn't answering yet. Try this address again in a few minutes: $URL/api/scores"; exit 1
