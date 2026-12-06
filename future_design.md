# Local AI recognition design

## Shipped in v0.10.0

Home Camera Hub analyses existing saved stills and samples recordings captured after recognition is first enabled. The AI page on the server Mac manages setup, progress, pause, retry and download removal. See [the setup guide](README.md#automatic-local-ai-recognition).

The hub manages a private Ollama process and verifies the pinned runtime archive and Qwen3-VL 4B Instruct model. The base installer stays small because setup downloads the approximately 3.5 GB runtime and model only after enablement. The AI process listens on a temporary loopback port. The hub checks the local port registry when available. Media stays on the Mac during inference.

The same background queue handles Ring, Nest and Tapo. One job runs at a time, and gives recording and live view priority. Jobs retry with a delay and can resume after a restart. The queue is bounded and the service checks for new saved sources in the background. Existing footage supplies the sample frames, so recognition does not create extra camera activity. Provider alerts without saved video still appear in History.

An observation includes a short description, object tags, visible conditions, uncertain details, model identification and the source time. A clip result also stores sample offsets and links to the original video. Test patterns and unusable scenes are left untagged. Results are observations to review against the footage. They do not drive alarms or other automated security actions.

The private `ai/` directory under Application Support holds the runtime, models and queue state across application updates. Sampled frames are temporary. The hub periodically removes observations whose source is no longer in the retained library. Removing AI downloads leaves retained observations available.

## Validation and follow-up

The real model was checked against a synthetic test-pattern clip and a public image with pedestrians and a bus. These checks cover clear examples of output and startup, but do not measure accuracy on home footage. Review representative indoor, outdoor, day and infrared scenes on the target M1. Measure cold start, warm latency, memory and queue backlog while recording.

Compare the 4B model with the smaller Qwen3-VL 2B Instruct model if recognition runs slowly or competes with other work. Its approximate 1.9 GB download does not predict memory use or speed. Both models need testing with motion blur, glare, rain and small or obscured objects.

Possible future work:

- Ask questions about a specific saved image or clip, such as whether a door appears open. Keep the source frame and time visible with the answer.
- Add filters for structured visual tags and optional per-camera analysis settings.
- Evaluate a small Core ML detector if frequent frame sampling is useful. Measure its impact before increasing the sample rate or adding periodic capture. Battery cameras currently use the existing recording and still capture paths.

## References

- [Ollama macOS requirements](https://docs.ollama.com/macos)
- [Qwen3-VL 4B Instruct](https://ollama.com/library/qwen3-vl:4b-instruct)
- [Qwen3-VL 2B Instruct](https://ollama.com/library/qwen3-vl:2b-instruct)
- [Ollama image input](https://docs.ollama.com/capabilities/vision)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- [Ollama local service configuration and memory management](https://docs.ollama.com/faq)
- [Ultralytics Core ML deployment](https://docs.ultralytics.com/integrations/coreml/)
