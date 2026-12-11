#!/usr/bin/env python3
"""Render assets/demo.gif, the README demo loop, from the demo-app numbers.

The slides tell the whole loop in about eight seconds: measure -> diagnose ->
fix one cause -> prove it with the gate. Every number is the recorded demo-app
result (README, "Result on the demo app"); nothing is measured here.

Usage: python3 tools/render-demo.py   (needs Pillow: pip install pillow)
"""
import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit("Pillow is required: pip install pillow")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets", "demo.gif")
W, H = 960, 540
BG = (11, 18, 32)
PANEL = (17, 27, 48)
INK = (226, 232, 240)
DIM = (148, 163, 184)
CYAN = (34, 211, 238)
GREEN = (52, 211, 153)
RED = (248, 113, 113)
AMBER = (251, 191, 36)

FONT_CANDIDATES = [
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Supplemental/Courier New.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
]


def font(size):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def base(step, total=5):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([24, 24, W - 24, 52], fill=PANEL)
    d.text((44, 34), "render-doctor", font=font(22), fill=CYAN)
    d.text((W - 44, 34), "measure -> diagnose -> fix -> prove", font=font(19), fill=DIM, anchor="ra")
    for i in range(total):
        x = 44 + i * 30
        d.ellipse([x, H - 44, x + 14, H - 30], fill=CYAN if i == step else (51, 65, 85))
    d.text((W - 44, H - 32), f"{step + 1}/{total}", font=font(18), fill=DIM, anchor="ra")
    return img, d


def lines(d, rows, x=56, y=110, gap=12):
    for text, size, color in rows:
        f = font(size)
        if f.getlength(text) > W - 2 * x:
            raise SystemExit(f"line too wide for {W}px canvas: {text!r}")
        d.text((x, y), text, font=f, fill=color)
        y += size + gap
    return y


def slide_title():
    img, d = base(0)
    lines(d, [
        ("Typing in the filter is laggy.", 40, INK),
        ("", 18, INK),
        ("A coding agent guesses: memo, useCallback, useMemo...", 25, DIM),
        ("render-doctor measures first.", 31, CYAN),
        ("", 18, INK),
        ("Every render in Chrome: why it happened,", 25, INK),
        ("what it cost, and which line created it.", 25, INK),
    ])
    return img


def slide_measure():
    img, d = base(1)
    y = lines(d, [
        ("1  MEASURE  (same scenario, 5 runs/side, 4x CPU)", 27, CYAN),
        ("", 16, INK),
        ("Render score        4/100   critical", 30, RED),
        ("Component renders   10,270  per run", 30, INK),
        ("Avoidable renders    9,820  (95.6%)", 30, AMBER),
        ("React render time    445.3 ms/run", 30, INK),
        ("INP                     88 ms", 30, INK),
    ], y=100)
    d.text((56, y + 8), "One interaction, counted exactly - not sampled, not guessed.", font=font(21), fill=DIM)
    return img


def slide_diagnose():
    img, d = base(2)
    y = lines(d, [
        ("2  DIAGNOSE  (root causes, ranked by ms/run)", 27, CYAN),
        ("", 16, INK),
        ("[F16] List @ App.jsx:38  state set to a NEW object", 25, INK),
        ("      with the SAME value, 12 of 14 times/run", 25, DIM),
        ("[F1+F2] Row @ App.jsx:42  unstable props + context", 25, INK),
        ("      9,600 avoidable renders/run", 25, DIM),
        ("[F12] Tag @ App.jsx:58  remounts, random keys", 25, INK),
        ("      156 mounts/run with identical data", 25, DIM),
    ], y=100)
    d.text((56, y + 8), "Each finding names the line and the fix pattern.", font=font(21), fill=DIM)
    return img


def slide_fix():
    img, d = base(3)
    y = lines(d, [
        ("3  FIX  (one cause at a time, then re-measure)", 27, CYAN),
        ("", 16, INK),
        ("[ok] {[pointer, setPointer]} -> store a boolean", 27, GREEN),
        ("[ok] style/onSelect/context -> stable references", 27, GREEN),
        ("[ok] key={Math.random()} -> key={tag.id}", 27, GREEN),
        ("[ok] window width subscribe -> primitive deps", 27, GREEN),
        ("", 16, INK),
        ("Anything the gate does not confirm is reverted.", 25, DIM),
    ], y=100)
    d.text((56, y + 4), "Speculative memoization does not survive the loop.", font=font(21), fill=DIM)
    return img


def slide_prove():
    img, d = base(4)
    y = lines(d, [
        ("4  PROVE  (statistical gate, visible output checked)", 27, CYAN),
        ("", 16, INK),
        ("Component renders   10,270 -> 28      -99.7%", 29, INK),
        ("React render time    445.3 -> 21.6 ms  -95%", 29, INK),
        ("INP                      88 -> 40 ms    -55%", 29, INK),
        ("Remounts / cascades    169/11 -> 0/0", 29, INK),
    ], y=100)
    d.rounded_rectangle([56, y + 16, 470, y + 82], radius=12, fill=GREEN)
    d.text((263, y + 49), "IMPROVED", font=font(34), fill=(6, 24, 16), anchor="mm")
    d.text((498, y + 49), "p = 0.008  (n = 5 vs 5)", font=font(24), fill=DIM, anchor="lm")
    d.text((56, y + 102), "React 19 demo app - reproduce it: npm run selftest", font=font(21), fill=DIM)
    return img


def main():
    frames = [slide_title(), slide_measure(), slide_diagnose(), slide_fix(), slide_prove()]
    frames[0].save(
        OUT, save_all=True, append_images=frames[1:], duration=1700, loop=0,
        disposal=2, optimize=True,
    )
    print(f"{OUT} ({os.path.getsize(OUT) // 1024} KB, {len(frames)} frames)")


if __name__ == "__main__":
    main()
