#!/usr/bin/env python3
"""
Builds Keystave's macOS & cross-platform application icon assets from the Apple
Icon Composer document (`apps/desktop/src-tauri/icons/Keystave.icon`) using the
local macOS `Icon Composer.app` toolchain (`ictool`, `actool`, `IconServices`,
and `iconutil`).

Outputs inside `apps/desktop/src-tauri/icons/`:
  - `Assets.car`       (macOS Tahoe Liquid Glass / Dark / Clear / Tinted dynamic asset catalog)
  - `icon.icns`        (10-slot Retina macOS HIG `.icns`: 16..1024px with 824/1024 squircle & Dock shadow)
  - `icon.png`         (512x512 RGBA PNG)
  - `128x128@2x.png`   (256x256 RGBA PNG)
  - `128x128.png`      (128x128 RGBA PNG)
  - `64x64.png`        (64x64 RGBA PNG)
  - `32x32.png`        (32x32 RGBA PNG)
  - `icon.ico`         (multi-resolution Windows ICO: 16, 24, 32, 48, 64, 128, 256)
  - `icon.svg`         (512x512 vector fallback aligned to the 824/1024 macOS HIG squircle grid)

Also refreshes both bitmaps in `apps/desktop/src-tauri/src/brand_icon_bitmaps.rs`:
  - `KEYSTAVE_TRAY_STACKED_ALPHA_64X36`: 64x-supersampled (512x288 -> 64x36) Optima Bold
    two-line `KEY / STAVE` template alpha mask for the macOS Menu Bar / OS system tray.
  - `KEYSTAVE_WINDOW_ICON_RGBA_64`: 64x64 RGBA8 window icon rendered via Apple Icon Composer.
"""

from __future__ import annotations

import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = REPO_ROOT / "apps/desktop/src-tauri/icons"
ICON_COMPOSER_DOC = ICONS_DIR / "Keystave.icon"
LAYER_SVG_PATH = ICON_COMPOSER_DOC / "Assets/key-stave-stacked.svg"
BITMAPS_RS = REPO_ROOT / "apps/desktop/src-tauri/src/brand_icon_bitmaps.rs"


def locate_ictool() -> str:
    candidates = [
        "/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool",
        "/Applications/Xcode.app/Contents/Developer/usr/bin/ictool",
    ]
    for c in candidates:
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    res = subprocess.run(["xcrun", "--find", "ictool"], capture_output=True, text=True)
    if res.returncode == 0 and res.stdout.strip():
        return res.stdout.strip()
    raise RuntimeError("Could not locate Apple Icon Composer `ictool` on this Mac.")


def build_ico(png_map: dict[int, bytes], out_path: Path) -> None:
    sizes = sorted(png_map.keys())
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = []
    payloads = []
    for sz in sizes:
        data = png_map[sz]
        dim_byte = 0 if sz >= 256 else sz
        entries.append(
            struct.pack(
                "<BBBBHHII",
                dim_byte,
                dim_byte,
                0,
                0,
                1,
                32,
                len(data),
                offset,
            )
        )
        payloads.append(data)
        offset += len(data)
    out_path.write_bytes(header + b"".join(entries) + b"".join(payloads))


def update_brand_bitmaps_rs(tray_alpha_bytes: bytes, rgba64_bytes: bytes) -> None:
    if len(tray_alpha_bytes) != 64 * 36:
        raise RuntimeError(
            f"Expected 2304 alpha bytes for 64x36 tray icon, got {len(tray_alpha_bytes)}"
        )
    if len(rgba64_bytes) != 64 * 64 * 4:
        raise RuntimeError(
            f"Expected 16384 RGBA bytes for 64x64 window icon, got {len(rgba64_bytes)}"
        )

    lines = [
        "// Auto-generated brand icon bitmaps (via `scripts/build-macos-icon.py`):",
        "// - `KEYSTAVE_TRAY_STACKED_ALPHA_64X36`: 64x-supersampled (512x288 -> 64x36) Optima Bold two-line 'KEY / STAVE' template alpha mask for macOS Menu Bar / OS system tray.",
        "// - `KEYSTAVE_WINDOW_ICON_RGBA_64`: 64x64 RGBA8 bitmap rendered via Apple Icon Composer (`Keystave.icon`).",
        "",
        "pub const KEYSTAVE_TRAY_WIDTH: u32 = 64;",
        "pub const KEYSTAVE_TRAY_HEIGHT: u32 = 36;",
        "",
        "pub const KEYSTAVE_TRAY_STACKED_ALPHA_64X36: [u8; 2304] = [",
    ]
    for i in range(0, len(tray_alpha_bytes), 16):
        chunk = ", ".join(str(b) for b in tray_alpha_bytes[i : i + 16])
        lines.append(f"    {chunk},")
    lines.append("];")
    lines.append("")
    lines.append("pub const KEYSTAVE_WINDOW_ICON_RGBA_64: [u8; 16384] = [")
    for i in range(0, len(rgba64_bytes), 16):
        chunk = ", ".join(str(b) for b in rgba64_bytes[i : i + 16])
        lines.append(f"    {chunk},")
    lines.append("];\n")
    BITMAPS_RS.write_text("\n".join(lines), encoding="utf-8")


