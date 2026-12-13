#!/data/data/com.termux/files/usr/bin/bash
# Creates the GitHub repo, pushes the code and downloads the built APK.
# Usage: bash publish.sh [repo-name] [--public]
set -euo pipefail
cd "$(dirname "$0")"

REPO=ferrocode
VIS=--private
for a in "$@"; do
  case "$a" in
    --public) VIS=--public ;;
    *) REPO="$a" ;;
  esac
done

pkg install -y git gh openjdk-17

# Pushing workflow files needs the "workflow" permission.
if gh auth status -h github.com >/dev/null 2>&1; then
  gh auth refresh -h github.com -s workflow
else
  gh auth login -h github.com -p https -w -s workflow
fi
gh auth setup-git

USER_NAME=$(gh api user -q .login)
USER_ID=$(gh api user -q .id)

[ -d .git ] || git init -q
git config user.name >/dev/null || git config user.name "$USER_NAME"
git config user.email >/dev/null || git config user.email "$USER_ID+$USER_NAME@users.noreply.github.com"
git add -A
git diff --cached --quiet || git commit -qm "FerroCode"
git branch -M main

FULL="$USER_NAME/$REPO"
if ! git remote get-url origin >/dev/null 2>&1; then
  gh repo view "$FULL" >/dev/null 2>&1 || gh repo create "$FULL" $VIS
  git remote add origin "https://github.com/$FULL.git"
fi

# One signing key, kept on your phone, so new builds install over old ones.
KEYDIR="$HOME/.ferrocode"
mkdir -p "$KEYDIR"
chmod 700 "$KEYDIR"
if [ ! -f "$KEYDIR/release.keystore" ]; then
  head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' > "$KEYDIR/pass"
  chmod 600 "$KEYDIR/pass"
  export KP="$(cat "$KEYDIR/pass")"
  keytool -genkeypair -keystore "$KEYDIR/release.keystore" -storepass:env KP -keypass:env KP \
    -alias ferrocode -keyalg RSA -keysize 2048 -validity 10000 -dname CN=FerroCode
fi
base64 "$KEYDIR/release.keystore" | tr -d '\n' | gh secret set KEYSTORE_B64 -R "$FULL"
gh secret set KEYSTORE_PASS -R "$FULL" < "$KEYDIR/pass"

SHA=$(git rev-parse HEAD)
git push -u origin main

echo "Waiting for the build to start..."
RUN=""
for _ in $(seq 1 30); do
  RUN=$(gh run list -R "$FULL" -c "$SHA" -L 1 --json databaseId -q '.[0].databaseId')
  [ -n "$RUN" ] && break
  sleep 4
done
[ -n "$RUN" ] || { echo "No build found. Check https://github.com/$FULL/actions"; exit 1; }

if ! gh run watch "$RUN" -R "$FULL" --exit-status; then
  echo "Build failed. Log:  gh run view $RUN -R $FULL --log-failed"
  exit 1
fi

OUT="$HOME/ferrocode-apk"
[ -d "$HOME/storage/downloads" ] && OUT="$HOME/storage/downloads/ferrocode-$RUN"
gh run download "$RUN" -R "$FULL" -n ferrocode-apk -D "$OUT"
echo "APK saved to $OUT/FerroCode.apk"
