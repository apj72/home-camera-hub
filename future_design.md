# Future design: local AI camera analysis

Status: v0.10.0 implements automatic background analysis of saved stills and new recordings with Qwen3-VL 4B. The AI recognition page manages the optional runtime and model download. This document retains the original proposal and ideas for later work, including questions about specific images and continuous detection.

## Objective

Add local AI analysis to Home Camera Hub so a 16 GB Apple Silicon M1 Mac can describe camera stills, answer questions about visible conditions, and enrich recorded events with searchable descriptions and tags.

Start with saved images and selected frames from recordings. Benchmark performance on the actual server before enabling automatic analysis or planning continuous analysis across multiple feeds.

## Recommended models and runtime

Use **Ollama with Qwen3-VL 4B Instruct** as the initial candidate. Ollama supports CPU and GPU execution on Apple M-series Macs and currently requires macOS Sonoma 14 or newer.

| Candidate | Intended role | Approximate model download |
| --- | --- | --- |
| `qwen3-vl:4b-instruct` | Initial model for scene descriptions and questions about camera images | 3.3 GB |
| `qwen3-vl:2b-instruct` | Smaller alternative to compare for latency and memory use | 1.9 GB |

Download sizes are not runtime memory requirements. Image resolution, context length and concurrent requests add memory overhead. Test alongside the recorder and ordinary server workloads, with one analysis request running at a time initially.

A small **YOLO detector deployed through Apple Core ML** is a possible later component for frequent person, vehicle and animal detection. The vision-language model would provide richer descriptions of selected events. These components serve different purposes and should be evaluated separately.

## Proposed user experience

1. Add **Analyse still** to each camera card. Analyse the saved still and clearly show its capture time, rather than silently opening another camera stream.
2. Display a concise description and structured tags beside the image. For example: “A person carrying a parcel is visible near the entrance.”
3. Allow questions about visible conditions, such as whether a garage door appears open or whether an animal is visible.
4. Add optional automatic analysis of frames from new motion recordings. Show the result with the corresponding timeline event and preserve links to the original image and video.
5. Add search/filter support for AI descriptions and tags once the analysis workflow is reliable.

Show queued, analysing, completed and failed states. Keep existing camera viewing and recording usable if AI is unavailable. Label results as AI-generated observations, with uncertainty where appropriate.

## Integration

The proposed processing path is:

**Saved still or recorded frame → private analysis queue → local Ollama API → response validation → saved result → overview/timeline.**

- Submit image bytes from the hub backend; browsers continue to use the hub’s existing authenticated interface.
- Start with a bounded queue, a single worker, request timeouts and short responses. Give recording priority over analysis.
- Identify each request by its camera, source image revision or recording ID, and capture time. Avoid analysing the same frame repeatedly.
- Validate a structured response containing a summary, observed objects, visible conditions and uncertainty. JSON-schema support can constrain the response format; it does not guarantee factual accuracy.
- Store the model identifier, analysis time and prompt/schema version with each result. Keep results associated with the image actually analysed, even if the overview still is refreshed afterwards.
- Treat model output as untrusted data: escape it for display and never execute instructions or trigger privileged actions from its text.

Prefer frames the hub has already captured. This avoids additional battery-camera wake-ups solely for AI. Automatic analysis should follow new events or recordings, not ordinary dashboard polling.

## Privacy and storage

Run the AI service on the hub Mac with a loopback-only endpoint. Check the local port registry before assigning its port. Do not expose the AI endpoint directly to the LAN or internet, and do not add cloud fallback.

Images and AI results should remain local, with the same authentication and private storage protections as existing camera media. Store results in the hub’s private Application Support data directory, outside the application checkout, Git and transfer ZIPs. Define retention and deletion behavior for analyses and any derived frames before automatic processing is enabled.

Local AI does not remove the existing Ring and Nest provider connections used to obtain their streams and events. It means the additional AI processing need not upload camera images to an AI cloud service.

## Performance and reliability validation

Evaluate representative daytime, night/infrared, indoor and outdoor images. Include empty scenes, people, animals, vehicles, glare, rain and partially obscured objects.

Measure cold model loading, warm per-image latency, peak memory, queue behavior and effects on recording/live view. Compare the 4B and 2B models at controlled image sizes and context lengths. Do not promise frames per second or continuous multi-camera coverage before these measurements.

Review false positives, missed objects and unsupported descriptions. A still image may show a person near a door without establishing their movement or intent. Model-generated confidence values should not be presented as calibrated probabilities without separate validation.

Keep the original image or recording available for review. Initially, AI output should enrich events rather than independently control security actions or replace existing camera alerts.

## Installation on a non-development iMac

The server iMac must not require Homebrew, Git, npm, Python, pip, Swift or Xcode tools. Use the complete hub transfer installer, with its bundled Node, video tools, production dependencies and precompiled Keychain helper.

For the optional AI feature, provide a dashboard setup flow that checks macOS compatibility, available memory and disk space, installs a compatible local AI runtime, and downloads the selected model only after the user enables AI. Show download size, progress, cancellation, retry and clear errors. Validate downloaded runtime/model provenance and integrity. Package a supported runtime or use its supported installer; do not assume Ollama is already installed or require terminal commands on the iMac. Check runtime redistribution terms and platform requirements before choosing delivery details.

Keep models, AI settings and results in private persistent storage outside the code folder. Updates must reuse them and preserve camera connections. Include start/stop, health checks, repair and uninstall controls for the AI component; deleting model files must be an explicit choice. Keep AI disabled until setup and a local analysis check pass. AI's operating-system minimum may be higher than the base hub's requirement and must be shown before installation.

## Delivery sequence

1. Local runtime configuration and connection checks; manual **Analyse still** with saved results.
2. Benchmarking and model selection on the actual M1 server.
3. Optional event-triggered analysis and timeline integration.
4. Search, filters and user-defined visible-condition checks.
5. Evaluate a lightweight Core ML detector if more frequent video analysis is needed.

## References

- [Ollama macOS requirements](https://docs.ollama.com/macos)
- [Qwen3-VL 4B Instruct](https://ollama.com/library/qwen3-vl:4b-instruct)
- [Qwen3-VL 2B Instruct](https://ollama.com/library/qwen3-vl:2b-instruct)
- [Ollama image input](https://docs.ollama.com/capabilities/vision)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- [Ollama local service configuration and memory management](https://docs.ollama.com/faq)
- [Ultralytics Core ML deployment](https://docs.ultralytics.com/integrations/coreml/)
