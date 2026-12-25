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
scope=$(cat /mnt/scope)
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=4 update
dependencies=(xvfb xauth xdotool dbus-x11)
if [[ $scope == wheel-source ]]; then
  dependencies+=(python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.0)
  test_command=(/usr/bin/python3 -B /mnt/Tests/linux-wheel.py --baseline-root /mnt/baseline)
else
  sha256sum /mnt/package.deb
  dependencies+=(/mnt/package.deb openbox)
  if [[ $scope == wheel ]]; then
    test_command=(/usr/bin/python3 -B /mnt/Tests/linux-wheel.py --baseline-root /mnt/baseline --installed)
  elif [[ $scope == update-restore ]]; then
    dependencies+=(x11-utils)
    test_command=(/usr/bin/python3 -B /mnt/Tests/linux-update-restore.py)
  elif [[ $scope == editor ]]; then
    dependencies+=(x11-utils)
    test_command=(/usr/bin/python3 -B /mnt/Tests/linux-selection-copy.py reported)
  elif [[ $scope == code-edit ]]; then
    test_command=(bash /mnt/Tests/linux-smoke.sh --code-edit-only)
  elif [[ $scope == export || $scope == tables-export ]]; then
    dependencies+=(poppler-utils)
    test_command=(/usr/bin/python3 -B /mnt/Tests/linux-export-options.py --gtk --installed)
  else
    test_command=(bash /mnt/Tests/linux-smoke.sh)
  fi
fi
apt-get -o DPkg::Lock::Timeout=180 -o Acquire::Retries=4 install -y --no-install-recommends "${dependencies[@]}"
dpkg-query -W -f='${Package} ${Version}\n' python3 gir1.2-gtk-3.0 'gir1.2-webkit2-*'
if [[ $scope != wheel-source ]]; then dpkg-query -W inkleaf; fi

runtime=/run/user/$(id -u ubuntu)
install -d -m 0700 -o ubuntu -g ubuntu "$runtime"
runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$runtime" LANG=C.UTF-8 \
  GDK_BACKEND=x11 GTK_USE_PORTAL=0 GSETTINGS_BACKEND=memory WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1 \
  dbus-run-session -- xvfb-run -a "${test_command[@]}"
if [[ $scope == tables-export ]]; then
  runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$runtime" LANG=C.UTF-8 \
    dbus-run-session -- xvfb-run -a bash /mnt/Tests/linux-smoke.sh --freeze-only
fi
if [[ $scope == update-restore ]]; then
  runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$runtime" LANG=C.UTF-8 \
    dbus-run-session -- xvfb-run -a bash /mnt/Tests/linux-smoke.sh --code-edit-only
  runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$runtime" LANG=C.UTF-8 \
    dbus-run-session -- xvfb-run -a /usr/bin/python3 -B /mnt/Tests/linux-selection-copy.py
fi
echo PASS > /dev/virtio-ports/org.inkleaf.test
