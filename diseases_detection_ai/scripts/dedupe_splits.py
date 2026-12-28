"""Find exact image duplicates across existing train, val and test splits."""

import argparse
from collections import defaultdict
from hashlib import file_digest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.dataset import IMAGE_EXTENSIONS, PROCESSED_DATA


def duplicates(data_dir):
    groups = defaultdict(list)
    for split in ("test", "val", "train"):
        folder = data_dir / split
        if not folder.is_dir():
            raise ValueError(f"Missing split directory: {folder}")
        for path in sorted(folder.glob("*/*")):
            if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS:
                with path.open("rb") as file:
                    groups[file_digest(file, "sha256").digest()].append((split, path))
    for copies in groups.values():
        if len({split for split, _ in copies}) > 1:
            yield [path for _, path in copies]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=PROCESSED_DATA)
    parser.add_argument("--remove", action="store_true", help="Delete the other copies after scanning all splits")
    args = parser.parse_args()

    groups = list(duplicates(args.data_dir))
    for keep, *copies in groups:
        print(f"Keep {keep}")
        for copy in copies:
            print(f"  {'Removing' if args.remove else 'Duplicate'} {copy}")
            if args.remove:
                copy.unlink()
    print(f"Found {len(groups)} exact duplicate groups across splits")