def write_hig_aligned_svg() -> list[str]:
    raw_svg = LAYER_SVG_PATH.read_text(encoding="utf-8")
    paths = re.findall(r'<path d="([^"]+)"', raw_svg)
    if len(paths) < 2:
        raise RuntimeError(f"Expected 2 <path> lines (KEY / STAVE) in {LAYER_SVG_PATH}")

    # 824/1024 macOS HIG squircle mapped onto 512x512 (x=50, y=50, w=412, h=412, rx=92)
    # Inner scale = 412 / 1024 = 0.40234375, offset = (50, 50)
    path_elems = "\n    ".join(f'<path d="{d}" fill="#FAF9F5"/>' for d in paths)
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <defs>
    <linearGradient id="ks-obs-bg" x1="256" y1="50" x2="256" y2="462" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#23221F"/>
      <stop offset="52%" stop-color="#151513"/>
      <stop offset="100%" stop-color="#10100F"/>
    </linearGradient>
    <linearGradient id="ks-obs-rim" x1="256" y1="50" x2="256" y2="462" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FAF9F5" stop-opacity="0.22"/>
      <stop offset="28%" stop-color="#FAF9F5" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#FAF9F5" stop-opacity="0.03"/>
    </linearGradient>
    <filter id="ks-macos-shadow" x="4%" y="5%" width="92%" height="94%">
      <feDropShadow dx="0" dy="5" stdDeviation="6.5" flood-color="#000000" flood-opacity="0.34"/>
    </filter>
  </defs>

  <!-- macOS HIG 824/1024 Squircle Grid (412x412 centered in 512x512) -->
  <rect x="50" y="50" width="412" height="412" rx="92" fill="url(#ks-obs-bg)" filter="url(#ks-macos-shadow)"/>
  <rect x="51" y="51" width="410" height="410" rx="91" stroke="url(#ks-obs-rim)" stroke-width="2"/>

  <!-- Optima Bold Pure Typographic Two-Line 'KEY / STAVE' Wordmark -->
  <g transform="translate(50 50) scale(0.40234375)">
    {path_elems}
  </g>
