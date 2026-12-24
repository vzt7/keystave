"""Regenerate Keystave's portable ORT conversion layout, offline.

From assets/organizer, after installing onnx==1.13.0 and numpy==1.26.4:
    python3 build_layout.py path/to/onnx/model_int8.onnx minilm.ort layout.bin

Use the Xenova revision and Apache 2.0 attribution in NOTICE. The exact
reference export is tracked alongside this script. See prepare.py for its
graph transformation. All offsets and the quantization parameters in
repack.rs belong to this pinned input. When changing models, update both
pins, independently verify a new export, and bump the model cache version.

The application only needs the layout. Each little-endian u32 triple gives
a literal length, tensor length and ONNX byte offset. The triple is followed
by the literal portion of the graph. Offsets 0xffffffff and 0xfffffffe refer
to converted codes and scales. A zero tensor length ends the stream. Small
constants under 16 bytes stay inline with the graph metadata.
"""
import argparse
import hashlib
import struct
from pathlib import Path

import onnx
from onnx import numpy_helper

ONNX_SHA256 = "d6ea442ff6a891daefed7c83b2f596fc5dc66bf697e4d006236f64f34bbcf4c8"
ORT_SHA256 = "434070ab57e3d67567a9974c852e193ff8be4cb180c1569dc1b72fea6cefe4b7"
LAYOUT_SHA256 = "459f9b71fb415d1568df9c3ae076e130603ce082fba58e96984034338493aeed"


def verify(data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Expected SHA-256 {digest}")
    return data


def destinations(ort):
    # Only traverse the pinned ORT 1.19.2 FlatBuffer schema: InferenceSession
    # -> Model -> Graph -> initializers, reading Tensor.name and raw_data.
    def u32(offset):
        return struct.unpack_from("<I", ort, offset)[0]

    def pointer(offset):
        return offset + u32(offset)

    def field(table, slot):
        vtable = table - struct.unpack_from("<i", ort, table)[0]
        return pointer(table + struct.unpack_from("<H", ort, vtable + slot)[0])

    model = field(u32(0), 6)
    graph = field(model, 18)
    tensors = field(graph, 4)
    offsets = {}
    for index in range(u32(tensors)):
        tensor = pointer(tensors + 4 + index * 4)
        text = field(tensor, 4)
        name = ort[text + 4:text + 4 + u32(text)].decode("utf-8")
        payload = field(tensor, 12)
        offsets[name] = (payload + 4, u32(payload))
    return offsets


def tensor_ranges(source, ort):
    target = destinations(ort)
    cursor = 0
    for tensor in onnx.load_model_from_string(source).graph.initializer:
        # Locate the complete serialized initializer first, so repeated values
        # in other tensors cannot select a different input offset.
        message = tensor.SerializeToString()
        start = source.index(message, cursor)
        cursor = start + len(message)
        if tensor.name.startswith("embeddings.word_embeddings.weight"):
            continue
        offset, size = target[tensor.name]
        if size < 16:
            continue
        data = numpy_helper.to_array(tensor).tobytes()
        if ort[offset:offset + size] != data:
            raise ValueError(f"Non-identical tensor {tensor.name}")
        yield offset, size, start + message.index(data)
    yield (*target["ks_codes"], 0xffffffff)
    yield (*target["ks_scales"], 0xfffffffe)


def build(source, ort):
    result = bytearray()
    start = 0
    for offset, size, position in sorted(tensor_ranges(source, ort)):
        result.extend(struct.pack("<III", offset - start, size, position))
        result.extend(ort[start:offset])
        start = offset + size
    result.extend(struct.pack("<III", len(ort) - start, 0, 0))
    result.extend(ort[start:])
    return verify(result, LAYOUT_SHA256)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "reference", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    layout = build(verify(args.source.read_bytes(), ONNX_SHA256),
                   verify(args.reference.read_bytes(), ORT_SHA256))
    args.output.write_bytes(layout)
