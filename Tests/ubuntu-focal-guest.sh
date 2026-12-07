#!/usr/bin/env bash
# NoCloud user-data, run once by cloud-init after the Focal guest has booted.
set -euo pipefail
trap 'systemctl --no-block poweroff' EXIT
exec >/dev/virtio-ports/org.inkleaf.log 2>&1
trap 'echo "Focal guest failed at line $LINENO: $BASH_COMMAND" >&2' ERR
. /etc/os-release
echo "Guest: $PRETTY_NAME, kernel $(uname -r), $(uname -m)"
[[ "$VERSION_ID" == 20.04 && "$(uname -r)" == 5.4.*-generic && "$(uname -m)" == x86_64 ]]
mount -o ro /dev/disk/by-label/INKLEAF_TEST /mnt
sha256sum /mnt/package.deb
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=4 update
apt-get -o DPkg::Lock::Timeout=180 -o Acquire::Retries=4 install -y --no-install-recommends /mnt/package.deb xvfb xauth xdotool dbus-x11 openbox
dpkg-query -W -f='${Package} ${Version}\n' inkleaf python3 gir1.2-gtk-3.0 'gir1.2-webkit2-*'

runtime=/run/user/$(id -u ubuntu)
install -d -m 0700 -o ubuntu -g ubuntu "$runtime"
if grep -qx export /mnt/scope; then
  apt-get -o Acquire::Retries=4 install -y --no-install-recommends poppler-utils
  test_command=(/usr/bin/python3 -B /mnt/Tests/linux-export-options.py --gtk --installed)
else
  test_command=(bash /mnt/Tests/linux-smoke.sh)
fi
runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$runtime" LANG=C.UTF-8 \
  GDK_BACKEND=x11 GTK_USE_PORTAL=0 GSETTINGS_BACKEND=memory WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 \
  dbus-run-session -- xvfb-run -a "${test_command[@]}"
echo PASS > /dev/virtio-ports/org.inkleaf.test