</svg>
"""
    (ICONS_DIR / "icon.svg").write_text(svg, encoding="utf-8")
    return paths


def main() -> int:
    if not ICON_COMPOSER_DOC.is_dir() or not LAYER_SVG_PATH.is_file():
        raise RuntimeError(f"Missing Icon Composer bundle or SVG asset: {LAYER_SVG_PATH}")

    ictool = locate_ictool()
    print(f"[icon-composer] Using ictool: {ictool}")

    with tempfile.TemporaryDirectory(prefix="keystave-icon-composer-") as tmp:
        tmp_path = Path(tmp)

        # 1. Validate all 6 macOS Tahoe appearances directly through Icon Composer's `ictool`
        for rend in ["Default", "Dark", "ClearLight", "ClearDark", "TintedLight", "TintedDark"]:
            out_test = tmp_path / f"check_{rend}.png"
            cmd = [
                ictool,
                str(ICON_COMPOSER_DOC),
                "--export-image",
                "--output-file",
                str(out_test),
                "--platform",
                "macOS",
                "--rendition",
                rend,
                "--width",
                "256",
                "--height",
                "256",
                "--scale",
                "1",
            ]
            if "Tinted" in rend:
                cmd += ["--tint-color", "0.08", "--tint-strength", "0.75"]
            res = subprocess.run(cmd, capture_output=True, text=True)
            if res.returncode != 0 or not out_test.exists():
                raise RuntimeError(
                    f"ictool failed for rendition {rend}: {res.stderr or res.stdout}"
                )
        print("[icon-composer] Verified Default, Dark, ClearLight, ClearDark, TintedLight, TintedDark renditions.")

        # 2. Compile Keystave.icon -> Assets.car + fallback .icns via `xcrun actool`
        actool_out = tmp_path / "actool_out"
        actool_out.mkdir()
        partial_plist = tmp_path / "partial_info.plist"
        res_actool = subprocess.run(
            [
                "xcrun",
                "actool",
                str(ICON_COMPOSER_DOC),
                "--compile",
                str(actool_out),
                "--output-format",
                "human-readable-text",
                "--notices",
                "--warnings",
                "--errors",
                "--output-partial-info-plist",
                str(partial_plist),
                "--app-icon",
                "Keystave",
                "--include-all-app-icons",
                "--enable-on-demand-resources",
                "NO",
                "--development-region",
                "en",
                "--target-device",
                "mac",
                "--minimum-deployment-target",
                "14.0",
                "--platform",
                "macosx",
            ],
            capture_output=True,
            text=True,
        )
        if res_actool.returncode != 0:
            raise RuntimeError(f"actool failed:\n{res_actool.stdout}\n{res_actool.stderr}")

        compiled_car = actool_out / "Assets.car"
        compiled_icns = actool_out / "Keystave.icns"
        if not compiled_car.exists() or not compiled_icns.exists():
            raise RuntimeError("actool did not emit Assets.car and Keystave.icns")

        shutil.copyfile(compiled_car, ICONS_DIR / "Assets.car")
        print(f"[icon-composer] Compiled Assets.car ({compiled_car.stat().st_size} bytes)")

        # 3. Mount a temporary valid macOS .app bundle so macOS IconServices renders
        #    every Retina/standard size (16..1024) with authentic Apple HIG 824/1024 squircle & Dock drop shadow,
        #    AND rasterize 8x-supersampled (512x288 -> 64x36) Menu Bar template alpha mask.
        paths = write_hig_aligned_svg()
        tray_svg_path = tmp_path / "tray_512x288.svg"
        # Map 1024x1024 ink center (512.0, 514.22) -> (32.0, 18.0) at scale = 0.0845:
        sc = 0.0845
        tx = 32.0 - 512.0 * sc
        ty = 18.0 - 514.22 * sc
        tray_paths = "\n    ".join(f'<path d="{d}" fill="#FFFFFF"/>' for d in paths)
        tray_svg_path.write_text(
            f"""<svg xmlns="http://www.w3.org/2000/svg" width="512" height="288" viewBox="0 0 64 36" fill="none">
  <g transform="translate({tx:.4f} {ty:.4f}) scale({sc:.5f})">
    {tray_paths}
  </g>
</svg>
""",
            encoding="utf-8",
        )

        host_app = tmp_path / "KeystaveIconHost.app"
        (host_app / "Contents/MacOS").mkdir(parents=True)
        (host_app / "Contents/Resources").mkdir(parents=True)
        stub_exe = host_app / "Contents/MacOS/Keystave"
        stub_exe.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        stub_exe.chmod(0o755)
        shutil.copyfile(compiled_car, host_app / "Contents/Resources/Assets.car")
        shutil.copyfile(compiled_icns, host_app / "Contents/Resources/Keystave.icns")
        (host_app / "Contents/Info.plist").write_text(
            """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Keystave</string>
  <key>CFBundleIdentifier</key><string>dev.keystave.iconhost</string>
  <key>CFBundleName</key><string>Keystave</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>Keystave</string>
  <key>CFBundleIconName</key><string>Keystave</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
