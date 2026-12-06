#!/usr/bin/env bash
# One-paste setup for the daily slip Pi. Run on the Pi:
#   curl -sL https://raw.githubusercontent.com/gray-finch/daily-slip-checkin/main/setup.sh | bash
# Safe to run again if something stops partway.
set -e

main() {
say() { printf '\n\033[1m== %s ==\033[0m\n' "$1"; }

if [ "$USER" != "pi" ]; then
  echo "This Pi's user is '$USER', but the slip expects 'pi'. Re-flash the card with username pi."
  exit 1
fi

say "1/5 Installing git"
sudo apt-get update -q
sudo apt-get install -y -q git

say "2/5 Making this Pi's GitHub key"
mkdir -p ~/.ssh && chmod 700 ~/.ssh
[ -f ~/.ssh/daily_slip ] || ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/daily_slip -C "daily-slip-pi"
grep -q daily_slip ~/.ssh/config 2>/dev/null || \
  printf 'Host github.com\n  HostName ssh.github.com\n  Port 443\n  IdentityFile ~/.ssh/daily_slip\n' >> ~/.ssh/config
chmod 600 ~/.ssh/config
ssh-keyscan -p 443 ssh.github.com 2>/dev/null >> ~/.ssh/known_hosts || true

until ssh -o BatchMode=yes -T git@github.com < /dev/null 2>&1 | grep -q "successfully authenticated"; do
  echo
  echo "Copy this whole line (select it, then right-click):"
  echo
  cat ~/.ssh/daily_slip.pub
  echo
  echo "Then on github.com open:  gray-finch/daily-slip -> Settings -> Deploy keys -> Add deploy key"
  echo "Title: Pi.  Paste the line.  Tick 'Allow write access'.  Click Add key."
  read -r -p "Press Enter here when you've added it... " < /dev/tty
done
echo "GitHub key works."

say "3/5 Downloading the slip program"
if [ -d ~/daily-slip/.git ]; then
  git -C ~/daily-slip pull -q < /dev/null
else
  git clone -q git@github.com:gray-finch/daily-slip.git ~/daily-slip < /dev/null
fi
cd ~/daily-slip
git config user.name "Daily slip Pi"
git config user.email "pi@daily-slip"

say "4/5 Installing (15-30 minutes on a Pi Zero - let it run)"
bash install.sh < /dev/null

say "5/5 Testing"
~/slip-venv/bin/python print_slip.py --date 2027-01-12 --text | head -40
./sync.sh && echo "Sync with GitHub: OK ($(git log -1 --format=%cd --date=short))"

echo
echo "All set. The slip prints at 6:45 a.m. on school days once the printer is plugged in."
echo "When the printer arrives: plug it in, run  lsusb  and send the output to Claude."
}

# Everything is inside main() so bash reads the whole script before running it
# (otherwise commands that read input can swallow the rest of the script).
main "$@"
