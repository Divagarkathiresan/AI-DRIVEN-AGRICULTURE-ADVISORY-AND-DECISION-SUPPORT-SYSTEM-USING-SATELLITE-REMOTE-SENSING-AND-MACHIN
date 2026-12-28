"""Verify, deduplicate and split a directory of raw disease images."""

import argparse
import json
from hashlib import file_digest
from pathlib import Path
import random
import shutil
import sys
import tempfile

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.dataset import IMAGE_EXTENSIONS, PROCESSED_DATA, ROOT


def split_dataset(source, output):
    source, output = source.resolve(), output.resolve()
    if source == output or source in output.parents or output in source.parents:
        raise ValueError("Raw and processed directories must be separate")

    classes = sorted(path for path in source.iterdir() if path.is_dir() and not path.name.startswith("."))
    if not classes:
        raise ValueError(f"No class directories in {source}")

    rng = random.Random(42)
    hashes = {}
    splits = {"train": {}, "val": {}, "test": {}}
    for class_dir in classes:
        images = []
        for path in sorted(class_dir.iterdir()):
            if not path.is_file() or path.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            try:
                with Image.open(path) as image:
                    image.load()
                with path.open("rb") as file:
                    digest = file_digest(file, "sha256").digest()
            except (OSError, ValueError, Image.DecompressionBombError) as error:
                raise ValueError(f"Could not read image: {path}") from error
            previous = hashes.setdefault(digest, path)
            if previous == path:
                images.append(path)
            elif previous.parent != class_dir:
                raise ValueError(f"Identical images have conflicting labels: {previous} and {path}")
        train_end = int(len(images) * 0.70)
        val_end = train_end + int(len(images) * 0.15)
        if not 0 < train_end < val_end < len(images):
            raise ValueError(f"{class_dir.name} needs at least seven unique images for all three splits")
        rng.shuffle(images)
        splits["train"][class_dir.name] = images[:train_end]
        splits["val"][class_dir.name] = images[train_end:val_end]
        splits["test"][class_dir.name] = images[val_end:]

    names = [path.name for path in classes]
    stats = {split: {name: len(paths) for name, paths in groups.items()} for split, groups in splits.items()}
    totals = {split: sum(counts.values()) for split, counts in stats.items()}
    info = {
        "dataset_name": "Crop Disease Detection",
        "num_classes": len(names),
        "class_names": names,
        "class_to_idx": {name: index for index, name in enumerate(names)},
        "split_ratios": {"train": 0.70, "val": 0.15, "test": 0.15},
        "split_stats": stats,
        "total_images": {**totals, "total": sum(totals.values())},
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{output.name}-", dir=output.parent))
    prepared, backup = staging / "prepared", staging / "previous"
    try:
        for split, groups in splits.items():
            for name, paths in groups.items():
                folder = prepared / split / name
                folder.mkdir(parents=True)
                for path in paths:
                    shutil.copy2(path, folder / path.name)
        (prepared / "dataset_info.json").write_text(json.dumps(info, indent=2) + "\n")
        if output.exists():
            if not output.is_dir():
                raise ValueError(f"Output is not a directory: {output}")
            output.rename(backup)
        try:
            prepared.rename(output)
        except BaseException:
            if backup.exists():
                backup.rename(output)
            raise
        if backup.exists():
            shutil.rmtree(backup)
    finally:
        # Preserve the old split if a failed swap could not restore it.
        if not backup.exists():
            shutil.rmtree(staging)
    return info


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT / "data" / "raw")
    parser.add_argument("--output", type=Path, default=PROCESSED_DATA)
    args = parser.parse_args()
    info = split_dataset(args.input, args.output)
    for split, count in info["total_images"].items():
        print(f"{split}: {count}")
