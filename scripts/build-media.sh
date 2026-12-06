#!/bin/bash
# Build-machine task only. The destination iMac receives the finished binaries.
set -euo pipefail
build_root="$1"
media_prefix="${2:-$build_root/media-prefix}"
export MACOSX_DEPLOYMENT_TARGET=13.5
export CC=/usr/bin/clang
export CXX=/usr/bin/clang++
mkdir -p "$media_prefix"
cd "$build_root/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55"
./configure --prefix="$media_prefix" --host=aarch64-apple-darwin --enable-static --enable-pic --disable-cli --disable-opencl --extra-cflags='-mmacosx-version-min=13.5' --extra-ldflags='-mmacosx-version-min=13.5'
/usr/bin/make -j4
/usr/bin/make install
cd "$build_root/ffmpeg-9.1"
export PKG_CONFIG_PATH="$media_prefix/lib/pkgconfig"
./configure --prefix="$media_prefix" --cc=/usr/bin/clang --cxx=/usr/bin/clang++ --arch=arm64 --target-os=darwin \
  --disable-autodetect --disable-shared --enable-static --disable-debug --disable-doc --disable-ffplay \
  --enable-gpl --enable-libx264 --enable-securetransport --enable-zlib --enable-videotoolbox --enable-audiotoolbox \
  --pkg-config-flags=--static --extra-cflags="-mmacosx-version-min=13.5 -I$media_prefix/include" \
  --extra-ldflags="-mmacosx-version-min=13.5 -L$media_prefix/lib"
/usr/bin/make -j4
/usr/bin/make install
