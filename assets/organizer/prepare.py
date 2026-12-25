"""Rebuild local E5-small assets from two verified upstream files, offline.

Use numpy==1.26.4 onnx==1.13.0 onnxruntime==1.19.2.
Run python3 prepare.py path/to/onnx/model_int8.onnx path/to/tokenizer.json out/
The model repository and revision are recorded in NOTICE. This is a maintainer
utility only. The checked-in export is the reference for the runtime converter.
Generate the small desktop layout with build_layout.py from the pinned ONNX
input and the exact checked-in e5-small.ort. ORT versions and serialization
order can change the byte layout even when inference results are identical.
"""
import argparse
import base64
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, numpy_helper


def verified(path, digest):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected SHA-256 for {path}")
    return data


def pack_model(data, target):
    model = onnx.load_model_from_string(data)
    graph = model.graph
    key = "embeddings.word_embeddings.weight"
    source = {}
    for tensor in list(graph.initializer):
        if tensor.name.startswith(key):
            source[tensor.name] = numpy_helper.to_array(tensor)
            graph.initializer.remove(tensor)

    # Fit a symmetric per-word scale. Each byte holds the components at i
    # and i + 192 so the decoder can concatenate two slices without a transpose.
    table = source[key + "_quantized"].astype(np.float32)
    table -= source[key + "_zero_point"]
    table *= source[key + "_scale"]
    scales = np.maximum(np.abs(table).max(axis=1, keepdims=True) / 7, 1e-10)
    codes = (np.rint(table / scales) + 8).astype(np.uint8)
    packed = (codes[:, :192] << 4) | codes[:, 192:]
    for name, value in [
        ("ks_codes", packed), ("ks_scales", scales),
        ("ks_sixteen", np.array(16, dtype=np.float32)),
        ("ks_eight", np.array(8, dtype=np.float32)),
    ]:
        graph.initializer.append(numpy_helper.from_array(value, name))

    # Gather before decoding to avoid expanding the entire vocabulary in RAM.
    nodes = list(graph.node)
    del graph.node[:]

    def op(name, inputs, output, **attrs):
        graph.node.append(helper.make_node(name, inputs, [output], **attrs))

    output = "/embeddings/word_embeddings/Gather_output_0"
    for node in nodes:
        if node.output[0] == output + "_quantized":
            op("Gather", ["ks_codes", "input_ids"], "ks_bytes")
            op("Gather", ["ks_scales", "input_ids"], "ks_scale")
            op("Cast", ["ks_bytes"], "ks_raw", to=onnx.TensorProto.FLOAT)
            op("Div", ["ks_raw", "ks_sixteen"], "ks_div")
            op("Floor", ["ks_div"], "ks_hi")
            op("Mul", ["ks_hi", "ks_sixteen"], "ks_up")
            op("Sub", ["ks_raw", "ks_up"], "ks_lo")
            op("Concat", ["ks_hi", "ks_lo"], "ks_packed", axis=-1)
            op("Sub", ["ks_packed", "ks_eight"], "ks_signed")
            op("Mul", ["ks_signed", "ks_scale"], output)
        elif node.output[0] != output:
            graph.node.append(node)
    onnx.checker.check_model(model)
    opts = ort.SessionOptions()
    opts.optimized_model_filepath = str(target / "e5-small.ort")
    # Do not persist architecture-specific operator fusions.
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    ort.InferenceSession(model.SerializeToString(), opts, providers=["CPUExecutionProvider"])


def pack_tokenizer(data, target):
    tokenizer = json.loads(data)
    with (target / "unigram.bin").open("wb") as vocab:
        for item, score in tokenizer["model"]["vocab"]:
            token = item.encode("utf-8")
            vocab.write(struct.pack("<fB", score, len(token)))
            vocab.write(token)
    norm = tokenizer["normalizer"]
    table = norm.get("precompiled_charsmap")
    if table is None:
        for item in norm.get("normalizers", []):
            if "precompiled_charsmap" in item:
                table = item["precompiled_charsmap"]
                break
    if table is None:
        raise ValueError("Missing precompiled_charsmap in tokenizer normalizer")
    (target / "normalizer.bin").write_bytes(base64.b64decode(table))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("model", "tokenizer", "out"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    model_data = verified(args.model, "4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c")
    tokenizer_data = verified(args.tokenizer, "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39")
    args.out.mkdir(parents=True, exist_ok=True)
    pack_model(model_data, args.out)
    pack_tokenizer(tokenizer_data, args.out)
