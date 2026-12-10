#!/usr/bin/env bash
# TeamViewer remote support for binc-PC (Linux Mint).
#
# Why: the temporary TeamViewer password / session code expires (TeamViewer restarts, or
# the session times out) and Lucas gets "session code expired". This sets a PERMANENT
# password and makes sure the TeamViewer service is running, so Lucas can connect any
# time the PC is on and you are logged in.
#
#   bash teamviewer-support.sh          turn support ON  -> prints ID + password to send to Lucas
#   bash teamviewer-support.sh --off    turn support OFF -> stops TeamViewer, new random password
#
# It only runs the `teamviewer` command that is already installed. It installs and
# downloads nothing. It asks for your sudo password once.

set -u

if [ "$(uname -s)" != "Linux" ]; then
  echo "This script is for the Linux PC (binc-PC). Nothing was changed."
  exit 1
fi
if ! command -v teamviewer >/dev/null 2>&1; then
  echo "TeamViewer is not installed here (no 'teamviewer' command). Install it from"
  echo "https://www.teamviewer.com/en/download/linux/ , open it once, then run this again."
  exit 1
fi

newpass() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 14; }

# The command names changed between TeamViewer versions: try the new form, then the old.
tv_sudo() { sudo teamviewer "$@" 2>/dev/null || sudo teamviewer "--$1" "${@:2}"; }

if [ "${1:-}" = "--off" ]; then
  tv_sudo daemon stop
  tv_sudo daemon disable
  tv_sudo passwd "$(newpass)" >/dev/null
  echo "Support is OFF: TeamViewer service stopped, old password replaced."
  exit 0
fi

if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  echo "Note: you are on a Wayland session; TeamViewer can only show the screen on X11."
  echo "Log out and pick the 'Cinnamon' (X11) session at the login screen if Lucas sees a black screen."
fi

PW="$(newpass)"
tv_sudo daemon enable
tv_sudo daemon start
tv_sudo passwd "$PW" || { echo "Could not set the password; run 'teamviewer help' and send Lucas the output."; exit 1; }

# Wait up to 40 s for TeamViewer to come online and show its ID.
ID=""
for _ in $(seq 1 20); do
  ID="$(teamviewer info 2>/dev/null | grep -i -E 'TeamViewer ID' | grep -o -E '[0-9][0-9 ]{7,}' | head -1)"
  [ -n "$ID" ] && break
  sleep 2
done

echo
echo "================ send these two lines to Lucas ================"
echo "TeamViewer ID : ${ID:-<not shown yet: run 'teamviewer info'>}"
echo "Password      : $PW"
echo "================================================================"
echo "Keep the PC on and stay logged in. When Lucas is done, run:  bash $0 --off"