</dict>
</plist>
""",
            encoding="utf-8",
        )

        rendered_dir = tmp_path / "rendered"
        rendered_dir.mkdir()
        rgba64_path = tmp_path / "window_64.rgba"
        tray_alpha_path = tmp_path / "tray_64x36.alpha"

        objc_code = r"""
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 6) return 1;
        NSString *appPath = [NSString stringWithUTF8String:argv[1]];
        NSString *outDir = [NSString stringWithUTF8String:argv[2]];
        NSString *rgba64Path = [NSString stringWithUTF8String:argv[3]];
        NSString *traySvgPath = [NSString stringWithUTF8String:argv[4]];
        NSString *trayAlphaOutPath = [NSString stringWithUTF8String:argv[5]];

        NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:appPath];
        if (!icon) return 2;

        const int sizes[] = {16, 24, 32, 48, 64, 128, 256, 512, 1024};
        const int count = sizeof(sizes) / sizeof(sizes[0]);

        for (int s = 0; s < count; s++) {
            int px = sizes[s];
            NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
                initWithBitmapDataPlanes:NULL
                              pixelsWide:px
                              pixelsHigh:px
                           bitsPerSample:8
                         samplesPerPixel:4
                                hasAlpha:YES
                                isPlanar:NO
                          colorSpaceName:NSDeviceRGBColorSpace
                            bitmapFormat:0
                             bytesPerRow:px * 4
                            bitsPerPixel:32];
            if (!rep) return 3;

            double pt = px >= 32 ? ((double)px / 2.0) : 16.0;
            [rep setSize:NSMakeSize(pt, pt)];

            [NSGraphicsContext saveGraphicsState];
            NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
            [ctx setImageInterpolation:NSImageInterpolationHigh];
            [NSGraphicsContext setCurrentContext:ctx];
            [[NSColor clearColor] set];
            NSRectFill(NSMakeRect(0, 0, pt, pt));
            [icon drawInRect:NSMakeRect(0, 0, pt, pt)
                    fromRect:NSZeroRect
                   operation:NSCompositingOperationSourceOver
                    fraction:1.0];
            [NSGraphicsContext restoreGraphicsState];

            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (!png) return 4;
            NSString *pngPath = [NSString stringWithFormat:@"%@/icon_%d.png", outDir, px];
            if (![png writeToFile:pngPath atomically:YES]) return 5;

            if (px == 64) {
                unsigned char *ptr = [rep bitmapData];
                NSMutableData *raw = [NSMutableData dataWithLength:64 * 64 * 4];
                unsigned char *dst = (unsigned char *)[raw mutableBytes];
                for (int i = 0; i < 64 * 64; i++) {
                    int r = ptr[i * 4 + 0];
                    int g = ptr[i * 4 + 1];
                    int b = ptr[i * 4 + 2];
                    int a = ptr[i * 4 + 3];
                    if (a > 0 && a < 255) {
                        dst[i * 4 + 0] = (unsigned char)MIN(255, (r * 255 + a / 2) / a);
                        dst[i * 4 + 1] = (unsigned char)MIN(255, (g * 255 + a / 2) / a);
                        dst[i * 4 + 2] = (unsigned char)MIN(255, (b * 255 + a / 2) / a);
                        dst[i * 4 + 3] = (unsigned char)a;
                    } else {
                        dst[i * 4 + 0] = (unsigned char)r;
                        dst[i * 4 + 1] = (unsigned char)g;
                        dst[i * 4 + 2] = (unsigned char)b;
                        dst[i * 4 + 3] = (unsigned char)a;
                    }
                }
                if (![raw writeToFile:rgba64Path atomically:YES]) return 6;
            }
        }

        // Rasterize 64x-supersampled (512x288 -> 8x8 box-filtered 64x36) Menu Bar template alpha mask
        NSImage *trayImg = [[NSImage alloc] initWithContentsOfFile:traySvgPath];
        if (!trayImg) return 7;
        const int superW = 512, superH = 288;
        NSBitmapImageRep *tRep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:superW
                          pixelsHigh:superH
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSDeviceRGBColorSpace
                        bitmapFormat:0
                         bytesPerRow:superW * 4
                        bitsPerPixel:32];
        [tRep setSize:NSMakeSize(superW, superH)];
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext *tCtx = [NSGraphicsContext graphicsContextWithBitmapImageRep:tRep];
        [tCtx setImageInterpolation:NSImageInterpolationHigh];
        [NSGraphicsContext setCurrentContext:tCtx];
        [[NSColor clearColor] set];
        NSRectFill(NSMakeRect(0, 0, superW, superH));
        [trayImg drawInRect:NSMakeRect(0, 0, superW, superH)
                   fromRect:NSZeroRect
                  operation:NSCompositingOperationSourceOver
                   fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        unsigned char *tPtr = [tRep bitmapData];
        NSMutableData *alphaData = [NSMutableData dataWithLength:64 * 36];
        unsigned char *aDst = (unsigned char *)[alphaData mutableBytes];
        for (int ty = 0; ty < 36; ty++) {
            for (int tx = 0; tx < 64; tx++) {
                int sumA = 0;
                for (int sy = 0; sy < 8; sy++) {
                    int py = ty * 8 + sy;
                    for (int sx = 0; sx < 8; sx++) {
                        int px = tx * 8 + sx;
                        sumA += tPtr[(py * superW + px) * 4 + 3];
                    }
                }
                aDst[ty * 64 + tx] = (unsigned char)((sumA + 32) / 64);
            }
        }
        if (![alphaData writeToFile:trayAlphaOutPath atomically:YES]) return 8;
    }
    return 0;
}
"""
        objc_file = tmp_path / "render_icons.m"
        objc_bin = tmp_path / "render_icons"
        objc_file.write_text(objc_code, encoding="utf-8")
        cc_env = dict(os.environ)
        cc_env.pop("SDKROOT", None)
        xcode_dev = "/Applications/Xcode.app/Contents/Developer"
        if os.path.isdir(xcode_dev):
            cc_env["DEVELOPER_DIR"] = xcode_dev
        res_cc = subprocess.run(
            [
                "xcrun",
                "--sdk",
                "macosx",
                "clang",
                "-O2",
                "-fobjc-arc",
                "-framework",
                "AppKit",
                "-framework",
                "Foundation",
                str(objc_file),
                "-o",
                str(objc_bin),
            ],
            capture_output=True,
            text=True,
            env=cc_env,
        )
        if res_cc.returncode != 0:
            raise RuntimeError(f"clang compile failed:\n{res_cc.stderr}")
        res_run = subprocess.run(
            [
                str(objc_bin),
                str(host_app),
                str(rendered_dir),
                str(rgba64_path),
                str(tray_svg_path),
                str(tray_alpha_path),
            ],
            capture_output=True,
            text=True,
            env=cc_env,
        )
        if res_run.returncode != 0:
            raise RuntimeError(
                f"IconServices/Tray render failed (code {res_run.returncode}):\n{res_run.stderr}"
            )

        # 4. Assemble full 10-slot macOS `.iconset` -> `icon.icns` via `iconutil`
        iconset_dir = tmp_path / "Keystave.iconset"
        iconset_dir.mkdir()
        iconset_slots = {
            "icon_16x16.png": 16,
            "icon_16x16@2x.png": 32,
            "icon_32x32.png": 32,
            "icon_32x32@2x.png": 64,
            "icon_128x128.png": 128,
            "icon_128x128@2x.png": 256,
            "icon_256x256.png": 256,
            "icon_256x256@2x.png": 512,
            "icon_512x512.png": 512,
            "icon_512x512@2x.png": 1024,
        }
        for slot_name, px in iconset_slots.items():
            shutil.copyfile(rendered_dir / f"icon_{px}.png", iconset_dir / slot_name)

        res_iconutil = subprocess.run(
            ["iconutil", "-c", "icns", str(iconset_dir), "-o", str(ICONS_DIR / "icon.icns")],
            capture_output=True,
            text=True,
        )
        if res_iconutil.returncode != 0:
            raise RuntimeError(f"iconutil failed:\n{res_iconutil.stderr}")

        # 5. Copy standard Tauri PNG targets & build multi-res Windows `icon.ico`
        shutil.copyfile(rendered_dir / "icon_512.png", ICONS_DIR / "icon.png")
        shutil.copyfile(rendered_dir / "icon_256.png", ICONS_DIR / "128x128@2x.png")
        shutil.copyfile(rendered_dir / "icon_128.png", ICONS_DIR / "128x128.png")
        shutil.copyfile(rendered_dir / "icon_64.png", ICONS_DIR / "64x64.png")
        shutil.copyfile(rendered_dir / "icon_32.png", ICONS_DIR / "32x32.png")

        ico_pngs = {
            sz: (rendered_dir / f"icon_{sz}.png").read_bytes()
            for sz in [16, 24, 32, 48, 64, 128, 256]
        }
        build_ico(ico_pngs, ICONS_DIR / "icon.ico")

        # 6. Update `brand_icon_bitmaps.rs` (`KEYSTAVE_TRAY_STACKED_ALPHA_64X36` + `KEYSTAVE_WINDOW_ICON_RGBA_64`)
        update_brand_bitmaps_rs(tray_alpha_path.read_bytes(), rgba64_path.read_bytes())

    print("[icon-composer] Successfully updated all macOS & desktop icon assets + 64x36 stacked tray bitmap.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
