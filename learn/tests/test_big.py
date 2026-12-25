"""크게 몰아서 학습하기(big.py)와 여러 층 백본(layers.py) 시험.

  - 시험용 여러 층 백본: 'final' 부분이 지금 백본 출력과 똑같은지
  - 폰용 백본(표준화·줄이기 행렬·길이 1)이 학습 쪽 계산과 똑같은지
  - 나누기(plan): 폴더별 개수를 컴퓨터들이 겹치지 않게 나눠 가지는지
  - 원본 영상(src)이 같으면 같은 묶음(학습·확인·시험)에 가는지
  - 처음부터 끝까지: 나눠 요약값 → 모으기 → 후보 고르기 → 학습 → 관문 → 배포 파일(폰용 백본 포함)
"""
from __future__ import annotations

import io
import json
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from jinjja_learn import big, cli, data, layers  # noqa: E402
from tiny_backbone import build_layered, synth_images  # noqa: E402


def _video(label: int, rng, seconds: float = 1.5, w: int = 96, h: int = 72, fps: int = 12, gop: int = 6) -> bytes:
    """진짜: 부드러운 무늬 / AI: 같은 무늬 + 촘촘한 격자(생성기 흔적 흉내)"""
    import av

    buf = io.BytesIO()
    c = av.open(buf, mode="w", format="mp4")
    st = c.add_stream("libx264", rate=fps)
    st.width, st.height, st.pix_fmt = w, h, "yuv420p"
    st.codec_context.gop_size = gop
    st.options = {"crf": "18"}
    yy, xx = np.mgrid[0:h, 0:w]
    base = rng.random(3) * 120 + 60
    for t in range(int(seconds * fps)):
        img = np.zeros((h, w, 3))
        for ch in range(3):
            img[..., ch] = base[ch] + 50 * np.sin(xx / (9 + ch) + t * 0.2) * np.cos(yy / 11)
        if label:
            img += 40 * (((xx // 2) + (yy // 2)) % 2)[..., None]
        img += rng.normal(0, 3, img.shape)
        fr = av.VideoFrame.from_ndarray(np.clip(img, 0, 255).astype(np.uint8), format="rgb24")
        for pkt in st.encode(fr):
            c.mux(pkt)
    for pkt in st.encode():
        c.mux(pkt)
    c.close()
    return buf.getvalue()


def _parquet_dataset(root: Path, groups: dict[str, tuple[int, int, int]], seed: int = 0) -> None:
    """groups: 폴더 → (정답 0/1, 영상 수, 조각 수). src는 두 영상마다 같게(창 나누기 흉내)."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    rng = np.random.default_rng(seed)
    for g, (lab, n, shards) in groups.items():
        (root / g).mkdir(parents=True, exist_ok=True)
        per = int(np.ceil(n / shards))
        for si in range(shards):
            rows = {"id": [], "label": [], "video": [], "src": []}
            for i in range(si * per, min(n, (si + 1) * per)):
                rows["id"].append(f"{g}:{i}")
                rows["label"].append("ai" if lab else "human")
                rows["video"].append(_video(lab, rng))
                rows["src"].append(f"origin:{g}:{i // 2}")
            pq.write_table(pa.table(rows), str(root / g / f"{g}-{si:04d}.parquet"))


class LayerGraphs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.info = build_layered(cls.tmp / "tiny.onnx")
        rng = np.random.default_rng(0)
        cls.x = rng.normal(0, 1, (24, 3, 32, 32)).astype(np.float32)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def _run(self, path):
        import onnxruntime as ort

        s = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        return s.run(["embeds"], {"pixel_values": self.x})[0]

    def test_probe_keeps_final_and_adds_parts(self):
        parts = ["final", "cls3", "mean5", "cls9"]
        d = layers.build_probe(self.info["path"], self.tmp / "probe.onnx", parts)
        out = self._run(self.tmp / "probe.onnx")
        self.assertEqual((d, out.shape[1]), (768 * 4, 768 * 4))
        np.testing.assert_allclose(out[:, :768], self._run(self.info["path"]), atol=1e-6)
        self.assertGreater(np.abs(out[:, 768:1536] - out[:, 3 * 768:]).max(), 1e-3)  # 층마다 값이 달라요

    def test_deploy_matches_training_features(self):
        parts = ["final", "cls3", "cls5", "mean5"]
        layers.build_probe(self.info["path"], self.tmp / "probe2.onnx", parts)
        raw = self._run(self.tmp / "probe2.onnx")
        mask = np.ones(len(raw), bool)
        for cfg, pca in (([["final"], ["cls5"]], 0), ([["final"], ["cls3", "cls5", "mean5"]], 16), ([["final"]], 0)):
            blocks = [layers.fit_block(raw, parts, c, mask, pca=pca if len(c) > 1 else 0) for c in cfg]
            want = layers.features(raw, parts, blocks)
            d = layers.build_deploy(self.info["path"], self.tmp / "deploy.onnx", blocks)
            got = layers.l2(self._run(self.tmp / "deploy.onnx"))
            self.assertEqual(d, want.shape[1])
            self.assertGreater(float(np.sum(want * got, axis=1).min()), 0.9999)
        layers.save_blocks(blocks, self.tmp / "b.npz")
        self.assertEqual([b["parts"] for b in layers.load_blocks(self.tmp / "b.npz")], [["final"]])

    def test_photo_head_carries_over_exactly(self):
        """새 방식에서도 지금 사진 머리를 그대로 쓸 수 있어요: 첫 묶음(final) 자리에 무게 × √k"""
        parts = ["final", "cls5", "mean5"]
        layers.build_probe(self.info["path"], self.tmp / "probe3.onnx", parts)
        raw = self._run(self.tmp / "probe3.onnx")
        blocks = [layers.fit_block(raw, parts, c, np.ones(len(raw), bool)) for c in (["final"], ["cls5"], ["mean5"])]
        F = layers.features(raw, parts, blocks)
        F0 = layers.l2(raw[:, :768])
        w_old = np.random.default_rng(3).normal(0, 1, 768)
        w_new = np.zeros(F.shape[1])
        w_new[:768] = w_old * np.sqrt(len(blocks))
        np.testing.assert_allclose(F0 @ w_old, F @ w_new, rtol=1e-4, atol=1e-5)

    def test_bad_part_name(self):
        with self.assertRaises(ValueError):
            layers.part_names("final,cls")


class PlanAndSplit(unittest.TestCase):
    def test_plan_splits_caps_without_overlap(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            for g, n in (("big-ai", 9), ("small-human", 2)):
                (tmp / "ds" / g).mkdir(parents=True)
                for si in range(n):
                    (tmp / "ds" / g / f"{g}-{si:04d}.parquet").write_bytes(b"x")
            cfg = [{"type": "folder", "name": "mine", "path": str(tmp / "none")},
                   {"type": "video_parquet", "name": "t", "local": str(tmp / "ds"), "frames": 2,
                    "groups": {"big-ai": 1500, "small-human": 300}, "holdout": {}}]
            (tmp / "cfg.json").write_text(json.dumps(cfg))
            n = big.plan(str(tmp / "cfg.json"), 4, str(tmp / "plan"), piece_clips=600, log=lambda *a: None)
            self.assertEqual(n, 4)  # 사진 1대 + 영상 3대
            caps, parts = {}, {}
            for j in range(1, n):
                for s in json.loads((tmp / "plan" / f"job-{j}.json").read_text()):
                    for g, c in s["groups"].items():
                        caps[g] = caps.get(g, 0) + c
                        parts.setdefault(g, []).append(tuple(s["part"].get(g, (0, 1))))
            self.assertGreaterEqual(caps["big-ai"], 1500)
            self.assertEqual(caps["small-human"], 300)
            self.assertEqual(len(set(parts["big-ai"])), len(parts["big-ai"]))  # 조각을 겹치지 않게 나눠요
            self.assertEqual(json.loads((tmp / "plan" / "job-0.json").read_text())[0]["type"], "folder")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_split_by_src_keeps_twins_together(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            _parquet_dataset(tmp, {"twin-ai": (1, 6, 1), "twin-human": (0, 6, 1)})
            src = {"type": "video_parquet", "name": "t", "local": str(tmp), "frames": 1, "split_by_src": True,
                   "groups": {"twin-ai": 6, "twin-human": 6}}
            out = list(data.iter_video_parquet(src, seed=0, log=lambda *a: None))
            by = {}
            for _, y, g, k, sk in out:
                self.assertTrue(sk.startswith("t:src:origin:"))
                by.setdefault(sk, set()).add(data.split_of(sk))
            self.assertTrue(all(len(v) == 1 for v in by.values()))
            self.assertLess(len(by), len(out))  # 두 영상씩 같은 원본
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class BigEndToEnd(unittest.TestCase):
    """작은 자료로 처음부터 끝까지(나눠 요약값 → 모으기 → 고르기 → 학습 → 배포 파일)"""

    def test_full_flow(self):
        tmp = Path(tempfile.mkdtemp())
        try:
            info = build_layered(tmp / "base" / "tiny.onnx")
            groups = {"fake-a-ai": (1, 40, 2), "fake-b-ai": (1, 40, 2), "cam-human": (0, 50, 2), "hardreal-x-human": (0, 30, 1),
                      "hold-ai": (1, 12, 1)}
            _parquet_dataset(tmp / "ds", groups)
            synth_images(tmp / "photos", n=60)
            cfg = [{"type": "folder", "name": "mine", "path": str(tmp / "photos")},
                   {"type": "video_parquet", "name": "t", "local": str(tmp / "ds"), "frames": 2, "role": "frontier", "split_by_src": True,
                    "groups": {"fake-a-ai": 40}},
                   {"type": "video_parquet", "name": "t", "local": str(tmp / "ds"), "frames": 2, "split_by_src": True,
                    "groups": {"fake-b-ai": 40, "cam-human": 50, "hardreal-x-human": 30}, "holdout": {"hold-ai": 12}}]
            (tmp / "cfg.json").write_text(json.dumps(cfg))
            # '지금 배포된 모델' 흉내: 안내서 + 백본
            man = {"backbone": {**{k: info[k] for k in ("id", "sha256", "bytes", "input", "output", "size", "mean", "std", "dim")},
                                "url": "https://example.invalid/backbone-x/tiny.onnx"}}
            (tmp / "cur").mkdir()
            (tmp / "cur" / "manifest.json").write_text(json.dumps(man))
            cli.main(["probe", "--manifest", str(tmp / "cur" / "manifest.json"), "--onnx", info["path"], "--parts", "final,cls3,cls7,mean5",
                      "--out", str(tmp / "probe")])
            cli.main(["plan", "--sources", str(tmp / "cfg.json"), "--jobs", "3", "--out", str(tmp / "plan")])
            jobs = sorted((tmp / "plan").glob("job-*.json"))
            self.assertEqual(len(jobs), 3)  # 사진 1대 + 영상 2대
            for j in jobs:
                cli.main(["embed", "--raw", "--backbone", str(tmp / "probe" / "probe.json"), "--sources", str(j),
                          "--out", str(tmp / "emb" / f"{j.stem}.npz")])
            cli.main(["merge", "--inputs", str(tmp / "emb" / "*.npz"), "--out", str(tmp / "merged.npz")])
            z = np.load(tmp / "merged.npz")
            self.assertEqual(z["X"].dtype, np.float16)
            self.assertEqual(z["X"].shape[1], 768 * 4)
            a = types.SimpleNamespace(
                embeds=str(tmp / "merged.npz"), probe_spec=str(tmp / "probe" / "probe.json"), probe_onnx=str(tmp / "probe" / "probe.onnx"),
                base_onnx=info["path"], sources=str(tmp / "cfg.json"), current=str(tmp / "cur"), out=str(tmp / "dist"), work=str(tmp / "work"),
                repo="o/r", version="2026.12.25.0000", candidates="final+cls3,final+pca", pca=32, sel_lams=[1e-3],
                min_gain_tpr=-1.0, min_gain_auc=-1.0, frontier_weight=1.5, hard_weight=1.5, no_publish=False, summary=str(tmp / "sum.md"),
                min_photo=50)
            ctx = big.run(a, log=lambda *x: None)
            self.assertIn(ctx["chosen"], ("final+cls3", "final+pca"))  # 'final' 후보가 없으면 가장 좋은 후보
            dec = big.publish(ctx, a, log=lambda *x: None)
            self.assertTrue(dec["publish"], dec["reason"])  # 지금 모델의 판정 머리가 없으니 첫 모델
            self.assertTrue(dec["backbone_changed"])
            man2 = json.loads((tmp / "dist" / "manifest.json").read_text())
            hj = json.loads((tmp / "dist" / "head.json").read_text())
            self.assertEqual(man2["backbone"]["dim"], hj["dim"])
            self.assertIn("video", hj)
            self.assertEqual(len(man2["backbone"]["check"]["embed"]), hj["dim"])
            self.assertTrue(Path(dec["backbone_path"]).exists())
            # 폰용 백본으로 다시 계산해도 학습 쪽 요약값과 같아요(시험 자료 하나로)
            zc = np.load(tmp / "work" / "embeds-chosen.npz")
            self.assertEqual(str(zc["backbone"]), man2["backbone"]["id"])
            self.assertEqual(zc["X"].shape[1], hj["dim"])
            lines = big.summary_lines(ctx["report"], dec)
            self.assertTrue(any("배포" in l for l in lines))
            # 지금 방식(final)만 시험하면 백본은 그대로, 판정 머리만 새로
            a.candidates, a.out, a.work = "final", str(tmp / "dist2"), str(tmp / "work2")
            ctx2 = big.run(a, log=lambda *x: None)
            dec2 = big.publish(ctx2, a, log=lambda *x: None)
            self.assertEqual(ctx2["chosen"], "final")
            self.assertFalse(dec2["backbone_changed"])
            man3 = json.loads((tmp / "dist2" / "manifest.json").read_text())
            self.assertEqual(man3["backbone"]["id"], info["id"])
            self.assertEqual(man3["backbone"]["url"], "https://example.invalid/backbone-x/tiny.onnx")
            self.assertEqual(json.loads((tmp / "dist2" / "head.json").read_text())["dim"], 768)
            # 사진 몫이 실패한 실행: 지금 사진 머리를 새 방식 자리로 옮겨 써요
            from jinjja_learn import pack
            zf = np.load(tmp / "merged.npz")
            vm = np.asarray([str(g).startswith(("v:", "holdout:v:")) for g in zf["group"]])
            np.savez(tmp / "merged_v.npz", **{k: (zf[k][vm] if zf[k].ndim and len(zf[k]) == len(vm) else zf[k]) for k in zf.files})
            w_old = np.random.default_rng(5).normal(0, 0.5, 768).astype("<f4")
            (tmp / "cur" / "head.json").write_text(json.dumps({"format": 1, "version": "old", "backbone": info["id"], "dim": 768,
                                                               "w": pack.b64(w_old), "b": 0.1, "T": 1.0, "thr": {"sus": 0.6, "ai": 0.85, "low": 0.4}, "metrics": {}}))
            a.embeds, a.candidates, a.out, a.work = str(tmp / "merged_v.npz"), "final+cls3", str(tmp / "dist3"), str(tmp / "work3")
            ctx3 = big.run(a, log=lambda *x: None)
            dec3 = big.publish(ctx3, a, log=lambda *x: None)
            self.assertTrue(dec3["photo_kept"])
            hj3 = json.loads((tmp / "dist3" / "head.json").read_text())
            w3 = np.frombuffer(__import__("base64").b64decode(hj3["w"]), "<f4")
            np.testing.assert_allclose(w3[:768], w_old * np.sqrt(2), rtol=1e-5)
            self.assertEqual(float(np.abs(w3[768:]).max()), 0.0)
            self.assertEqual((hj3["b"], hj3["thr"]["ai"]), (0.1, 0.85))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
