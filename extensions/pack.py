#!/usr/bin/env python3
"""Build an offline text package; no npm or C++ build is involved."""
import argparse
import importlib.util
import json
from pathlib import Path

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--native", type=Path, help="Pi-built native detector library")
    args = parser.parse_args()
    specification = importlib.util.spec_from_file_location("extension_host", Path(__file__).with_name("host.py"))
    host = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(host)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(host.source_package(Path(__file__).with_name("pigts"), args.native),
                                     separators=(",", ":")), encoding="utf-8")
