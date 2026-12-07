"""Build the compact CPU model from the upstream U2NetP ONNX file."""
from argparse import ArgumentParser
import hashlib
from pathlib import Path

import onnx
from onnx import utils


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Upstream u2netp.onnx from the rembg model release")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.input.read_bytes()).hexdigest() != (
        "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"
    ):
        parser.error("Unexpected upstream model checksum")
    model = onnx.load(args.input)
    graph = model.graph
    compact = utils.Extractor(model).extract_model([graph.input[0].name], [graph.output[0].name])
    for tensor in [*compact.graph.input, *compact.graph.output]:
        for dimension in tensor.type.tensor_type.shape.dim[-2:]:
            dimension.dim_value = 192
    compact.graph.ClearField("value_info")
    onnx.checker.check_model(compact)
    onnx.save(compact, args.output)


if __name__ == "__main__":
    main()
