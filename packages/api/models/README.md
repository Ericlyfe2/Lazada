# The model behind search by photo

`dinov2-small-q8.onnx` turns a picture into 384 numbers, so that pictures of similar things get similar numbers. It runs
inside the API (`src/modules/imageSearch`), so no customer photo leaves the server and there is no key or bill.

| | |
|---|---|
| Model | DINOv2 small, by Meta: https://huggingface.co/facebook/dinov2-small |
| File | `onnx/model_quantized.onnx` from https://huggingface.co/onnx-community/dinov2-small at commit `8b1f705a3a7f6f062f6bdd21986c1583d3ef105d`, unchanged apart from its name |
| Size | 24,446,700 bytes |
| SHA-256 | `c179f8f7f592449c4c1bca4cd124a7538021428c5ffb89afde9503935b197efb` |
| Licence | Apache-2.0, see `LICENSE` |

To replace it, put the new file here and change `MODEL` in `src/modules/imageSearch/model.ts`. Vectors made by the old
model are then ignored and the product photos are read again by the scheduled run, or at once by
`pnpm --filter @lazaada/api photos:index`.
