"""A parsed view of the repo's analytics call sites, for scheduled reporting.

surface_drift.py builds one from the working tree and hands it to event_reach.ReachIndex
to map where each webapp event can fire. The pre-merge check is the TypeScript guard in
scripts/analytics-governance/; nothing here gates a merge.
"""

from __future__ import annotations

import posixpath
import subprocess
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import yaml

import amplitude_event_provenance_backfill as prov
import event_reach as er
import guard_refs as gr

REPO_ROOT = Path(__file__).resolve().parents[4]
WEB_REGISTRY = "packages/gp-webapp/helpers/analyticsHelper.ts"
API_REGISTRY = "packages/gp-api/src/vendors/segment/segment.types.ts"
WATCHLIST = "packages/runbooks/scripts/python/monitored_events.yaml"
PRODUCT_MAP = er.PRODUCT_MAP
SCAN_ROOTS = ("packages/gp-webapp/", "packages/gp-api/", "packages/gp-admin/")
SOURCE_SUFFIXES = (".ts", ".tsx", ".js", ".jsx")
# Same exclusions as the provenance walk and the anchor locator, so reach and the
# weekly monitor agree on what a call site is.
_TEST_DIRS = frozenset({"node_modules", ".next", "__tests__", "__mocks__", "tests", "e2e"})
_TEST_SUFFIXES = (".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx", ".test.js", ".test.jsx")
_TEST_PREFIXES = ("test-", "test_")


class SnapshotError(Exception):
    pass


class Tree(Protocol):
    def paths(self) -> set[str]: ...
    def read_many(self, paths: Iterable[str]) -> dict[str, str]: ...


class DictTree:
    def __init__(self, files: Mapping[str, str]):
        self._files = dict(files)

    def paths(self) -> set[str]:
        return set(self._files)

    def read_many(self, paths: Iterable[str]) -> dict[str, str]:
        return {p: self._files[p] for p in paths if p in self._files}


class WorkTree:
    def __init__(self, root: Path):
        self.root = root
        listed = subprocess.run(
            ["git", "-C", str(root), "ls-files", "--cached", "--others", "--exclude-standard"],
            capture_output=True, check=True).stdout.decode()
        self._paths = {p for p in listed.splitlines() if (root / p).is_file()}

    def paths(self) -> set[str]:
        return self._paths

    def read_many(self, paths: Iterable[str]) -> dict[str, str]:
        return {p: (self.root / p).read_text(errors="replace") for p in paths if p in self._paths}


def _in_scope(path: str) -> bool:
    return path.startswith(SCAN_ROOTS) and path.endswith(SOURCE_SUFFIXES)


def _is_test(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return bool(_TEST_DIRS & set(path.split("/"))) or name.endswith(_TEST_SUFFIXES) \
        or name.startswith(_TEST_PREFIXES)


def _scope(path: str) -> str:
    return "api" if path.startswith("packages/gp-api/") else "web"


def resolve(importer: str, spec: str, paths: set[str]) -> str | None:
    root = "/".join(importer.split("/")[:2])
    if spec.startswith("."):
        cands = [posixpath.normpath(posixpath.join(posixpath.dirname(importer), spec))]
    elif spec.startswith("@/"):
        cands = [f"{root}/src/{spec[2:]}", f"{root}/{spec[2:]}"]
    elif spec.startswith("@shared/"):
        cands = [f"packages/gp-webapp/app/shared/{spec[len('@shared/'):]}"]
    else:
        cands = [f"{root}/{spec}", f"{root}/src/{spec}"]
    for c in cands:
        for suffix in ("", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"):
            if c + suffix in paths:
                return c + suffix
    return None


@dataclass
class Snapshot:
    files: dict[str, gr.FileRefs]
    all_paths: set[str]
    registries: dict[str, dict[str, str]]
    watchlist: dict
    route_texts: dict[str, str] = field(default_factory=dict)
    product_map: str = ""
    _by_literal: dict[str, dict[str, int]] = field(default_factory=dict, repr=False)
    _by_key: dict[tuple[str, str], dict[str, int]] = field(default_factory=dict, repr=False)

    def __post_init__(self) -> None:
        lit: dict[str, dict[str, int]] = defaultdict(dict)
        key: dict[tuple[str, str], dict[str, int]] = defaultdict(dict)
        for path, refs in self.files.items():
            for value, n in refs.literals.items():
                lit[value][path] = n
            for k, n in refs.key_paths.items():
                if n:
                    key[(_scope(path), k)][path] = n
        self._by_literal, self._by_key = dict(lit), dict(key)

    def files_for(self, name: str) -> dict[str, int]:
        out: Counter[str] = Counter(self._by_literal.get(name, {}))
        for scope, reg in self.registries.items():
            if name in reg:
                out.update(self._by_key.get((scope, reg[name]), {}))
        return {p: n for p, n in out.items() if n > 0}


def build_snapshot(tree: Tree) -> Snapshot:
    paths = tree.paths()
    scan = sorted(p for p in paths if _in_scope(p) and not _is_test(p)
                  and p not in (WEB_REGISTRY, API_REGISTRY))
    texts = tree.read_many([*scan, WEB_REGISTRY, API_REGISTRY, WATCHLIST, PRODUCT_MAP])
    registries = {}
    for scope, reg in (("web", WEB_REGISTRY), ("api", API_REGISTRY)):
        registries[scope] = prov.parse_events_map(texts.get(reg, ""))
        # Zero events from a registry that exists is the parser failing to read it, and
        # would report every call site as unregistered.
        if reg in texts and not registries[scope]:
            raise SnapshotError(f"{reg} exists but no events parsed from it; refusing to compare")
    watchlist = yaml.safe_load(texts.get(WATCHLIST, "")) or {}
    return Snapshot(
        files={p: gr.extract(texts[p]) for p in scan if p in texts},
        all_paths=paths,
        registries=registries,
        watchlist=watchlist if isinstance(watchlist, dict) else {},
        route_texts={p: texts[p] for p in scan if p in texts and er.route_kind(p)},
        product_map=texts.get(PRODUCT_MAP, ""),
    )
