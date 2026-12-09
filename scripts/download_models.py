#!/usr/bin/env python3
"""
Portable AI Stack — Resumable Cross-Platform Model Download Manager
- Strictly zero hardcoded drive letters or /Volumes paths.
- Uses ./temp_cache for partial downloads (.part) with HTTP Range resume.
- Verifies free disk space (with a 2 GiB safety buffer) before downloading.
- Never downloads multi-gigabyte weights without explicit selection/confirmation.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"
TEMP_CACHE_DIR = ROOT_DIR / "temp_cache"
SAFETY_BUFFER_BYTES = 4 * 1024**3  # Always keep at least 4 GiB free


@dataclass(frozen=True)
class ModelSpec:
    id: str
    category: str  # llm | image | video
    name: str
    subfolder: str
    filename: str
    url: str
    expected_bytes: int
    quant: str
    notes: str

    @property
    def dest_path(self) -> Path:
        return MODELS_DIR / self.subfolder / self.filename

    @property
    def size_gib(self) -> float:
        return self.expected_bytes / (1024**3)


CATALOG: Dict[str, ModelSpec] = {
    # --- Text / Reasoning LLMs ---
    "qwen3-8b-q4": ModelSpec(
        id="qwen3-8b-q4",
        category="llm",
        name="Qwen3 8B (Q4_K_M GGUF)",
        subfolder="llm",
        filename="Qwen3-8B-Q4_K_M.gguf",
        url="https://huggingface.co/unsloth/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
        expected_bytes=5027784512,
        quant="Q4_K_M",
        notes="Recommended primary local reasoning & agent LLM",
    ),
    "qwen2.5-7b-q4": ModelSpec(
        id="qwen2.5-7b-q4",
        category="llm",
        name="Qwen2.5 7B Instruct (Q4_K_M GGUF)",
        subfolder="llm",
        filename="Qwen2.5-7B-Instruct-Q4_K_M.gguf",
        url="https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf",
        expected_bytes=4683074240,
        quant="Q4_K_M",
        notes="Alternative fast instruction-following Qwen2.5 7B",
    ),
    # --- Mobile / Android Phone LLMs (8 GB RAM ARM64) ---
    "qwen3-4b-q4": ModelSpec(
        id="qwen3-4b-q4",
        category="mobile",
        name="Qwen3 4B (Q4_K_M GGUF - Android Primary)",
        subfolder="llm_mobile",
        filename="Qwen3-4B-Q4_K_M.gguf",
        url="https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf",
        expected_bytes=2497281312,
        quant="Q4_K_M",
        notes="Best quality mobile reasoning model for 8 GB RAM Android phones",
    ),
    "qwen3-1.7b-q4": ModelSpec(
        id="qwen3-1.7b-q4",
        category="mobile",
        name="Qwen3 1.7B (Q4_K_M GGUF - Android Ultra-Fast)",
        subfolder="llm_mobile",
        filename="Qwen3-1.7B-Q4_K_M.gguf",
        url="https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf",
        expected_bytes=1107409472,
        quant="Q4_K_M",
        notes="Ultra-fast, low-RAM mobile LLM for instant on-device replies",
    ),
    # --- Multimodal Vision-Language LLM (Images + Video Frames) ---
    "qwen3-vl-4b-q4": ModelSpec(
        id="qwen3-vl-4b-q4",
        category="vision",
        name="Qwen3-VL 4B Instruct (Q4_K_M GGUF)",
        subfolder="llm_vision",
        filename="Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        url="https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        expected_bytes=2497281664,
        quant="Q4_K_M",
        notes="Fast multimodal Vision-Language LLM for photos & video frame analysis",
    ),
    "qwen3-vl-4b-mmproj": ModelSpec(
        id="qwen3-vl-4b-mmproj",
        category="vision",
        name="Qwen3-VL 4B Vision Projector (mmproj Q8_0)",
        subfolder="llm_vision",
        filename="mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf",
        url="https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf",
        expected_bytes=453974304,
        quant="Q8_0",
        notes="Required multimodal projector paired with Qwen3VL-4B-Instruct",
    ),
    # --- Image Generation (FLUX.1-schnell GGUF + Encoders + VAE) ---
    "flux-schnell-q4": ModelSpec(
        id="flux-schnell-q4",
        category="image",
        name="FLUX.1-schnell UNET (Q4_K_S GGUF)",
        subfolder="diffusion_models",
        filename="flux1-schnell-Q4_K_S.gguf",
        url="https://huggingface.co/city96/FLUX.1-schnell-gguf/resolve/main/flux1-schnell-Q4_K_S.gguf",
        expected_bytes=6783943712,
        quant="Q4_K_S",
        notes="4-step fast image generation via ComfyUI-GGUF",
    ),
    "flux-clip-l": ModelSpec(
        id="flux-clip-l",
        category="image",
        name="FLUX CLIP-L Text Encoder",
        subfolder="text_encoders",
        filename="clip_l.safetensors",
        url="https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors",
        expected_bytes=246144152,
        quant="FP16",
        notes="Required CLIP-L encoder for FLUX.1",
    ),
    "flux-t5-q4": ModelSpec(
        id="flux-t5-q4",
        category="image",
        name="T5-XXL v1.1 Text Encoder (Q4_K_M GGUF)",
        subfolder="text_encoders",
        filename="t5-v1_1-xxl-encoder-Q4_K_M.gguf",
        url="https://huggingface.co/city96/t5-v1_1-xxl-encoder-gguf/resolve/main/t5-v1_1-xxl-encoder-Q4_K_M.gguf",
        expected_bytes=2896123072,
        quant="Q4_K_M",
        notes="Shared quantized T5-XXL encoder for FLUX & LTX-Video (saves 2 GiB vs FP8)",
    ),
    "flux-t5-fp8": ModelSpec(
        id="flux-t5-fp8",
        category="image",
        name="T5-XXL Text Encoder (FP8 e4m3fn)",
        subfolder="text_encoders",
        filename="t5xxl_fp8_e4m3fn.safetensors",
        url="https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn.safetensors",
        expected_bytes=4893934904,
        quant="FP8",
        notes="Optional higher-precision T5-XXL encoder (4.56 GiB)",
    ),
    "flux-vae": ModelSpec(
        id="flux-vae",
        category="image",
        name="FLUX VAE (BF16)",
        subfolder="vae",
        filename="flux-vae-bf16.safetensors",
        url="https://huggingface.co/Kijai/flux-fp8/resolve/main/flux-vae-bf16.safetensors",
        expected_bytes=167664710,
        quant="BF16",
        notes="Ungated FLUX.1 VAE weights",
    ),
    "flux-kontext-dev-q4": ModelSpec(
        id="flux-kontext-dev-q4",
        category="edit",
        name="FLUX.1-Kontext-dev (Q4_K_M GGUF - Image Editing)",
        subfolder="diffusion_models",
        filename="flux1-kontext-dev-Q4_K_M.gguf",
        url="https://huggingface.co/QuantStack/FLUX.1-Kontext-dev-GGUF/resolve/main/flux1-kontext-dev-Q4_K_M.gguf",
        expected_bytes=6931817760,
        quant="Q4_K_M",
        notes="Natural-language image editing via ComfyUI-GGUF (reuses FLUX clip_l, T5, VAE)",
    ),
    # --- Video Generation (LTX-Video / LTX-2) ---
    "ltxv-2b-fp8": ModelSpec(
        id="ltxv-2b-fp8",
        category="video",
        name="LTX-Video 2B v0.9.8 Distilled (FP8 Checkpoint)",
        subfolder="checkpoints",
        filename="ltxv-2b-0.9.8-distilled-fp8.safetensors",
        url="https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-2b-0.9.8-distilled-fp8.safetensors",
        expected_bytes=4461695684,
        quant="FP8",
        notes="Recommended all-in-one fast video checkpoint (includes VAE; shares T5)",
    ),
    "ltxv-2b-gguf": ModelSpec(
        id="ltxv-2b-gguf",
        category="video",
        name="LTX-Video 2B v0.9 (Q4_K_M GGUF)",
        subfolder="diffusion_models",
        filename="ltx-video-2b-v0.9-Q4_K_M.gguf",
        url="https://huggingface.co/city96/LTX-Video-gguf/resolve/main/ltx-video-2b-v0.9-Q4_K_M.gguf",
        expected_bytes=1416032768,
        quant="Q4_K_M",
        notes="Ultra-compact GGUF video model (requires ltxv-vae)",
    ),
    "ltxv-vae": ModelSpec(
        id="ltxv-vae",
        category="video",
        name="LTX-Video VAE (BF16)",
        subfolder="vae",
        filename="LTX-Video-VAE-BF16.safetensors",
        url="https://huggingface.co/city96/LTX-Video-gguf/resolve/main/LTX-Video-VAE-BF16.safetensors",
        expected_bytes=838411946,
        quant="BF16",
        notes="VAE for LTX-Video GGUF models",
    ),
    "ltx2-19b-q3": ModelSpec(
        id="ltx2-19b-q3",
        category="video",
        name="LTX-2 19B Dev (Q3_K_M GGUF)",
        subfolder="diffusion_models",
        filename="ltx-2-19b-dev-Q3_K_M.gguf",
        url="https://huggingface.co/unsloth/LTX-2-GGUF/resolve/main/ltx-2-19b-dev-Q3_K_M.gguf",
        expected_bytes=10117491168,
        quant="Q3_K_M",
        notes="Heavy 19B video model (optional swap-in; 9.42 GiB)",
    ),
}

PROFILES: Dict[str, List[str]] = {
    "core": [
        "qwen3-8b-q4",
        "flux-schnell-q4",
        "flux-clip-l",
        "flux-t5-q4",
        "flux-vae",
        "ltxv-2b-fp8",
    ],
    "core-gguf-video": [
        "qwen3-8b-q4",
        "flux-schnell-q4",
        "flux-clip-l",
        "flux-t5-q4",
        "flux-vae",
        "ltxv-2b-gguf",
        "ltxv-vae",
    ],
    "llm-only": ["qwen3-8b-q4"],
    "mobile": ["qwen3-4b-q4", "qwen3-1.7b-q4"],
    "vision": ["qwen3-vl-4b-q4", "qwen3-vl-4b-mmproj"],
    "edit": ["flux-kontext-dev-q4"],
    "image-only": ["flux-schnell-q4", "flux-clip-l", "flux-t5-q4", "flux-vae"],
    "video-only": ["ltxv-2b-fp8", "flux-t5-q4"],
}


def fmt_gib(num_bytes: int) -> str:
    return f"{num_bytes / (1024**3):.2f} GiB"


def print_catalog() -> None:
    usage = shutil.disk_usage(ROOT_DIR)
    print(f"\nPortable AI Stack Root: {ROOT_DIR}")
    print(
        f"Drive Usage: {fmt_gib(usage.used)} used / {fmt_gib(usage.total)} total "
        f"| {fmt_gib(usage.free)} FREE\n"
    )
    print(f"{'ID':<18} {'Cat':<6} {'Quant':<8} {'Size':>10} {'Status':<11} {'Destination'}")
    print("-" * 88)
    for m in CATALOG.values():
        exists = m.dest_path.exists() and m.dest_path.stat().st_size > 0
        status = "INSTALLED" if exists else "missing"
        rel_dest = f"models/{m.subfolder}/{m.filename}"
        print(f"{m.id:<18} {m.category:<6} {m.quant:<8} {m.size_gib:>7.2f}GiB {status:<11} {rel_dest}")

    print("\nProfiles:")
    for pname, ids in PROFILES.items():
        total = sum(CATALOG[i].expected_bytes for i in ids)
        print(f"  --profile {pname:<16} -> {fmt_gib(total)} ({', '.join(ids)})")
    print()


def download_with_resume(spec: ModelSpec) -> None:
    spec.dest_path.parent.mkdir(parents=True, exist_ok=True)
    TEMP_CACHE_DIR.mkdir(parents=True, exist_ok=True)

    if spec.dest_path.exists() and spec.dest_path.stat().st_size >= spec.expected_bytes * 0.99:
        print(f"[SKIP] {spec.id} already installed at {spec.dest_path}")
        return

    part_path = TEMP_CACHE_DIR / f"{spec.filename}.part"
    downloaded = part_path.stat().st_size if part_path.exists() else 0

    headers = {"User-Agent": "PortableAIStack/1.0"}
    if downloaded > 0:
        headers["Range"] = f"bytes={downloaded}-"
        print(f"[RESUME] {spec.id} from {fmt_gib(downloaded)}...")
    else:
        print(f"[START] {spec.id} ({fmt_gib(spec.expected_bytes)}) -> models/{spec.subfolder}/")

    req = urllib.request.Request(spec.url, headers=headers)
    try:
        resp = urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError as e:
        if e.code == 416 and part_path.exists():
            # Already complete in .part
            shutil.move(str(part_path), str(spec.dest_path))
            print(f"[DONE] Moved completed partial file to {spec.dest_path}")
            return
        raise

    status_code = getattr(resp, "status", 200)
    if downloaded > 0 and status_code != 206:
        print("[INFO] Server ignored Range header; restarting from byte 0.")
        downloaded = 0

    total_header = resp.headers.get("Content-Length")
    total_size = (downloaded + int(total_header)) if total_header else spec.expected_bytes

    mode = "ab" if downloaded > 0 else "wb"
    chunk_size = 1024 * 1024  # 1 MiB sequential chunks (USB 2.0 friendly)
    last_print = time.time()

    with resp, open(part_path, mode) as f:
        while True:
            chunk = resp.read(chunk_size)
            if not chunk:
                break
            f.write(chunk)
            downloaded += len(chunk)
            now = time.time()
            if now - last_print >= 2.0 or downloaded >= total_size:
                pct = (downloaded / total_size * 100.0) if total_size else 0.0
                print(
                    f"\r  {spec.filename}: {pct:5.1f}% "
                    f"({downloaded / (1024**2):.1f} / {total_size / (1024**2):.1f} MiB)",
                    end="",
                    flush=True,
                )
                last_print = now

    print()
    shutil.move(str(part_path), str(spec.dest_path))
    print(f"[SAVED] {spec.dest_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Portable AI Stack Model Downloader")
    parser.add_argument("--list", action="store_true", help="List available models and disk budget")
    parser.add_argument("--profile", choices=sorted(PROFILES.keys()), help="Download a preset profile")
    parser.add_argument("--models", nargs="+", choices=sorted(CATALOG.keys()), help="Specific model IDs")
    parser.add_argument("--yes", action="store_true", help="Skip interactive confirmation prompt")
    args = parser.parse_args()

    if args.list or (not args.profile and not args.models):
        print_catalog()
        return 0

    selected_ids: List[str] = []
    if args.profile:
        selected_ids.extend(PROFILES[args.profile])
    if args.models:
        for m_id in args.models:
            if m_id not in selected_ids:
                selected_ids.append(m_id)

    specs = [CATALOG[i] for i in selected_ids]
    needed_bytes = 0
    for s in specs:
        if not (s.dest_path.exists() and s.dest_path.stat().st_size >= s.expected_bytes * 0.99):
            part = TEMP_CACHE_DIR / f"{s.filename}.part"
            already = part.stat().st_size if part.exists() else 0
            needed_bytes += max(0, s.expected_bytes - already)

    free_bytes = shutil.disk_usage(ROOT_DIR).free
    print(f"\nSelected models ({len(specs)}):")
    for s in specs:
        print(f"  - {s.id}: {s.name} ({s.size_gib:.2f} GiB)")
    print(f"Additional download required: {fmt_gib(needed_bytes)}")
    print(f"Drive free space:             {fmt_gib(free_bytes)}")

    if free_bytes - needed_bytes < SAFETY_BUFFER_BYTES:
        print(
            f"\n[ERROR] Insufficient free disk space! Need {fmt_gib(needed_bytes)} + "
            f"{fmt_gib(SAFETY_BUFFER_BYTES)} safety reserve, but only {fmt_gib(free_bytes)} free."
        )
        return 1

    if not args.yes:
        ans = input("\nProceed with download into ./models/? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("Cancelled.")
            return 0

    for s in specs:
        for attempt in range(1, 6):
            try:
                download_with_resume(s)
                break
            except (TimeoutError, urllib.error.URLError, OSError) as exc:
                if attempt == 5:
                    raise
                print(f"\n[RETRY {attempt}/5] Network interruption ({exc}); resuming in 3s...")
                time.sleep(3)

    # Clean up any leftover partial/cache artifacts in ./temp_cache after downloads finish
    for leftover in TEMP_CACHE_DIR.glob("*.part"):
        leftover.unlink(missing_ok=True)

    print("\nAll selected downloads finished.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
