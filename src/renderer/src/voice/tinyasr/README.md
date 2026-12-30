# tinyasr

Speech recognition that runs on this computer, by dkaraush: https://github.com/dkaraush/tinyasr (Apache License 2.0, see
`LICENSE`).

- `tinyasr.wasm` is `web/tinyasr-relaxed.wasm` from commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84`, unchanged. The
  only thing it can reach outside itself is a clock.
- The models are not here. They are downloaded when the person asks, from a fixed version, and checked against the
  checksums in `src/shared/speechModels.ts`. They were trained mostly on YODAS v3 (ESPnet, CC BY 3.0).
- `silero_vad.onnx`, downloaded with them, tells speech from silence: Silero VAD (MIT),
  https://github.com/snakers4/silero-vad.

To update: replace the wasm, change the commit here, and take the new sizes and checksums from
https://huggingface.co/TelegramMessenger/TinyASR.
