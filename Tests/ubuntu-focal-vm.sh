#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 ]]
tests=$(cd "$(dirname "$0")" && pwd)
project=$(dirname "$tests")
scope=${INKLEAF_TEST_SCOPE:-desktop}
if [[ $1 == --wheel-source ]]; then
    scope=wheel-source
else
    package=$(realpath "$1")
    [[ -f "$package" ]]
fi
work=$(mktemp -d)
cleanup() {
    if [[ $? != 0 && -f "$work/boot.log" ]]; then tail -n 80 "$work/boot.log"; fi
    if [[ -f "$work/guest.log" ]]; then cat "$work/guest.log"; fi
    rm -rf "$work"
}
trap cleanup EXIT
cd "$work"

# Pinned Canonical cloud image and its published SHA256SUMS entry.
url=https://cloud-images.ubuntu.com/releases/focal/release-20250624/ubuntu-20.04-server-cloudimg-amd64.img
curl --fail --location --silent --show-error --retry 4 --retry-all-errors "$url" -o focal.img
echo '18f2977d77dfea1b74aee14533bd21c34f789139e949c57023b7364894b7e5e9  focal.img' | sha256sum -c -
qemu-img resize -f qcow2 focal.img +8G
printf 'instance-id: inkleaf-focal\nlocal-hostname: inkleaf-focal\n' > meta-data
cloud-localds seed.iso "$tests/ubuntu-focal-guest.sh" meta-data
printf '%s\n' "$scope" > scope
payload=("Tests=$tests" scope)
if [[ $scope == wheel || $scope == wheel-source ]]; then
    # Both measurements run on the same guest, viewport and virtual input device.
    mkdir baseline
    git -C "$project" archive v1.1.6 Linux Web Vendor | tar -xf - -C baseline
    payload+=("baseline=baseline")
fi
if [[ $scope == wheel-source ]]; then
    payload+=("Linux=$project/Linux" "Web=$project/Web" "Vendor=$project/Vendor")
else
    sha256sum "$package"
    payload+=("package.deb=$package")
fi
genisoimage -quiet -R -V INKLEAF_TEST -o payload.iso -graft-points "${payload[@]}"

accel=tcg
cpu=max
if [[ -r /dev/kvm && -w /dev/kvm ]]; then accel=kvm; cpu=host; fi
echo "Booting the Focal guest with QEMU acceleration: $accel"
timeout --kill-after=10s 30m qemu-system-x86_64 \
  -machine "accel=$accel" -cpu "$cpu" -m 3072 -smp 2 -display none -monitor none -serial file:boot.log -no-reboot \
  -nic user,model=virtio-net-pci -drive file=focal.img,format=qcow2,if=virtio \
  -drive file=seed.iso,format=raw,if=virtio,readonly=on -drive file=payload.iso,format=raw,if=virtio,readonly=on \
  -device virtio-serial-pci -chardev file,id=guestlog,path=guest.log \
  -device virtserialport,chardev=guestlog,name=org.inkleaf.log -chardev file,id=result,path=result \
  -device virtserialport,chardev=result,name=org.inkleaf.test
grep -Fx PASS result
