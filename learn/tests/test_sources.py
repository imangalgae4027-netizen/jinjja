"""사진 자료 불러오기 시험: 한쪽만 있는 자료, 사진 주소, 두 생성기 비교 자료, 생성기 빼기, 큰 사진 거르기."""
import io
import unittest

import numpy as np
from PIL import Image

from jinjja_learn import data


def png(seed: int, size: int = 96) -> bytes:
    rng = np.random.default_rng(seed)
    im = Image.fromarray(rng.integers(0, 255, (size, size, 3), dtype=np.uint8))
    b = io.BytesIO()
    im.save(b, format="PNG")
    return b.getvalue()


class FakeDS:
    def __init__(self, rows, shards=1):
        self.rows = rows
        self.num_shards = shards
        self.features = {}

    def shard(self, num_shards, index):
        return [r for i, r in enumerate(self.rows) if i % num_shards == index]

    def __iter__(self):
        return iter(self.rows)


class Sources(unittest.TestCase):
    def setUp(self):
        self._open = data._open_hf
        self._get = data._get

    def tearDown(self):
        data._open_hf = self._open
        data._get = self._get

    def run_src(self, rows, src, shards=1):
        data._open_hf = lambda s: FakeDS(rows, shards)
        return list(data.iter_hf(src, seed=1, log=lambda *a: None))

    def test_label_const(self):
        rows = [{"image": {"bytes": png(i)}} for i in range(10)]
        out = self.run_src(rows, {"name": "nb", "label_const": 1, "group_name": "nano-banana", "per_class": 6})
        self.assertEqual(len(out), 6)
        self.assertTrue(all(y == 1 and g == "nano-banana" for _, y, g, _ in out))

    def test_only_one_class(self):
        rows = [{"image_data": png(i), "label": i % 2, "model_name": f"m{i % 3}"} for i in range(20)]
        out = self.run_src(rows, {"name": "cf", "image": "image_data", "only": 1, "fake": [1], "real": [0],
                                  "group": "model_name", "per_class": 50})
        self.assertEqual(len(out), 10)
        self.assertTrue(all(y == 1 for _, y, _, _ in out))

    def test_pairs_and_exclude(self):
        rows = [{"image1": {"bytes": png(i)}, "image2": {"bytes": png(100 + i)}, "model1": "imagen-4.0-ultra",
                 "model2": "aurora-20-1-25" if i % 2 else "4o-26-3-25"} for i in range(8)]
        out = self.run_src(rows, {"name": "rp", "label_const": 1, "pairs": [["image1", "model1"], ["image2", "model2"]],
                                  "exclude_groups": ["aurora", "grok"], "per_class": 100})
        groups = [g for _, _, g, _ in out]
        self.assertEqual(groups.count("imagen-4.0-ultra"), 8)
        self.assertEqual(groups.count("4o-26-3-25"), 4)
        self.assertNotIn("aurora-20-1-25", groups)
        keys = [k for *_, k in out]
        self.assertEqual(len(set(keys)), len(keys))
        # 같은 줄의 두 사진은 같은 묶음(학습·확인·시험)이에요
        by_row = {}
        for k in keys:
            by_row.setdefault(k.split("#")[0], set()).add(data.split_of(k))
        self.assertTrue(all(len(v) == 1 for v in by_row.values()))

    def test_urls(self):
        data._get = lambda u, timeout=20.0: png(len(u)) if "/ok" in u else None
        rows = [{"url": f"http://x/{'ok' if i % 3 else 'dead'}{i}.jpg"} for i in range(30)]
        out = self.run_src(rows, {"name": "mg", "url": "url", "label_const": 0, "per_class": 15, "fetch_batch": 7})
        self.assertEqual(len(out), 15)
        self.assertTrue(all(y == 0 for _, y, _, _ in out))

    def test_max_pixels(self):
        rows = [{"url": f"http://x/ok{i}.jpg", "width": 4000 if i % 2 else 800, "height": 3000 if i % 2 else 600} for i in range(10)]
        data._get = lambda u, timeout=20.0: png(len(u))
        out = self.run_src(rows, {"name": "pd", "url": "url", "label_const": 0, "per_class": 100, "width": "width",
                                  "height": "height", "max_pixels": 4_000_000})
        self.assertEqual(len(out), 5)

    def test_same_id(self):
        rows = [{"image": {"bytes": png(i)}, "id": f"p{i // 4}"} for i in range(12)]
        out = self.run_src(rows, {"name": "mj", "label_const": 1, "id": "id", "same_id": True, "per_class": 100})
        keys = [k for *_, k in out]
        self.assertEqual(len(set(keys)), 12)
        splits = {}
        for k in keys:
            splits.setdefault(k.split("#")[0], set()).add(data.split_of(k))
        self.assertTrue(all(len(v) == 1 for v in splits.values()))


class ParquetStream(unittest.TestCase):
    def test_reads_local_parquet_in_small_batches(self):
        import tempfile
        from pathlib import Path

        import pyarrow as pa
        import pyarrow.parquet as pq

        d = Path(tempfile.mkdtemp())
        (d / "data" / "manual").mkdir(parents=True)
        for k in range(3):
            rows = [{"image_data": png(k * 10 + i), "label": 1, "model_name": f"gan{k}", "nsfw_flag": "True" if i == 0 else "False"} for i in range(6)]
            pq.write_table(pa.Table.from_pylist(rows), d / "data" / "manual" / f"part{k}.parquet", row_group_size=6)
        src = {"type": "hf", "name": "cf", "path": "x/y", "local": str(d), "files": "data/manual/*.parquet", "image": "image_data",
               "label": "label", "fake": [1], "real": [0], "only": 1, "group": "model_name", "per_class": 100, "per_shard": 4,
               "drop": {"nsfw_flag": ["True"]}}
        out = list(data.iter_hf(src, seed=0, log=lambda *a: None))
        self.assertEqual(len(out), 12)  # 조각마다 4장(첫 줄은 선정적 표시라 빼요)
        self.assertEqual(sorted({g for _, _, g, _ in out}), ["gan0", "gan1", "gan2"])


if __name__ == "__main__":
    unittest.main()
