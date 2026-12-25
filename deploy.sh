#!/usr/bin/env bash
# Sets up the shared leaderboard in Azure. Run it in Azure Cloud Shell (Bash). Safe to run again.
#   bash deploy.sh [resource-group] [location]
set -euo pipefail
cd "$(dirname "$0")"
GROUP="${1:-candy-cane-elf}"
LOCATION="${2:-eastus}"

echo "Using subscription: $(az account show --query name -o tsv)"
az group create --name "$GROUP" --location "$LOCATION" --output none

echo "Creating the storage table and the scores API (a few minutes)..."
read -r NAME URL < <(az deployment group create --resource-group "$GROUP" --name candy-cane-elf \
  --template-file infra/main.bicep --query "[properties.outputs.apiName.value, properties.outputs.apiUrl.value]" -o tsv | paste -sd' ' -) || true
[ -n "${URL:-}" ] || { echo "The Azure deployment did not finish. See the message above."; exit 1; }

echo "Uploading the code..."
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
cp -r api/. "$WORK/"
(cd "$WORK" && npm install --omit=dev --no-audit --no-fund --silent && zip -qr app.zip . -x app.zip)
for try in 1 2 3 4 5 6; do                              # new permissions can take a few minutes to reach storage
  if az functionapp deployment source config-zip --resource-group "$GROUP" --name "$NAME" --src "$WORK/app.zip" --output none; then break; fi
  [ "$try" = 6 ] && { echo "The upload kept failing. Wait five minutes and run this again."; exit 1; }
  echo "Not ready yet, trying again in 45 seconds ($try of 5)"; sleep 45
done

echo "Checking..."
for try in $(seq 1 20); do
  if curl -fsS --max-time 20 "$URL/api/scores" 2>/dev/null; then echo; echo; echo "It works. Your scores address is:"; echo "  $URL"; exit 0; fi
  sleep 15
done
echo "Deployed, but it isn't answering yet. Try this address again in a few minutes: $URL/api/scores"; exit 1
