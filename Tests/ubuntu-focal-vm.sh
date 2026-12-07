#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 && -f $1 ]]
package=$(realpath "$1")
tests=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'if [[ -f "$work/guest.log" ]]; then cat "$work/guest.log"; fi; rm -rf "$work"' EXIT
cd "$work"

# Pinned Canonical cloud image and its published SHA256SUMS entry.
url=https://cloud-images.ubuntu.com/releases/focal/release-20250624/ubuntu-20.04-server-cloudimg-amd64.img
curl --fail --location --silent --show-error --retry 4 --retry-all-errors "$url" -o focal.img
echo '18f2977d77dfea1b74aee14533bd21c34f789139e949c57023b7364894b7e5e9  focal.img' | sha256sum -c -
qemu-img resize -f qcow2 focal.img +8G
printf 'instance-id: inkleaf-focal\nlocal-hostname: inkleaf-focal\n' > meta-data
cloud-localds seed.iso "$tests/ubuntu-focal-guest.sh" meta-data
printf '%s\n' "${INKLEAF_TEST_SCOPE:-desktop}" > scope
genisoimage -quiet -R -V INKLEAF_TEST -o payload.iso -graft-points "package.deb=$package" "Tests=$tests" scope
sha256sum "$package"

accel=tcg
cpu=max
if [[ -r /dev/kvm && -w /dev/kvm ]]; then accel=kvm; cpu=host; fi
echo "Booting the Focal guest with QEMU acceleration: $accel"
timeout --kill-after=10s 30m qemu-system-x86_64 \
  -machine "accel=$accel" -cpu "$cpu" -m 3072 -smp 2 -display none -monitor none -serial stdio -no-reboot \
  -nic user,model=virtio-net-pci -drive file=focal.img,format=qcow2,if=virtio \
  -drive file=seed.iso,format=raw,if=virtio,readonly=on -drive file=payload.iso,format=raw,if=virtio,readonly=on \
  -device virtio-serial-pci -chardev file,id=guestlog,path=guest.log \
  -device virtserialport,chardev=guestlog,name=org.inkleaf.log -chardev file,id=result,path=result \
  -device virtserialport,chardev=result,name=org.inkleaf.test
grep -Fx PASS result
