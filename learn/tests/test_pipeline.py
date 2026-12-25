"""학습 파이프라인 시험 (진짜 AI 모델 대신 작은 시험용 백본과 합성 사진으로 끝까지 돌려 봐요).
실행: cd learn && python -m unittest discover -s tests -v
결과로 tests/golden/ 파일을 만들어요. 앱 테스트(app/__tests__/learn.test.ts)가 이 파일로
'사진 다듬기'와 '판정 확률'이 파이썬과 똑같은지 확인해요.
"""
from __future__ import annotations

import base64
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

from jinjja_learn import backbones, check, cli, contrib, pack, train  # noqa: E402
from jinjja_learn.prep import js_round, prep, square_in, test_pattern  # noqa: E402
from tiny_backbone import build, synth_images  # noqa: E402

GOLD = HERE / "golden"
MEAN, STD = [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]


class Prep(unittest.TestCase):
    def test_rounding_and_square(self):
        self.assertEqual(js_round(2.5), 3)
        self.assertEqual(js_round(0.49999), 0)
        self.assertEqual(square_in(300, 500), (0, 100, 300))
        self.assertEqual(square_in(1000, 600, {"x": 0.45, "y": 0, "w": 0.55, "h": 0.55}), (450 + (550 - 330) // 2, 0, 330))

    def test_constant_image(self):
        x = prep(np.full((4, 4, 3), 255, np.uint8), 2, [0.5] * 3, [0.5] * 3)
        self.assertEqual(x.shape, (3, 2, 2))
        self.assertTrue(np.allclose(x, 1.0))

    def test_golden_for_app(self):
        cases = []
        rng = np.random.default_rng(123)
        for W, H, size, rect in [(301, 517, 224, None), (1000, 600, 224, {"x": 0.45, "y": 0, "w": 0.55, "h": 0.55}), (50, 40, 32, None), (20, 30, 32, None)]:
            x = prep(test_pattern(W, H), size, MEAN, STD, rect).ravel().astype(np.float64)
            idx = sorted(int(i) for i in rng.choice(len(x), 64, replace=False))
            cases.append({"W": W, "H": H, "size": size, "rect": rect, "mean": MEAN, "std": STD, "len": len(x),
                          "sum": float(x.sum()), "sq": float((x * x).sum()), "idx": idx, "vals": [float(x[i]) for i in idx]})
        GOLD.mkdir(exist_ok=True)
        (GOLD / "prep.json").write_text(json.dumps({"cases": cases}))
        self.assertEqual(cases[0]["len"], 3 * 224 * 224)


class Math(unittest.TestCase):
    def test_logreg_separates(self):
        rng = np.random.default_rng(0)
        X = rng.normal(0, 1, (400, 8))
        y = (X[:, 0] + 0.3 * rng.normal(0, 1, 400) > 0).astype(float)
        th = train.fit_logreg(X, y, np.ones(400), 1e-3)
        p = train.sigmoid(X @ th[:-1] + th[-1])
        self.assertGreater(train.auc(y, p), 0.95)

    def test_auc_ties_and_ece(self):
        self.assertAlmostEqual(train.auc(np.array([1, 0]), np.array([0.5, 0.5])), 0.5)
        self.assertAlmostEqual(train.auc(np.array([1, 1, 0, 0]), np.array([0.9, 0.8, 0.1, 0.2])), 1.0)
        self.assertLess(train.ece(np.array([1, 0] * 50), np.array([0.5] * 100)), 1e-9)

    def test_temperature_and_thresholds(self):
        rng = np.random.default_rng(1)
        y = (rng.random(2000) < 0.5).astype(float)
        z = (y * 2 - 1) * 2 + rng.normal(0, 1, 2000)
        T = train.fit_temperature(z * 12, y)  # 참 로그 승산은 4z라서, 12z처럼 지나치게 확신하면 T가 3 가까이 돼요
        self.assertGreater(T, 2)
        thr = train.thresholds(rng.random(1000) * 0.6)
        self.assertTrue(0.5 <= thr["sus"] < thr["ai"] <= 0.99)

    def test_gate(self):
        old = {"auc": 0.9, "fpr_ai": 0.02, "tpr_ai": 0.5}
        self.assertTrue(train.gate(None, old, 0)[0])
        self.assertFalse(train.gate(old, {**old, "auc": 0.89}, 100)[0])
        self.assertFalse(train.gate(old, {**old, "fpr_ai": 0.05}, 100)[0])
        self.assertFalse(train.gate(old, {**old, "tpr_ai": 0.4}, 100)[0])
        self.assertFalse(train.gate(old, dict(old), 3)[0])
        self.assertTrue(train.gate(old, dict(old), 30)[0])
        self.assertTrue(train.gate(old, {**old, "auc": 0.92}, 0)[0])
        # 모델이 크게 작아지면 점수가 그대로여도 내보내요. 나빠지면 그래도 안 내보내요.
        self.assertTrue(train.gate(old, dict(old), 0, smaller="350MB → 98MB")[0])
        self.assertFalse(train.gate(old, {**old, "auc": 0.89}, 0, smaller="350MB → 98MB")[0])

    def test_shrink_keeps_model_close_to_original(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            spec = build(tmp / "tiny.fp32.onnx")
            probes = backbones.probe_images(spec["size"], MEAN, STD)
            self.assertGreaterEqual(len(probes), 6)
            path, agree, how = backbones.shrink(tmp / "tiny.fp32.onnx", "tiny", probes, tmp, log=lambda *a: None)
            self.assertIn(how, ("int8w", "int8", "fp32"))
            self.assertTrue(Path(path).exists())
            if how != "fp32":  # 고른 모델은 원래 모델과 거의 같아야 해요
                a, b = backbones._embed(tmp / "tiny.fp32.onnx", probes), backbones._embed(path, probes)
                self.assertGreaterEqual(float(np.min(np.sum(a * b, axis=1))), 0.98)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class Contrib(unittest.TestCase):
    def test_parse_and_balance(self):
        dim = 16
        q = (np.arange(dim) - 8).astype(np.int8)
        row = lambda i, **k: {"id": i, "install": "a", "model": "m@1", "src": "user", "y": 1, "q": base64.b64encode(q.tobytes()).decode(), "s": 0.01, **k}
        rows = [row(1), row(2), row(3, model="other"), row(4, src="hack"), row(5, q=base64.b64encode(q[:4].tobytes()).decode()), row(6, install="b", y=0)]
        X, y, w, keys = contrib.parse_rows(rows, dim, "m@1")
        self.assertEqual(len(X), 2)  # 같은 기기·같은 값 중복, 다른 모델, 이상한 출처, 길이 틀림을 빼요
        self.assertTrue(np.allclose(np.linalg.norm(X, axis=1), 1))
        self.assertEqual(sorted(y.tolist()), [0, 1])
        yy = np.array([1] * 100 + [0] * 5)
        keep = contrib.balance_cap(yy)
        self.assertEqual(int((yy[keep] == 1).sum()), 20)
        self.assertEqual(int((yy[keep] == 0).sum()), 5)

    def test_fetches_everything_each_week_and_keeps_nothing_old(self):
        # 기여 자료는 매주 서버에서 처음부터 다시 받아요. 서버가 지운 자료는 다음 학습에서 빠져요.
        dim = 16
        tmp = Path(tempfile.mkdtemp())
        bb = tmp / "backbone.json"
        bb.write_text(json.dumps({"id": "m@1", "path": "x", "sha256": "0" * 64, "bytes": 1, "input": "pixel_values", "output": "embeds",
                                  "size": 224, "mean": MEAN, "std": STD, "dim": dim}))
        store = tmp / "work" / "contrib.npz"

        def row(i, y):
            q = (np.arange(dim) * (i + 1) % 17 - 8).astype(np.int8)
            return {"id": i, "install": f"in{i}", "model": "m@1", "src": "user", "y": y, "q": base64.b64encode(q.tobytes()).decode(), "s": 0.01}

        server = [row(1, 1), row(2, 0), row(3, 1)]
        calls = []
        real = contrib.fetch
        contrib.fetch = lambda url, token, since=0, **k: (calls.append(since), list(server))[1]
        try:
            args = ["contrib", "--url", "https://x", "--token", "t", "--backbone", str(bb), "--store", str(store)]
            cli.main(args)
            st = json.loads(store.with_suffix(".state.json").read_text())
            self.assertEqual((st["since"], st["new_since_publish"]), (3, 3))
            server[:] = [row(3, 1), row(4, 0)]  # 1, 2번은 180일이 지나 서버에서 지워졌어요
            cli.main(args)
            st = json.loads(store.with_suffix(".state.json").read_text())
            self.assertEqual((st["since"], st["new_since_publish"]), (4, 4))
            z = np.load(store, allow_pickle=False)
            self.assertEqual(sorted(z["key"].tolist()), ["contrib:3", "contrib:4"])
            self.assertEqual(calls, [0, 0])
        finally:
            contrib.fetch = real
            shutil.rmtree(tmp, ignore_errors=True)


class EndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.spec = build(cls.tmp / "bb" / "tiny.onnx")
        synth_images(cls.tmp / "data" / "mine", n=80)
        (cls.tmp / "sources.json").write_text(json.dumps([{"type": "folder", "name": "mine", "path": str(cls.tmp / "data" / "mine")}]))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_full_pipeline(self):
        t = self.tmp
        bb = str(t / "bb" / "tiny.json")
        cli.main(["embed", "--backbone", bb, "--sources", str(t / "sources.json"), "--out", str(t / "emb.npz"), "--augment", "0.3"])
        z = np.load(t / "emb.npz")
        self.assertEqual(z["X"].shape, (320, 64))
        self.assertTrue(np.allclose(np.linalg.norm(z["X"], axis=1), 1, atol=1e-5))
        self.assertEqual(set(z["split"].tolist()), {"train", "val", "test"})

        cli.main(["train", "--embeds", str(t / "emb.npz"), "--backbone", bb, "--out", str(t / "heads" / "tiny"), "--version", "2026.12.22.0000"])
        rep = json.loads((t / "heads" / "tiny" / "report.json").read_text())
        self.assertGreater(rep["metrics"]["auc"], 0.9)
        self.assertLess(rep["thr"]["sus"], rep["thr"]["ai"])
        head = json.loads((t / "heads" / "tiny" / "head.json").read_text())
        self.assertEqual(head["format"], 1)
        self.assertEqual(head["dim"], 64)
        self.assertLessEqual(head["anchors"]["n"], 200)
        self.assertEqual(len(base64.b64decode(head["anchors"]["q"])), head["anchors"]["n"] * 64)

        cli.main(["select", "--heads", str(t / "heads"), "--out", str(t / "sel.json")])
        cli.main(["publish", "--selected", str(t / "sel.json"), "--repo", "me/jinjja", "--out", str(t / "dist1")])
        d1 = json.loads((t / "dist1" / "decision.json").read_text())
        self.assertTrue(d1["publish"])
        self.assertTrue(d1["backbone_changed"])
        man = json.loads((t / "dist1" / "manifest.json").read_text())
        self.assertEqual(man["head"]["url"], "https://github.com/me/jinjja/releases/download/model-2026.12.22.0000/head.json")
        self.assertTrue(man["backbone"]["url"].startswith("https://github.com/me/jinjja/releases/download/backbone-tiny-"))
        self.assertEqual(man["head"]["sha256"], backbones.sha256(t / "dist1" / "head.json"))
        # 휴대폰 자체 점검 자료: 무늬 1의 요약값(길이 1)이 백본 사양과 함께 들어가요.
        chk = man["backbone"]["check"]
        self.assertTrue(check.valid(chk, 64))
        self.assertAlmostEqual(float(np.linalg.norm(chk["embed"])), 1.0, places=4)
        import onnxruntime as ort
        s = ort.InferenceSession(self.spec["path"], providers=["CPUExecutionProvider"])
        x = check.normalize(check.pattern(self.spec["size"]), self.spec["mean"], self.spec["std"])[None]
        ref = s.run(None, {self.spec["input"]: x})[0][0]
        ref = ref / np.linalg.norm(ref)
        self.assertGreater(float(np.dot(ref, chk["embed"])), 0.9999)

        # 같은 모델을 다시 내려고 하면: 새 자료가 없으면 안 내보내고, 기여 자료가 쌓이면 내보내요.
        cli.main(["publish", "--selected", str(t / "sel.json"), "--repo", "me/jinjja", "--out", str(t / "dist2"), "--current", str(t / "dist1"), "--embeds", str(t / "emb.npz"), "--new-items", "0"])
        self.assertFalse(json.loads((t / "dist2" / "decision.json").read_text())["publish"])
        cli.main(["publish", "--selected", str(t / "sel.json"), "--repo", "me/jinjja", "--out", str(t / "dist3"), "--current", str(t / "dist1"), "--embeds", str(t / "emb.npz"), "--new-items", "40"])
        d3 = json.loads((t / "dist3" / "decision.json").read_text())
        self.assertTrue(d3["publish"])
        self.assertFalse(d3["backbone_changed"])
        man3 = json.loads((t / "dist3" / "manifest.json").read_text())
        self.assertEqual(man3["backbone"]["url"], man["backbone"]["url"])  # 백본이 같으면 예전 주소를 그대로
        self.assertEqual(man3["backbone"]["check"], chk)  # 백본이 같으면 점검 자료도 그대로

        # 점검 자료가 없는 예전 안내서: 백본 파일을 주면 점검 자료를 더해서, 점수가 그대로여도 내보내요.
        old = t / "old"
        old.mkdir()
        m0 = json.loads((t / "dist1" / "manifest.json").read_text())
        del m0["backbone"]["check"]
        (old / "manifest.json").write_text(json.dumps(m0))
        shutil.copy(t / "dist1" / "head.json", old / "head.json")
        sel_nopath = json.loads((t / "sel.json").read_text())
        rep_sel = json.loads((Path(sel_nopath["dir"]) / "report.json").read_text())
        rep_sel["backbone"]["path"] = str(t / "nowhere.onnx")  # 매주 학습처럼 백본 파일이 없을 때
        alt = t / "heads_alt" / "tiny"
        shutil.copytree(Path(sel_nopath["dir"]), alt)
        (alt / "report.json").write_text(json.dumps(rep_sel))
        (t / "sel_alt.json").write_text(json.dumps({"dir": str(alt)}))
        cli.main(["publish", "--selected", str(t / "sel_alt.json"), "--repo", "me/jinjja", "--out", str(t / "dist4"), "--current", str(old), "--embeds", str(t / "emb.npz"), "--new-items", "0"])
        self.assertFalse(json.loads((t / "dist4" / "decision.json").read_text())["publish"])  # 백본 파일이 없으면 만들 수 없어요
        bad = t / "broken.onnx"
        bad.write_bytes(b"not a model")
        cli.main(["publish", "--selected", str(t / "sel_alt.json"), "--repo", "me/jinjja", "--out", str(t / "dist5"), "--current", str(old), "--embeds", str(t / "emb.npz"), "--new-items", "0", "--backbone-onnx", str(bad)])
        self.assertFalse(json.loads((t / "dist5" / "decision.json").read_text())["publish"])  # 확인값이 다른 파일은 안 써요
        cli.main(["publish", "--selected", str(t / "sel_alt.json"), "--repo", "me/jinjja", "--out", str(t / "dist6"), "--current", str(old), "--embeds", str(t / "emb.npz"), "--new-items", "0", "--backbone-onnx", self.spec["path"]])
        d6 = json.loads((t / "dist6" / "decision.json").read_text())
        self.assertTrue(d6["publish"], d6["reason"])
        self.assertIn("점검", d6["reason"])
        self.assertEqual(json.loads((t / "dist6" / "manifest.json").read_text())["backbone"]["check"]["embed"], chk["embed"])

        # 매달 새로 학습할 때: 배포된 백본으로 사양을 다시 만들고, 자료를 한 번 받아 백본 두 개로 동시에 요약해요.
        cli.main(["spec", "--manifest", str(t / "dist1" / "manifest.json"), "--onnx", self.spec["path"], "--out", str(t / "re" / "tiny.json")])
        re_spec = json.loads((t / "re" / "tiny.json").read_text())
        self.assertEqual(re_spec["id"], self.spec["id"])
        self.assertEqual(re_spec["file"], self.spec["file"])
        build(t / "bb2" / "small.onnx", dim=32)
        two = f"{t / 're' / 'tiny.json'},{t / 'bb2' / 'small.json'}"
        cli.main(["embed", "--backbone", two, "--sources", str(t / "sources.json"), "--out", str(t / "multi"), "--augment", "0"])
        self.assertEqual(np.load(t / "multi" / "tiny.npz")["X"].shape, (320, 64))
        self.assertEqual(np.load(t / "multi" / "tiny.npz")["key"].tolist(), np.load(t / "multi" / "small.npz")["key"].tolist())

        # 기여 자료를 섞어 학습: 기여 자료는 학습에만 쓰고 기준 예시에는 넣지 않아요.
        X = z["X"]
        rng = np.random.default_rng(5)
        sel = rng.choice(len(X), 30, replace=False)
        np.savez_compressed(t / "contrib.npz", X=X[sel], y=z["y"][sel].astype(float), w=np.full(30, 0.6), key=np.asarray([f"c{i}" for i in range(30)]))
        cli.main(["train", "--embeds", str(t / "emb.npz"), "--backbone", bb, "--contrib", str(t / "contrib.npz"), "--out", str(t / "heads2"), "--version", "2026.12.29.0000"])
        rep2 = json.loads((t / "heads2" / "report.json").read_text())
        self.assertEqual(rep2["n_contrib"], 30)
        self.assertEqual(rep2["metrics"]["n_test"], rep["metrics"]["n_test"])  # 시험 자료는 그대로

        # 앱 테스트용 파일
        GOLD.mkdir(exist_ok=True)
        shutil.copy(t / "heads" / "tiny" / "head.json", GOLD / "head.json")
        shutil.copy(t / "dist1" / "manifest.json", GOLD / "manifest.json")
        h = pack.read_head(GOLD / "head.json")
        w32 = np.frombuffer(base64.b64decode(head["w"]), "<f4").astype(np.float64)
        cases = []
        for e in X[:6]:
            e64 = e.astype(np.float64)
            e32 = (e64 / np.linalg.norm(e64)).astype(np.float32).astype(np.float64)
            p = float(train.sigmoid(np.array([(w32 @ e32 + h["b"]) / h["T"]]))[0])
            cases.append({"e": [float(v) for v in e], "p": p})
        (GOLD / "head_cases.json").write_text(json.dumps(cases))


class CheckPattern(unittest.TestCase):
    def test_same_as_app(self):
        p = check.pattern(4)  # Detector.testPattern(4)과 같아야 해요
        self.assertEqual(p.shape, (3, 4, 4))
        self.assertEqual(int(p[0, 0, 0]), 0)
        self.assertEqual(int(p[0, 0, 1]), 7)
        self.assertEqual(int(p[0, 1, 0]), 13)
        self.assertEqual(int(p[1, 0, 0]), 29)
        self.assertEqual(int(check.pattern(64)[2, 63, 63]), (63 * 7 + 63 * 13 + 2 * 29) % 256)
        x = check.normalize(np.full((3, 2, 2), 255, np.uint8), [0.5] * 3, [0.5] * 3)
        self.assertTrue(np.allclose(x, 1.0))


class ThresholdTest(unittest.TestCase):
    """'답한 것'이 양쪽 모두 90% 이상 맞도록 기준을 정하는지"""

    def test_precision_both_sides(self):
        import numpy as np
        from jinjja_learn import train
        rng = np.random.default_rng(3)
        p = np.concatenate([rng.beta(2, 5, 3000), rng.beta(5, 2, 3000)])
        y = np.concatenate([np.zeros(3000), np.ones(3000)])
        thr = train.thresholds(p, y)
        self.assertIn("low", thr)
        self.assertLess(thr["low"], thr["sus"])
        self.assertLess(thr["sus"], thr["ai"])
        real, ai = p[y == 0], p[y == 1]
        tnr, fnr = (real < thr["low"]).mean(), (ai < thr["low"]).mean()
        tpr, fpr = (ai >= thr["sus"]).mean(), (real >= thr["sus"]).mean()
        self.assertGreaterEqual(tnr / (tnr + fnr), 0.89)
        self.assertGreaterEqual(tpr / (tpr + fpr), 0.89)
        m = train.decisive(y, p, thr)
        self.assertGreaterEqual(m["decisive_acc"], 0.89)
        self.assertGreater(m["coverage"], 0.3)

    def test_old_call_still_works(self):
        import numpy as np
        from jinjja_learn import train
        thr = train.thresholds(np.linspace(0, 0.8, 200))
        self.assertEqual(set(thr), {"sus", "ai"})


if __name__ == "__main__":
    unittest.main()


try:
    import datasets as _hf_datasets  # noqa: F401
    HAVE_DATASETS = True
except ImportError:
    HAVE_DATASETS = False


@unittest.skipUnless(HAVE_DATASETS, "datasets 라이브러리가 없어서 건너뛰어요(GitHub Actions에서는 돌아요)")
class HFReader(unittest.TestCase):
    """공개 데이터셋 읽기: 큰 섞기 버퍼 없이 여러 조각에서 고루 가져오고, 망가진 사진은 건너뛰어요."""

    def test_reads_across_shards_skips_broken_and_shrinks_big(self):
        import io

        from datasets import Dataset, Features, Image, Value
        from PIL import Image as PILImage

        from jinjja_learn import data

        tmp = Path(tempfile.mkdtemp())
        try:
            (tmp / "core").mkdir()
            feats = Features({"image": Image(), "label": Value("string"), "model": Value("string"), "image_sha256": Value("string")})
            rng = np.random.default_rng(0)
            k = 0
            for f in range(4):
                rows = {"image": [], "label": [], "model": [], "image_sha256": []}
                for i in range(16):
                    w, h = (3000, 2400) if k == 5 else (160, 120)
                    buf = io.BytesIO()
                    PILImage.fromarray((rng.random((h, w, 3)) * 255).astype(np.uint8)).save(buf, format="JPEG", quality=70)
                    rows["image"].append({"bytes": b"broken" if k == 3 else buf.getvalue(), "path": None})
                    rows["label"].append("fake" if i % 2 else "real")
                    rows["model"].append(f"shard{f}")
                    rows["image_sha256"].append(f"sha{k}")
                    k += 1
                Dataset.from_dict(rows, features=feats).to_parquet(str(tmp / "core" / f"train-{f:05d}-of-00004.parquet"))
            (tmp / "README.md").write_text("---\nconfigs:\n- config_name: core\n  data_files:\n  - split: train\n    path: core/train-*\n---\n")
            src = {"type": "hf", "name": "t", "path": str(tmp), "config": "core", "split": "train", "image": "image", "label": "label",
                   "fake": ["fake"], "real": ["real"], "group": "model", "id": "image_sha256", "per_class": 12, "per_shard": 4}
            out = list(data.iter_hf(src, seed=0, log=lambda *a: None))
            ys = [y for _, y, _, _ in out]
            self.assertEqual((ys.count(0), ys.count(1)), (12, 12))
            per_shard = {}
            for _, y, g, _ in out:
                per_shard[(g, y)] = per_shard.get((g, y), 0) + 1
            self.assertTrue(all(n <= 4 for n in per_shard.values()), per_shard)  # 한 조각에서 클래스마다 4장까지만
            self.assertGreaterEqual(len({g for g, _ in per_shard}), 3)  # 여러 조각에서 고루
            self.assertNotIn("t:sha3", [key for *_, key in out])  # 망가진 사진은 건너뛰어요
            self.assertLessEqual(max(max(r.shape[:2]) for r, *_ in out), data.MAX_SIDE)  # 큰 사진은 줄여요
            self.assertEqual(len({key for *_, key in out}), len(out))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


def _mp4(rng, seconds: float = 2.0, w: int = 160, h: int = 120, gop: int = 12, fps: int = 24) -> bytes:
    """시험용 짧은 영상(mpeg4). 키프레임이 gop장마다 있어요."""
    import io

    import av

    buf = io.BytesIO()
    c = av.open(buf, mode="w", format="mp4")
    st = c.add_stream("mpeg4", rate=fps)
    st.codec_context.width, st.codec_context.height, st.codec_context.pix_fmt = w, h, "yuv420p"
    st.codec_context.gop_size = gop
    base = (rng.random((h, w, 3)) * 255).astype(np.uint8)
    for i in range(int(seconds * fps)):
        img = np.roll(base, i * 2, axis=1)
        for p in st.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
            c.mux(p)
    for p in st.encode():
        c.mux(p)
    c.close()
    return buf.getvalue()


class VideoReader(unittest.TestCase):
    """영상 데이터셋 읽기: 폴더(생성기)마다 정한 개수만, 영상마다 장면 1~2장, 맨 앞 장면은 되도록 빼고, 망가진 영상은 건너뛰어요."""

    def test_reads_groups_caps_holdout_and_splits_by_clip(self):
        import pyarrow as pa
        import pyarrow.parquet as pq

        from jinjja_learn import data

        tmp = Path(tempfile.mkdtemp())
        try:
            rng = np.random.default_rng(1)
            for g, label, n in (("gen-x-ai", "ai", 6), ("cam-human", "human", 6), ("hold-ai", "ai", 3)):
                (tmp / g).mkdir()
                rows = {"id": [], "label": [], "video": []}
                for i in range(n):
                    rows["id"].append(f"{g}-{i}")
                    rows["label"].append(label)
                    rows["video"].append(b"not a video" if (g == "gen-x-ai" and i == 2) else _mp4(rng, gop=12 if i % 2 else 1000))
                pq.write_table(pa.table(rows), str(tmp / g / f"{g}-0000.parquet"))
            src = {"type": "video_parquet", "name": "t", "local": str(tmp), "frames": 2,
                   "groups": {"gen-x-ai": 4, "cam-human": 5}, "holdout": {"hold-ai": 3}}
            out = list(data.iter_video_parquet(src, seed=0, log=lambda *a: None))
            clips = {}
            for rgb, y, g, k, *_ in out:
                self.assertIn("#", k)
                clips.setdefault(k.split("#")[0], []).append((y, g))
                self.assertEqual(rgb.ndim, 3)
            # 정한 개수만큼, 망가진 영상은 빼고
            by_group = {}
            for c, v in clips.items():
                by_group[v[0][1]] = by_group.get(v[0][1], 0) + 1
                self.assertLessEqual(len(v), 2)
                self.assertEqual(len({x[0] for x in v}), 1)
            self.assertEqual(by_group, {"v:gen-x-ai": 4, "v:cam-human": 5, "holdout:v:hold-ai": 3})
            self.assertNotIn("t:gen-x-ai-2", clips)
            self.assertEqual({v[0][0] for c, v in clips.items() if "human" in c}, {0})
            # 같은 영상의 장면은 같은 묶음
            for c in clips:
                self.assertEqual(len({data.split_of(f"{c}#0"), data.split_of(f"{c}#1")}), 1)
            # 키프레임이 맨 앞뿐인 영상(gop 1000)도 가운데 장면 하나는 나와요
            self.assertTrue(any(len(v) == 1 for v in clips.values()))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_screen_like_sizes(self):
        from jinjja_learn import data

        rng = np.random.default_rng(0)
        tall = (rng.random((1920, 1080, 3)) * 255).astype(np.uint8)
        wide = (rng.random((720, 1280, 3)) * 255).astype(np.uint8)
        a = data.screen_like(tall, rng, train=True)
        self.assertEqual(a.shape[1], 720)
        b = data.screen_like(wide, rng, train=True)
        self.assertTrue(405 <= b.shape[1] <= 720)
        # 확인·시험 자료도 같은 분포(화면 흉내)이고, 자료 이름마다 정해진 무작위라 늘 같은 결과예요
        c1 = data.screen_like(wide, data.key_rng("t:clip-1#0"), train=False)
        c2 = data.screen_like(wide, data.key_rng("t:clip-1#0"), train=False)
        self.assertTrue(405 <= c1.shape[1] <= 720)
        self.assertTrue(np.array_equal(c1, c2))

    def test_breakdown_photo_video_holdout(self):
        rng = np.random.default_rng(0)
        n = 400
        X = rng.normal(0, 1, (n, 4))
        y = (rng.random(n) < 0.5).astype(float)
        X[:, 0] += (y * 2 - 1) * 1.5
        split = np.asarray(["test"] * n)
        groups, keys = [], []
        for i in range(n):
            if i < 150:
                groups.append("img"); keys.append(f"p:{i}")
            elif i < 370:
                groups.append("v:gen" if y[i] else "v:cam"); keys.append(f"v:{i // 2}#{i % 2}")
            else:
                y[i] = 1; X[i, 0] = 2.0
                groups.append("holdout:v:new"); keys.append(f"h:{i // 2}#{i % 2}")
        for i in range(151, 370, 2):  # 같은 영상의 두 장면은 정답이 같아요
            y[i] = y[i - 1]
            groups[i] = groups[i - 1]
        thr = {"sus": 0.6, "ai": 0.85, "low": 0.3}
        out = train.breakdown(X, y, split, groups, keys, np.asarray([1.0, 0, 0, 0]), 0.0, 1.0, thr)
        self.assertIn("photo", out)
        self.assertIn("video_frame", out)
        self.assertIn("video", out)
        self.assertLess(out["video"]["n_test"], out["video_frame"]["n_test"])  # 영상은 장면을 모아서 하나
        self.assertEqual(set(out["holdout"]), {"v:new"})
        self.assertEqual(out["holdout"]["v:new"]["label"], "ai")


class GateParts(unittest.TestCase):
    def test_photo_must_not_drop_when_video_improves(self):
        old = {"auc": 0.90, "fpr_ai": 0.01, "tpr_ai": 0.5}
        new = {"auc": 0.93, "fpr_ai": 0.01, "tpr_ai": 0.6}
        ok, why = train.gate(old, new, 0, old_parts={"photo": {"auc": 0.95}, "video": {"auc": 0.80}},
                             new_parts={"photo": {"auc": 0.93}, "video": {"auc": 0.92}})
        self.assertFalse(ok)
        self.assertIn("사진", why)
        ok, _ = train.gate(old, new, 0, old_parts={"photo": {"auc": 0.95}, "video": {"auc": 0.80}},
                           new_parts={"photo": {"auc": 0.945}, "video": {"auc": 0.92}})
        self.assertTrue(ok)
        ok, _ = train.gate(old, new, 0)  # 나눈 점수가 없으면 예전처럼
        self.assertTrue(ok)


class Accel(unittest.TestCase):
    """빠른 계산(가중치 8비트 그대로, 계산만 정수): 결과가 원래와 거의 같고, 사양에 원래 백본을 적어 둬요."""

    def test_accel_spec(self):
        import types

        tmp = Path(tempfile.mkdtemp())
        try:
            spec = build(tmp / "tiny.fp32.onnx")
            probes = backbones.probe_images(spec["size"], MEAN, STD)
            q = tmp / "tiny.int8w.onnx"
            backbones._q_weights8(tmp / "tiny.fp32.onnx", q)
            s8 = {**spec, "name": "tiny", "path": str(q), "file": q.name, "sha256": backbones.sha256(q), "bytes": q.stat().st_size,
                  "id": f"tiny@{backbones.sha256(q)[:8]}", "check": {"x": 1}}
            (tmp / "s8.json").write_text(json.dumps(s8))
            cli.cmd_accel(types.SimpleNamespace(spec=str(tmp / "s8.json"), out=str(tmp / "s4.json"), dir=str(tmp), min_cos=0.98, mean_cos=0.995))
            s4 = json.loads((tmp / "s4.json").read_text())
            import onnx
            nodes = [n for n in onnx.load(s8["path"]).graph.node if n.op_type == "MatMulNBits"]
            if not nodes:  # 시험용 백본에 줄일 계산층이 없으면 그대로예요
                self.assertEqual(s4["id"], s8["id"])
                return
            self.assertEqual(s4["compatible_with"], s8["id"])
            self.assertNotEqual(s4["sha256"], s8["sha256"])
            self.assertNotIn("check", s4)
            self.assertTrue(s4["file"].endswith(".acc4.onnx"))
            acc = [a.i for n in onnx.load(s4["path"]).graph.node if n.op_type == "MatMulNBits" for a in n.attribute if a.name == "accuracy_level"]
            self.assertTrue(acc and all(v == 4 for v in acc))
            a, b = backbones._embed(s8["path"], probes), backbones._embed(s4["path"], probes)
            self.assertGreaterEqual(float(np.min(np.sum(a * b, axis=1))), 0.98)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class VideoThresholds(unittest.TestCase):
    def test_clip_thresholds_are_found_and_used(self):
        rng = np.random.default_rng(3)
        n_clip = 300
        p, y, g, k = [], [], [], []
        for c in range(n_clip):
            lab = c % 2
            mu = 0.8 if lab else -0.8
            for f in range(3):  # 장면마다 흔들리지만 영상 평균은 또렷해요
                z = mu + rng.normal(0, 1.2)
                p.append(1 / (1 + np.exp(-z))); y.append(lab); g.append("v:gen" if lab else "v:cam"); k.append(f"v:{c}#{f}")
        p, y = np.asarray(p), np.asarray(y, float)
        t = train.video_thresholds(p, y, g, k)
        self.assertIn("vai", t)
        self.assertIn("vsus", t)
        frame = train.thresholds(p, y)
        self.assertLessEqual(t["vai"], frame["ai"] + 1e-9)  # 장면을 모으면 더 낮은 기준으로도 오경보가 같아요
        self.assertEqual(train.video_thr({"sus": 0.6, "ai": 0.9, **t})["ai"], t["vai"])
        self.assertEqual(train.video_thr({"sus": 0.6, "ai": 0.9})["ai"], 0.9)
        self.assertEqual(train.video_thresholds(p[:30], y[:30], g[:30], k[:30]), {})


class DualHead(unittest.TestCase):
    """사진 머리와 영상 머리를 따로: 영상 단서와 사진 단서가 다를 때 둘 다 잘 맞혀요."""

    def test_train_writes_video_head_and_routes(self):
        import types

        rng = np.random.default_rng(7)
        D = 8
        rows = []
        for i in range(900):  # 사진: 0번 축이 단서
            yy = i % 2
            e = rng.normal(0, 1, D); e[0] += 2.0 if yy else -2.0
            rows.append((e, yy, "photo", f"p:{i}"))
        for c in range(450):  # 영상: 1번 축이 단서(사진 단서는 반대 방향으로 섞여요)
            yy = c % 2
            for f in range(2):
                e = rng.normal(0, 1, D); e[1] += 2.0 if yy else -2.0; e[0] += -1.0 if yy else 1.0
                rows.append((e, yy, "v:gen" if yy else "v:cam", f"v:{c}#{f}"))
        X = np.stack([r[0] for r in rows]).astype(np.float32)
        X /= np.linalg.norm(X, axis=1, keepdims=True)
        from jinjja_learn import data
        keys = [r[3] for r in rows]
        tmp = Path(tempfile.mkdtemp())
        try:
            np.savez_compressed(tmp / "e.npz", X=X, y=np.asarray([r[1] for r in rows], np.int8),
                                split=np.asarray([data.split_of(k) for k in keys]), group=np.asarray([r[2] for r in rows]),
                                key=np.asarray(keys), backbone="t@1")
            (tmp / "b.json").write_text(json.dumps({"id": "t@1", "name": "t", "path": "x", "sha256": "0", "bytes": 1, "input": "i",
                                                    "output": "o", "size": 8, "mean": [0, 0, 0], "std": [1, 1, 1], "dim": D}))
            cli.cmd_train(types.SimpleNamespace(embeds=str(tmp / "e.npz"), backbone=str(tmp / "b.json"), contrib=None,
                                                out=str(tmp / "h"), version="v1"))
            hj = json.loads((tmp / "h" / "head.json").read_text())
            rep = json.loads((tmp / "h" / "report.json").read_text())
            self.assertIn("video", hj)
            self.assertIn("vai", hj["video"]["thr"])
            self.assertIn("video_head", rep)
            self.assertGreater(rep["parts"]["photo"]["auc"], 0.9)
            self.assertGreater(rep["parts"]["video"]["auc"], 0.9)  # 영상 머리라서 영상도 잘 맞혀요
            self.assertNotIn("v:gen", rep["groups"])  # 사진 머리 보고서에는 영상이 없어요
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class KeepPhotoHead(unittest.TestCase):
    """새 사진 머리가 사진 시험에서 지금 것보다 못하면, 지금 사진 머리는 그대로 두고 영상 머리만 더해서 배포해요."""

    def test_publish_merges_old_photo_head_with_new_video_head(self):
        import types

        rng = np.random.default_rng(11)
        D = 8
        rows = []
        for i in range(900):
            yy = i % 2
            e = rng.normal(0, 1, D); e[0] += 1.2 if yy else -1.2
            rows.append((e, yy, "photo", f"p:{i}"))
        for c in range(450):
            yy = c % 2
            for f in range(2):
                e = rng.normal(0, 1, D); e[1] += 2.0 if yy else -2.0
                rows.append((e, yy, "v:gen" if yy else "v:cam", f"v:{c}#{f}"))
        X = np.stack([r[0] for r in rows]).astype(np.float32)
        X /= np.linalg.norm(X, axis=1, keepdims=True)
        from jinjja_learn import data
        keys = [r[3] for r in rows]
        tmp = Path(tempfile.mkdtemp())
        try:
            np.savez_compressed(tmp / "e.npz", X=X, y=np.asarray([r[1] for r in rows], np.int8),
                                split=np.asarray([data.split_of(k) for k in keys]), group=np.asarray([r[2] for r in rows]),
                                key=np.asarray(keys), backbone="t@2")
            onnx_path = tmp / "t.onnx"
            onnx_path.write_bytes(b"x")
            spec = {"id": "t@2", "name": "t", "path": str(onnx_path), "file": "t.onnx", "sha256": backbones.sha256(onnx_path), "bytes": 1,
                    "input": "i", "output": "o", "size": 8, "mean": [0, 0, 0], "std": [1, 1, 1], "dim": D, "compatible_with": "t@1"}
            (tmp / "b.json").write_text(json.dumps(spec))
            cli.cmd_train(types.SimpleNamespace(embeds=str(tmp / "e.npz"), backbone=str(tmp / "b.json"), contrib=None, out=str(tmp / "h"), version="v2"))
            # 지금 모델: 사진 단서(0번 축)를 아주 잘 아는 사진 머리, 영상 머리는 없어요
            cur = tmp / "cur"; cur.mkdir()
            w = np.zeros(D, np.float32); w[0] = 30.0
            old = {"format": 1, "version": "v1", "backbone": "t@1", "dim": D, "w": pack.b64(w), "b": 0.0, "T": 1.0,
                   "thr": {"sus": 0.6, "ai": 0.9, "low": 0.3}, "anchors": {"n": 0, "q": "", "s": "", "y": ""}, "metrics": {}}
            (cur / "head.json").write_text(json.dumps(old))
            (cur / "manifest.json").write_text(json.dumps({"backbone": {"id": "t@1", "sha256": "old", "bytes": 1, "dim": D, "url": "u"}}))
            (tmp / "sel.json").write_text(json.dumps({"dir": str(tmp / "h")}))
            cli.cmd_publish(types.SimpleNamespace(selected=str(tmp / "sel.json"), repo="me/r", out=str(tmp / "dist"), current=str(cur),
                                                  embeds=str(tmp / "e.npz"), new_items="0", backbone_onnx=None))
            d = json.loads((tmp / "dist" / "decision.json").read_text())
            self.assertTrue(d["publish"], d["reason"])
            hj = json.loads((tmp / "dist" / "head.json").read_text())
            self.assertEqual(hj["w"], old["w"])  # 사진 머리는 지금 것 그대로
            self.assertIn("video", hj)            # 영상 머리는 새로
            self.assertEqual(hj["backbone"], "t@2")
            rep = json.loads((tmp / "dist" / "report.json").read_text())
            self.assertEqual(rep.get("photo_head"), "kept")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
